// 1. Screening responses are checked against the exact current question definitions.
import type { ApplicationStatus, Prisma } from '@prisma/client';
import type { z } from 'zod';
import { database, transaction, type Transaction } from '../../config/database.js';
import { applicationJobAccess } from './applicant-policy.js';
import { snapshotProfessional, analyzeSubmission } from './applicant-analysis.js';
import { assert } from '../../utils/errors.js';
import { notify } from '../../infrastructure/queue/events.js';
import type { Actor } from '../../types/express.js';
import { screeningQuestionSchema } from '../jobs/job.schema.js';
import type { applicationSchema, answerSchema } from './application.schema.js';
import { applicationInclude } from './application.repository.js';
import { jobInclude, publicJob } from '../jobs/job.repository.js';

export function validateAnswers(
  questions: z.infer<typeof screeningQuestionSchema>[],
  answers: z.infer<typeof answerSchema>[],
): void {
  assert(
    new Set(answers.map((answer) => answer.questionId)).size === answers.length,
    422,
    'DUPLICATE_ANSWER',
    'Each question may be answered once.',
  );
  assert(
    answers.every((answer) => questions.some((question) => question.id === answer.questionId)),
    422,
    'UNKNOWN_QUESTION',
    'Unknown screening question.',
  );
  for (const question of questions) {
    const value = answers.find((answer) => answer.questionId === question.id)?.answer;
    const empty =
      value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
    assert(
      !question.required || !empty,
      422,
      'ANSWER_REQUIRED',
      `Answer required: ${question.text}`,
    );
    if (empty) continue;
    let valid = false;
    if (['SHORT_TEXT', 'LONG_TEXT'].includes(question.type))
      valid =
        typeof value === 'string' &&
        value.trim().length > 0 &&
        (question.type !== 'SHORT_TEXT' || value.length <= 500);
    if (question.type === 'YES_NO') valid = typeof value === 'boolean';
    if (question.type === 'NUMBER') valid = typeof value === 'number';
    if (question.type === 'SINGLE_CHOICE')
      valid = typeof value === 'string' && question.options.includes(value);
    if (question.type === 'MULTIPLE_CHOICE')
      valid = Array.isArray(value) && value.every((option) => question.options.includes(option));
    assert(valid, 422, 'INVALID_ANSWER', `Invalid answer: ${question.text}`);
  }
}

// 2. Submission and conversation creation commit together, with unique candidate-job idempotency.
export async function submitApplication(current: Actor, input: z.infer<typeof applicationSchema>) {
  assert(current.emailVerified, 403, 'EMAIL_UNVERIFIED', 'Verify your email before applying.');
  return transaction(async (client) => {
    const existing = await client.application.findUnique({
      where: { candidateId_jobId: { candidateId: current.id, jobId: input.jobId } },
      include: applicationInclude,
    });
    if (existing) return existing;
    if (input.invitationId) {
      const invitation = await client.invitation.findFirst({
        where: {
          id: input.invitationId,
          candidateId: current.id,
          jobId: input.jobId,
          status: { in: ['PENDING', 'ACCEPTED'] },
          expiresAt: { gt: new Date() },
        },
      });
      assert(
        invitation,
        409,
        'INVITATION_UNAVAILABLE',
        'This invitation cannot be used for application attribution.',
      );
    }
    const job = await client.job.findUnique({
      where: { id: input.jobId },
      include: jobInclude,
    });
    assert(
      job &&
        job.status === 'PUBLISHED' &&
        job.deadline > new Date() &&
        job.company.verification === 'VERIFIED',
      409,
      'JOB_NOT_AVAILABLE',
      'This job is no longer accepting applications.',
    );
    assert(!job.resumeRequired || input.resumeId, 422, 'RESUME_REQUIRED', 'Select a resume.');
    if (input.resumeId) {
      assert(
        await client.resume.findFirst({ where: { id: input.resumeId, userId: current.id } }),
        404,
        'NOT_FOUND',
        'Resume not found.',
      );
    }
    assert(
      !job.coverLetterRequired || input.coverLetter.trim(),
      422,
      'COVER_LETTER_REQUIRED',
      'A cover letter is required.',
    );
    const questions = screeningQuestionSchema.array().parse(job.screeningQuestions);
    assert(
      !(job.details as { portfolioRequired?: boolean }).portfolioRequired ||
        Boolean(input.portfolioUrl),
      422,
      'PORTFOLIO_REQUIRED',
      'A portfolio URL is required for this vacancy.',
    );
    validateAnswers(questions, input.answers);
    const candidate = await client.user.findUniqueOrThrow({
      where: { id: current.id },
      select: { name: true, candidate: { include: { skills: { include: { skill: true } } } } },
    });
    const professional = snapshotProfessional(candidate.candidate, candidate.name);
    const jobSnapshot = JSON.parse(
      JSON.stringify({ ...publicJob(job), submittedPortfolioUrl: input.portfolioUrl ?? null }),
    ) as Prisma.InputJsonObject;
    const analysis = analyzeSubmission(professional, jobSnapshot as Prisma.JsonValue);
    const application = await client.application.create({
      data: {
        candidateId: current.id,
        assignedRecruiterId: job.recruiterId,
        jobId: job.id,
        invitationId: input.invitationId,
        resumeId: input.resumeId,
        coverLetter: input.coverLetter,
        professionalSnapshot: professional ?? undefined,
        relevanceScore: analysis?.matchScore,
        analysis: analysis ?? undefined,
        analysisJobUpdatedAt: analysis ? job.updatedAt : null,
        analysisCalculatedAt: analysis ? new Date() : null,
        answers: input.answers,
        jobSnapshot,
        consentAt: new Date(),
        history: { create: { status: 'SUBMITTED', actorId: current.id } },
        conversation: {
          create: {
            companyId: job.companyId,
            jobId: job.id,
            candidateId: current.id,
            assignedRecruiterId: job.recruiterId,
            participants: { create: [{ userId: current.id }, { userId: job.recruiterId }] },
          },
        },
      },
      include: applicationInclude,
    });
    await notifyCompany(client, job.companyId, 'application:submitted', {
      applicationId: application.id,
      jobId: job.id,
    });
    await notify(client, current.id, 'application:submitted', { applicationId: application.id });
    return application;
  });
}

