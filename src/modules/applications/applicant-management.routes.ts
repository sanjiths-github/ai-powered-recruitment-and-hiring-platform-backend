import { AI_PROMPT_VERSION } from '../ai/task-policy.js';
import { applicationAiRequirements } from './application-ai-requirements.js';
import { comparisonFingerprint, applicationEvidence } from './applicant-ai-evidence.js';
import { applicantQuerySchema } from './applicant-query.schema.js';
import { Router } from 'express';
import { Prisma, ApplicationStatus } from '@prisma/client';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import { idParam } from '../../utils/http.js';
import { applicationAccess, transitions } from './application.service.js';
import { authorizedApplicationWhere } from './applicant-policy.js';
import {
  analyzeSubmission,
  applicantCalculationVersion,
  professionalSchema,
  snapshotProfessional,
  professionalAiSource,
} from './applicant-analysis.js';
import { hash } from '../../utils/crypto.js';
import { emitCompanyEvent } from '../companies/company-profile.service.js';
import { jobInclude, publicJob } from '../jobs/job.repository.js';

const include = {
  candidate: {
    select: {
      id: true,
      name: true,
      candidate: { include: { skills: { include: { skill: true } } } },
    },
  },
  job: {
    select: {
      id: true,
      title: true,
      companyId: true,
      recruiterId: true,
      updatedAt: true,
      skills: { include: { skill: true } },
    },
  },
  resume: { select: { id: true, name: true, size: true, sha256: true, createdAt: true } },
  conversation: { select: { id: true } },
} satisfies Prisma.ApplicationInclude;
type ApplicationRow = Prisma.ApplicationGetPayload<{ include: typeof include }>;
async function project(row: ApplicationRow, role: string) {
  const parsed = professionalSchema.safeParse(row.professionalSnapshot);
  const professional = parsed.success
    ? parsed.data
    : snapshotProfessional(row.candidate.candidate, row.candidate.name);
  const match = row.analysis as ReturnType<typeof analyzeSubmission>;
  const stale = Boolean(
    match &&
    (match.version !== applicantCalculationVersion ||
      (match.basis === 'CURRENT_VACANCY' &&
        row.analysisJobUpdatedAt?.getTime() !== row.job.updatedAt.getTime())),
  );
  const submittedSkills = z
    .array(
      z.object({
        skillId: z.string(),
        requirement: z.string(),
        skill: z.object({ name: z.string() }),
      }),
    )
    .safeParse((row.jobSnapshot as { skills?: unknown }).skills);
  return {
    id: row.id,
    candidate: { id: row.candidate.id, name: row.candidate.name },
    professional: professional
      ? Object.fromEntries(
          Object.entries(professional).filter(
            ([key]) => !['searchText', 'submittedName'].includes(key),
          ),
        )
      : null,
    professionalSource: parsed.success ? 'AT_SUBMISSION' : 'CURRENT_PROFILE_NO_SUBMISSION_SNAPSHOT',
    job: {
      id: row.job.id,
      title: row.job.title,
      skills: submittedSkills.success
        ? submittedSkills.data.map((s) => ({
            id: s.skillId,
            name: s.skill.name,
            requirement: s.requirement,
          }))
        : row.job.skills.map((s) => ({
            id: s.skillId,
            name: s.skill.name,
            requirement: s.requirement,
          })),
    },
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    submittedResume: row.resume
      ? { ...row.resume, mime: 'application/pdf', version: row.resume.sha256.slice(0, 12) }
      : null,
    conversation: row.conversation,
    matching: match,
    relevanceScore: stale ? null : row.relevanceScore,
    analysisStatus: stale ? 'OUTDATED' : match ? 'COMPLETED' : 'UNAVAILABLE',
    availableActions:
      role === 'VIEWER'
        ? []
        : transitions[row.status].filter((s) => s !== 'WITHDRAWN' && s !== 'INTERVIEW_SCHEDULED'),
    permissions: {
      canWrite: role !== 'VIEWER',
      canSchedule: role !== 'VIEWER' && ['SHORTLISTED', 'INTERVIEW_SCHEDULED'].includes(row.status),
    },
  };
}
export const applicantManagementRoutes = Router();
applicantManagementRoutes.use('/recruiters/applications', authenticate, authorize('RECRUITER'));
applicantManagementRoutes.get('/recruiters/applications', async (req, res) => {
  const q = applicantQuerySchema.parse(req.query);
  assert(
    q.minExperience === undefined ||
      q.maxExperience === undefined ||
      q.minExperience <= q.maxExperience,
    422,
    'INVALID_RANGE',
    'Minimum experience must not exceed maximum experience.',
  );
  assert(
    q.minimumMatchScore === undefined ||
      q.maximumMatchScore === undefined ||
      q.minimumMatchScore <= q.maximumMatchScore,
    422,
    'INVALID_RANGE',
    'Minimum relevance must not exceed maximum relevance.',
  );
  assert(
    !q.from || !q.to || q.from <= q.to,
    422,
    'INVALID_RANGE',
    'Start date must not follow end date.',
  );
  const current = actor(req);
  const member = await companyAccess(current, q.companyId);
  const base: Prisma.ApplicationWhereInput = {
    AND: [
      authorizedApplicationWhere(current),
      { job: { companyId: q.companyId } },
      ...(q.jobId ? [{ jobId: q.jobId }] : []),
    ],
  };
  const filters: Prisma.ApplicationWhereInput[] = [base];
  if (
    q.analysis === 'available' ||
    q.analysis === 'outdated' ||
    q.minimumMatchScore !== undefined ||
    q.maximumMatchScore !== undefined ||
    q.salaryCompatibility
  ) {
    const valid = Prisma.sql`a."analysis"->>'version'=${applicantCalculationVersion} AND (COALESCE(a."analysis"->>'basis','SUBMISSION')<>'CURRENT_VACANCY' OR a."analysisJobUpdatedAt"=j."updatedAt")`;
    const clause =
      q.analysis === 'outdated' ? Prisma.sql`a."analysis" IS NOT NULL AND NOT (${valid})` : valid;
    const ids = await database.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT a.id FROM "Application" a JOIN "Job" j ON j.id=a."jobId" WHERE j."companyId"=${q.companyId}::uuid AND (${clause})`,
    );
    filters.push({ id: { in: ids.map((r) => r.id) } });
  }
  if (q.search) {
    const term = `%${q.search.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    // Parameterized SQL uses the expression/trigram index; no whole-company client filtering.
    const ids = await database.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT a.id FROM "Application" a JOIN "Job" j ON j.id=a."jobId" JOIN "User" u ON u.id=a."candidateId" WHERE j."companyId"=${q.companyId}::uuid AND ((a."professionalSnapshot"->>'searchText') ILIKE ${term} OR (a."professionalSnapshot" IS NULL AND u.name ILIKE ${term}) OR j.title ILIKE ${term} OR j.details->>'reference' ILIKE ${term})`,
    );
    filters.push({ id: { in: ids.map((i) => i.id) } });
  }
  if (q.status) filters.push({ status: q.status });
  if (q.from || q.to)
    filters.push({
      createdAt: {
        ...(q.from ? { gte: new Date(q.from) } : {}),
        ...(q.to ? { lt: new Date(new Date(q.to).getTime() + 86400000) } : {}),
      },
    });
  if (q.minExperience !== undefined)
    filters.push({ professionalSnapshot: { path: ['experienceYears'], gte: q.minExperience } });
  if (q.maxExperience !== undefined)
    filters.push({ professionalSnapshot: { path: ['experienceYears'], lte: q.maxExperience } });
  for (const [key, value] of [
    ['workModes', q.workMode],
    ['employmentTypes', q.employmentType],
  ] as const)
    if (value) filters.push({ professionalSnapshot: { path: [key], array_contains: [value] } });
  for (const [value, requirement] of [
    [q.skill, null],
    [q.requiredSkill, 'REQUIRED'],
    [q.preferredSkill, 'PREFERRED'],
  ] as const) {
    if (!value) continue;
    const skill = await database.skill.findFirst({
      where: {
        active: true,
        approved: true,
        OR: [
          { normalizedName: value.toLowerCase() },
          { slug: value.toLowerCase() },
          { aliases: { some: { normalizedName: value.toLowerCase() } } },
        ],
      },
    });
    filters.push(
      skill
        ? { professionalSnapshot: { path: ['skills'], array_contains: [{ id: skill.id }] } }
        : { id: { in: [] } },
    );
    if (skill && requirement)
      filters.push({
        jobSnapshot: { path: ['skills'], array_contains: [{ skillId: skill.id, requirement }] },
      });
  }
  if (q.qualification) {
    const term = `%${q.qualification.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    const ids = await database.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT a.id FROM "Application" a JOIN "Job" j ON j.id=a."jobId" WHERE j."companyId"=${q.companyId}::uuid AND (a."professionalSnapshot"->'education')::text ILIKE ${term}`,
    );
    filters.push({ id: { in: ids.map((r) => r.id) } });
  }
  if (q.location)
    filters.push({
      OR: [
        { professionalSnapshot: { path: ['country'], equals: q.location.toUpperCase() } },
        { professionalSnapshot: { path: ['city'], equals: q.location } },
      ],
    });
  if (q.salaryCompatibility)
    filters.push({
      analysis: {
        path: ['salaryMatch'],
        equals:
          q.salaryCompatibility === 'unknown'
            ? Prisma.JsonNull
            : q.salaryCompatibility === 'compatible',
      },
    });
  if (
    q.analysis === 'available' ||
    q.minimumMatchScore !== undefined ||
    q.maximumMatchScore !== undefined
  )
    filters.push({ analysis: { path: ['version'], equals: applicantCalculationVersion } });
  if (q.analysis === 'unavailable') filters.push({ analysis: { equals: Prisma.DbNull } });
  if (q.minimumMatchScore !== undefined || q.maximumMatchScore !== undefined)
    filters.push({ relevanceScore: { gte: q.minimumMatchScore, lte: q.maximumMatchScore } });
  const where: Prisma.ApplicationWhereInput = { AND: filters };
  const order: Prisma.ApplicationOrderByWithRelationInput =
    q.sort === 'oldest'
      ? { createdAt: 'asc' }
      : q.sort === 'updated'
        ? { updatedAt: 'desc' }
        : q.sort.startsWith('score')
          ? { relevanceScore: { sort: q.sort === 'score-desc' ? 'desc' : 'asc', nulls: 'last' } }
          : q.sort.startsWith('name')
            ? { candidate: { name: q.sort === 'name-asc' ? 'asc' : 'desc' } }
            : { createdAt: 'desc' };
  // Professional experience is snapshotted; database ordering uses a safe fixed JSON expression.
  const total = await database.application.count({ where });
  const page = Math.min(q.page, Math.max(1, Math.ceil(total / q.limit)));
  let rows: ApplicationRow[];
  if (q.sort === 'experience' || q.sort.startsWith('score')) {
    const filtered = await database.application.findMany({ where, select: { id: true } });
    const expression =
      q.sort === 'experience'
        ? Prisma.sql`(a."professionalSnapshot"->>'experienceYears')::float`
        : Prisma.sql`CASE WHEN a."analysis"->>'version'=${applicantCalculationVersion} AND (COALESCE(a."analysis"->>'basis','SUBMISSION')<>'CURRENT_VACANCY' OR a."analysisJobUpdatedAt"=j."updatedAt") THEN a."relevanceScore" ELSE NULL END`;
    const direction = q.sort === 'score-asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    const ordered = filtered.length
      ? await database.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT a.id FROM "Application" a JOIN "Job" j ON j.id=a."jobId" WHERE a.id IN (${Prisma.join(filtered.map((r) => Prisma.sql`${r.id}::uuid`))}) ORDER BY ${expression} ${direction} NULLS LAST,a.id ASC LIMIT ${q.limit} OFFSET ${(page - 1) * q.limit}`,
        )
      : [];
    const found = await database.application.findMany({
      where: { AND: [where, { id: { in: ordered.map((r) => r.id) } }] },
      include,
    });
    rows = ordered.flatMap((r) => {
      const item = found.find((f) => f.id === r.id);
      return item ? [item] : [];
    });
  } else
    rows = await database.application.findMany({
      where,
      include,
      orderBy: [order, { id: 'asc' }],
      take: q.limit,
      skip: (page - 1) * q.limit,
    });
  const groups = await database.application.groupBy({ by: ['status'], where: base, _count: true });
  const counts = Object.fromEntries(
    Object.values(ApplicationStatus).map((s) => [
      s,
      groups.find((g) => g.status === s)?._count ?? 0,
    ]),
  );
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const month = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const [thisMonth, todayNew, shortlistedWeek, uniqueCandidates] = await Promise.all([
    database.application.count({ where: { AND: [base, { createdAt: { gte: month } }] } }),
    database.application.count({
      where: { AND: [base, { status: 'SUBMITTED', createdAt: { gte: today } }] },
    }),
    database.application.count({
      where: {
        AND: [
          base,
          {
            history: {
              some: {
                status: 'SHORTLISTED',
                createdAt: { gte: new Date(Date.now() - 7 * 86400000) },
              },
            },
          },
        ],
      },
    }),
    database.application.findMany({
      where: base,
      distinct: ['candidateId'],
      select: { candidateId: true },
    }),
  ]);
  res.json({
    success: true,
    data: {
      items: await Promise.all(rows.map((r) => project(r, member.role))),
      counts,
      statistics: {
        totalApplications: Object.values(counts).reduce((a, b) => a + b, 0),
        newApplications: counts.SUBMITTED,
        shortlisted: counts.SHORTLISTED,
        interviewScheduled: counts.INTERVIEW_SCHEDULED,
        hired: counts.HIRED,
        thisMonth,
        todayNew,
        shortlistedWeek,
        uniqueCandidates: uniqueCandidates.length,
      },
      pagination: {
        page,
        limit: q.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / q.limit)),
      },
      canWrite: member.role !== 'VIEWER',
    },
  });
});
applicantManagementRoutes.get('/recruiters/applications/compare', async (req, res) => {
  const companyId = z.string().uuid().parse(req.query.companyId);
  const ids = z
    .array(z.string().uuid())
    .min(2)
    .max(4)
    .parse(String(req.query.ids ?? '').split(','));
  assert(
    new Set(ids).size === ids.length,
    422,
    'DUPLICATE_APPLICATION',
    'Select distinct applications.',
  );
  const result = await transaction(async (client) => {
    const member = await companyAccess(actor(req), companyId, false, client);
    const rows = await client.application.findMany({
      where: {
        AND: [authorizedApplicationWhere(actor(req)), { id: { in: ids }, job: { companyId } }],
      },
      include,
    });
    assert(
      rows.length === ids.length,
      404,
      'NOT_FOUND',
      'One or more applications are unavailable.',
    );
    assert(
      new Set(rows.map((r) => r.jobId)).size === 1,
      409,
      'SAME_VACANCY_REQUIRED',
      'Compare applications for the same vacancy only.',
    );
    assert(
      !rows.some(
        (r) =>
          (r.analysis as ReturnType<typeof analyzeSubmission>)?.basis === 'CURRENT_VACANCY' &&
          r.analysisJobUpdatedAt?.getTime() !== r.job.updatedAt.getTime(),
      ),
      409,
      'ANALYSIS_OUTDATED',
      'Recalculate outdated current-vacancy analyses before comparison.',
    );
    const fingerprints = rows.map((r) => {
      const match = r.analysis as ReturnType<typeof analyzeSubmission>;
      return match?.basis === 'CURRENT_VACANCY'
        ? `CURRENT:${match.requirementsFingerprint}`
        : `SUBMISSION:${comparisonFingerprint(r.jobSnapshot)}`;
    });
    const versions = rows.map(
      (r) => (r.analysis as { version?: string } | null)?.version ?? applicantCalculationVersion,
    );
    assert(
      new Set(fingerprints).size === 1 && new Set(versions).size === 1,
      409,
      'REQUIREMENTS_DIFFER',
      'Compared applications must share submission requirements and scoring version.',
    );
    return Promise.all(
      ids.map(async (id, index) => {
        const row = rows.find((r) => r.id === id)!;
        return {
          ...(await project(row, member.role)),
          candidate: { id: row.candidateId, name: `Applicant ${index + 1}` },
          coverLetter: row.coverLetter,
          answers: row.answers,
          jobSnapshot: row.jobSnapshot,
          notes: [],
          history: [],
          interviews: [],
          tasks: [],
        };
      }),
    );
  });
  res.json({ success: true, data: { items: result } });
});
applicantManagementRoutes.get('/recruiters/applications/:id', async (req, res) => {
  const current = actor(req);
  const app = await applicationAccess(current, idParam(req));
  if (req.query.companyId)
    assert(
      app.job.companyId === z.string().uuid().parse(req.query.companyId),
      404,
      'NOT_FOUND',
      'Application not found in this workspace.',
    );
  const member = await companyAccess(current, app.job.companyId);
  const row = await database.application.findUniqueOrThrow({ where: { id: app.id }, include });
  const tasks = await database.aiTask.findMany({
    where: { userId: current.id, input: { path: ['applicationId'], equals: app.id } },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      kind: true,
      status: true,
      output: true,
      error: true,
      createdAt: true,
      input: true,
    },
  });
  const resume = app.resumeId
    ? await database.resume.findUnique({ where: { id: app.resumeId }, select: { text: true } })
    : null;
  const capturedProfile = professionalSchema.safeParse(app.professionalSnapshot);
  const currentSource = professionalAiSource(
    capturedProfile.success ? capturedProfile.data : null,
    app.analysis,
    resume?.text ?? '',
    [row.candidate.name, ...row.candidate.name.split(' ')],
    await applicationAiRequirements(app, database, false),
  );
  const currentSourceHash = hash(currentSource);
  const aiAvailableKinds = capturedProfile.success
    ? [
        'APPLICATION_RESUME',
        'APPLICATION_SUMMARY',
        'APPLICATION_EXPLANATION',
        'APPLICATION_QUESTIONS',
      ].filter((kind) => applicationEvidence(currentSource, kind).length > 0)
    : [];
  const projection = await project(row, member.role);
  const notes = await database.recruiterNote.findMany({
    where: { applicationId: app.id },
    orderBy: { createdAt: 'desc' },
  });
  const authors = await database.user.findMany({
    where: {
      id: {
        in: [...new Set([...notes.map((n) => n.authorId), ...app.history.map((h) => h.actorId)])],
      },
    },
    select: {
      id: true,
      name: true,
      memberships: {
        where: { companyId: app.job.companyId, active: true },
        select: { role: true },
      },
    },
  });
  res.json({
    success: true,
    data: {
      ...projection,
      coverLetter: app.coverLetter,
      answers: app.answers,
      jobSnapshot: app.jobSnapshot,
      history: app.history.map((h) => ({
        ...h,
        actorName:
          h.actorId === app.candidateId
            ? 'Candidate'
            : (authors.find((a) => a.id === h.actorId)?.name ?? 'Former recruiter'),
      })),
      interviews: app.interviews,
      aiAvailableKinds,
      tasks: tasks.map(({ input, ...task }) => ({
        ...task,
        outdated:
          (input as { sourceHash?: string }).sourceHash !== currentSourceHash ||
          (input as { promptVersion?: string }).promptVersion !== AI_PROMPT_VERSION ||
          projection.analysisStatus === 'OUTDATED',
      })),
      notes: notes.map((n) => ({
        ...n,
        author: authors.find((a) => a.id === n.authorId)?.name ?? 'Former recruiter',
        role: authors.find((a) => a.id === n.authorId)?.memberships[0]?.role ?? 'Former member',
        canEdit: member.role !== 'VIEWER' && n.authorId === current.id,
      })),
    },
  });
});
applicantManagementRoutes.post(
  '/recruiters/applications/:id/recalculate-match',
  async (req, res) => {
    const { basis } = z
      .object({ basis: z.enum(['SUBMISSION', 'CURRENT_VACANCY']).default('SUBMISSION') })
      .strict()
      .parse(req.body ?? {});
    const result = await transaction(async (client) => {
      const app = await applicationAccess(actor(req), idParam(req), true, client);
      const profile = professionalSchema.safeParse(app.professionalSnapshot);
      assert(
        profile.success,
        409,
        'SNAPSHOT_UNAVAILABLE',
        'No application-time profile snapshot exists. Review the original resume manually.',
      );
      const currentJob =
        basis === 'CURRENT_VACANCY'
          ? await client.job.findUniqueOrThrow({ where: { id: app.jobId }, include: jobInclude })
          : null;
      const sourceJob = currentJob
        ? (JSON.parse(JSON.stringify(publicJob(currentJob))) as Prisma.JsonValue)
        : app.jobSnapshot;
      const analysis = analyzeSubmission(profile.data, sourceJob);
      assert(
        analysis,
        409,
        'REQUIREMENTS_UNAVAILABLE',
        'The submitted vacancy requirements are unavailable.',
      );
      analysis.basis = basis;
      if (currentJob)
        analysis.source =
          'Candidate-confirmed profile at submission and current vacancy requirements';
      await client.application.update({
        where: { id: app.id },
        data: {
          analysis,
          relevanceScore: analysis.matchScore,
          analysisCalculatedAt: new Date(),
          analysisJobUpdatedAt: currentJob?.updatedAt ?? null,
        },
      });
      await client.auditLog.create({
        data: { actorId: actor(req).id, action: `APPLICATION_MATCH_${basis}`, resourceId: app.id },
      });
      await emitCompanyEvent(client, app.job.companyId, 'application:analysis-updated', {
        applicationId: app.id,
      });
      return analysis;
    });
    res.json({ success: true, data: result });
  },
);
const noteSchema = z.object({ text: z.string().trim().min(1).max(10000) }).strict();
applicantManagementRoutes.patch('/recruiters/applications/:id/notes/:noteId', async (req, res) => {
  const input = noteSchema.parse(req.body);
  const id = idParam(req);
  const noteId = z.string().uuid().parse(req.params.noteId);
  await applicationAccess(actor(req), id, true);
  const note = await database.recruiterNote.findFirst({
    where: { id: noteId, applicationId: id, authorId: actor(req).id },
  });
  assert(note, 404, 'NOT_FOUND', 'Note not found.');
  const result = await transaction(async (client) => {
    const application = await applicationAccess(actor(req), id, true, client);
    const updated = await client.recruiterNote.update({ where: { id: note.id }, data: input });
    await client.auditLog.create({
      data: { actorId: actor(req).id, action: 'APPLICATION_NOTE_EDITED', resourceId: note.id },
    });
    await emitCompanyEvent(client, application.job.companyId, 'application:notes-updated', {
      applicationId: id,
    });
    return updated;
  });
  res.json({ success: true, data: result });
});
applicantManagementRoutes.delete('/recruiters/applications/:id/notes/:noteId', async (req, res) => {
  const id = idParam(req);
  const noteId = z.string().uuid().parse(req.params.noteId);
  await transaction(async (client) => {
    const application = await applicationAccess(actor(req), id, true, client);
    const result = await client.recruiterNote.deleteMany({
      where: { id: noteId, applicationId: id, authorId: actor(req).id },
    });
    assert(result.count, 404, 'NOT_FOUND', 'Note not found.');
    await client.auditLog.create({
      data: { actorId: actor(req).id, action: 'APPLICATION_NOTE_DELETED', resourceId: noteId },
    });
    await emitCompanyEvent(client, application.job.companyId, 'application:notes-updated', {
      applicationId: id,
    });
  });
  res.json({ success: true, data: { deleted: true } });
});