export async function notifyCompany(
  client: Transaction,
  companyId: string,
  type: string,
  data: Prisma.InputJsonValue,
): Promise<void> {
  const memberships = await client.companyMembership.findMany({
    where: {
      companyId,
      active: true,
      removedAt: null,
      role: { not: 'VIEWER' },
      user: { deletedAt: null, suspendedAt: null },
    },
  });
  const applicationId = (data as { applicationId?: string })?.applicationId;
  const application = applicationId
    ? await client.application.findUnique({
        where: { id: applicationId },
        select: { job: { select: { recruiterId: true } } },
      })
    : null;
  for (const member of memberships) {
    if (
      application &&
      !['OWNER', 'HIRING_MANAGER'].includes(member.role) &&
      member.userId !== application.job.recruiterId
    )
      continue;
    await notify(client, member.userId, type, data);
  }
}

export async function applicationAccess(
  current: Actor,
  id: string,
  write = false,
  client: Transaction = database,
) {
  const application = await client.application.findUnique({
    where: { id },
    include: applicationInclude,
  });
  assert(application, 404, 'NOT_FOUND', 'Application not found.');
  if (application.candidateId !== current.id) {
    assert(current.role === 'RECRUITER', 404, 'NOT_FOUND', 'Application not found.');
    await applicationJobAccess(current, application.job, write, client);
  }
  return application;
}

// 3. A finite transition graph leaves hiring decisions with authorized human recruiters.
export const transitions: Record<ApplicationStatus, ApplicationStatus[]> = {
  SUBMITTED: ['VIEWED', 'UNDER_REVIEW', 'SHORTLISTED', 'REJECTED', 'WITHDRAWN'],
  VIEWED: ['UNDER_REVIEW', 'SHORTLISTED', 'REJECTED', 'WITHDRAWN'],
  UNDER_REVIEW: ['SHORTLISTED', 'REJECTED', 'WITHDRAWN'],
  SHORTLISTED: ['INTERVIEW_SCHEDULED', 'OFFERED', 'REJECTED', 'WITHDRAWN'],
  INTERVIEW_SCHEDULED: ['OFFERED', 'REJECTED', 'WITHDRAWN'],
  OFFERED: ['HIRED', 'REJECTED', 'WITHDRAWN'],
  HIRED: [],
  REJECTED: [],
  WITHDRAWN: [],
};

export async function updateApplicationStatus(
  current: Actor,
  id: string,
  status: ApplicationStatus,
  internalReason?: string,
) {
  return transaction(async (client) => {
    const application = await applicationAccess(current, id, true, client);
    assert(
      !internalReason || (current.role === 'RECRUITER' && status === 'REJECTED'),
      422,
      'INVALID_REASON',
      'Internal reasons are available for manual recruiter rejection only.',
    );
    assert(
      current.role === 'CANDIDATE' ? status === 'WITHDRAWN' : status !== 'WITHDRAWN',
      403,
      'FORBIDDEN',
      'This account cannot set that status.',
    );
    assert(
      transitions[application.status].includes(status),
      409,
      'INVALID_TRANSITION',
      'Invalid application status transition.',
    );
    assert(
      status !== 'INTERVIEW_SCHEDULED',
      409,
      'INTERVIEW_REQUIRED',
      'Use interview scheduling to create an interview record.',
    );
    const data = await client.application.update({
      where: { id },
      data: { status, history: { create: { status, actorId: current.id } } },
    });
    await client.auditLog.create({
      data: { actorId: current.id, action: `APPLICATION_STATUS_${status}`, resourceId: id },
    });
    if (internalReason)
      await client.recruiterNote.create({
        data: {
          applicationId: id,
          authorId: current.id,
          text: `Internal rejection reason: ${internalReason}`,
        },
      });
    await notify(client, application.candidateId, 'application:status-updated', {
      applicationId: id,
      status,
    });
    await notifyCompany(client, application.job.companyId, 'application:status-updated', {
      applicationId: id,
      status,
    });
    return data;
  });
}
