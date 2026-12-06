import { recruiterIdentityProfileSchema } from '../modules/companies/recruiter-identity.schema.js';
// 1. OpenAPI contracts are generated from the same Zod body schemas used by the API.
import { z } from 'zod';
import { env } from './env.js';
import {
  registerSchema,
  loginSchema,
  tokenSchema,
  emailSchema,
  resetSchema,
  changePasswordSchema,
} from '../modules/auth/auth.schema.js';
import { companySchema, recruiterSchema } from '../modules/companies/company.schema.js';
import { candidateSchema } from '../modules/candidates/candidate.schema.js';
import {
  jobSchema,
  jobStatusSchema,
  searchSchema,
  draftJobSchema,
} from '../modules/jobs/job.schema.js';
import { managementQuery } from '../modules/jobs/job-management.service.js';
import { applicantQuerySchema } from '../modules/applications/applicant-query.schema.js';
import {
  applicationSchema,
  applicationStatusSchema,
} from '../modules/applications/application.schema.js';
import { aiRequestSchema } from '../modules/ai/ai.schema.js';
import { sendMessageSchema } from '../modules/conversations/conversation.schema.js';
import {
  scheduleSchema,
  rescheduleSchema,
  feedbackSchema,
} from '../modules/interviews/interview.schema.js';
import { interviewAiRequest } from '../modules/interviews/interview-ai.service.js';

type Operation = {
  method: string;
  path: string;
  summary: string;
  public?: boolean;
  body?: z.ZodType;
  status?: number;
  multipart?: boolean;
};
const operations: Operation[] = [
  {
    method: 'delete',
    path: '/message-attachments/{id}',
    summary: 'Uploader-only deletion of an unsent private attachment',
  },
  {
    method: 'get',
    path: '/public/recruiters/{id}',
    public: true,
    summary:
      'Opt-in public professional profile for an active company membership; companyId query is required',
  },
  {
    method: 'get',
    path: '/public/recruiters/{id}/image/{kind}',
    public: true,
    summary:
      'Explicitly public avatar or cover of an active recruiter; companyId query is required',
  },
  {
    method: 'get',
    path: '/recruiters/me/profile',
    summary:
      'Personal professional profile and read-only company membership; companyId query is required',
  },
  {
    method: 'patch',
    path: '/recruiters/me/profile',
    summary: 'Update own identity and public visibility without altering company permissions',
    body: recruiterIdentityProfileSchema,
  },
  {
    method: 'get',
    path: '/recruiters/{id}/avatar',
    summary: 'Private avatar for current company peers; companyId query is required',
  },
  { method: 'get', path: '/recruiters/me/cover', summary: 'Read own private background image' },
  {
    method: 'post',
    path: '/recruiters/me/cover',
    summary: 'Upload own PNG, JPEG or WebP background up to 2 MB',
    multipart: true,
    status: 201,
  },
  {
    method: 'get',
    path: '/recruiters/jobs/{id}/assignment',
    summary:
      'Administrator-only eligible assignees, conversation metadata and assignment audit history; no message contents',
  },
  {
    method: 'post',
    path: '/recruiters/jobs/{id}/assignment',
    summary:
      'Administrator job reassignment; revoke previous participants and fence historical messages',
    body: z
      .object({ recruiterId: z.string().uuid(), reason: z.string().min(5).max(1000) })
      .strict(),
  },
  {
    method: 'post',
    path: '/recruiters/conversations/{id}/handover',
    summary:
      'Explicit audited administrator transfer of prior private history with candidate notification',
    body: z
      .object({ reason: z.string().min(10).max(1000), confirmHistoryTransfer: z.literal(true) })
      .strict(),
  },
  {
    method: 'post',
    path: '/conversations/{id}/attachments',
    summary: 'Participant-only PNG, JPEG or PDF upload up to 5 MB',
    multipart: true,
    status: 201,
  },
  {
    method: 'get',
    path: '/message-attachments/{id}',
    summary: 'Download a private attachment after live participation and message-epoch checks',
  },

  {
    method: 'get',
    path: '/ai/capabilities',
    summary:
      'Authenticated local model inventory, task routing, resource budgets and installation status; no credits consumed',
  },
  {
    method: 'post',
    path: '/company-invitations/inspect',
    public: true,
    summary:
      'Validate an email-bound invitation; return company, assigned role and existing-account state',
    body: z.object({ token: z.string().min(32).max(200) }).strict(),
  },
  {
    method: 'post',
    path: '/company-invitations/logo',
    public: true,
    summary: 'Read company logo with a valid invitation credential',
    body: z.object({ token: z.string().min(32).max(200) }).strict(),
  },
  {
    method: 'post',
    path: '/company-invitations/register',
    public: true,
    status: 201,
    summary:
      'Atomically create an email-bound recruiter account, consume the invitation and activate membership',
    body: z
      .object({
        token: z.string().min(32).max(200),
        name: z.string().min(2).max(120),
        password: z.string().min(12).max(72),
        confirmPassword: z.string().min(12).max(72),
      })
      .strict(),
  },
  {
    method: 'get',
    path: '/recruiters/applications',
    summary:
      'Authorized submitted applications, real stage counts, professional filters and pagination',
  },
  {
    method: 'get',
    path: '/recruiters/applications/compare',
    summary:
      'Compare two to four authorized applications with identical vacancy requirements and scoring version',
  },
  {
    method: 'get',
    path: '/recruiters/applications/{id}',
    summary:
      'Private submission documents, professional snapshot, matching, notes, tasks and persisted timeline',
  },
  {
    method: 'post',
    path: '/recruiters/applications/{id}/recalculate-match',
    summary:
      'Explicitly recalculate original or current vacancy relevance using the shared deterministic engine; no AI credits',
    body: z
      .object({ basis: z.enum(['SUBMISSION', 'CURRENT_VACANCY']).default('SUBMISSION') })
      .strict(),
  },
  {
    method: 'patch',
    path: '/recruiters/applications/{id}/notes/{noteId}',
    summary: 'Edit own private application note with current job access and audit',
    body: z.object({ text: z.string().trim().min(1).max(10000) }).strict(),
  },
  {
    method: 'delete',
    path: '/recruiters/applications/{id}/notes/{noteId}',
    summary: 'Delete own private application note and retain an audit record',
  },
  {
    method: 'post',
    path: '/auth/register',
    summary: 'Register a candidate or recruiter',
    public: true,
    body: registerSchema,
    status: 202,
  },
  {
    method: 'post',
    path: '/auth/login',
    summary: 'Sign in; returns access token and CSRF token and sets HttpOnly refresh cookie',
    public: true,
    body: loginSchema,
  },
  {
    method: 'post',
    path: '/auth/verify-email',
    summary: 'Consume email verification token',
    public: true,
    body: tokenSchema,
  },
  {
    method: 'post',
    path: '/auth/resend-verification',
    summary: 'Request verification email',
    public: true,
    body: emailSchema,
    status: 202,
  },
  {
    method: 'post',
    path: '/auth/forgot-password',
    summary: 'Request password reset email',
    public: true,
    body: emailSchema,
    status: 202,
  },
  {
    method: 'post',
    path: '/auth/reset-password',
    summary: 'Consume reset token',
    public: true,
    body: resetSchema,
  },
  {
    method: 'patch',
    path: '/auth/change-password',
    summary: 'Change password and revoke all sessions',
    body: changePasswordSchema,
  },
  {
    method: 'post',
    path: '/auth/refresh',
    summary: 'Rotate cookie; requires frontend Origin and X-CSRF-Token',
    public: true,
  },
  { method: 'get', path: '/auth/me', summary: 'Current account' },
  { method: 'get', path: '/auth/sessions', summary: 'Current active sessions' },
  { method: 'post', path: '/auth/logout', summary: 'Revoke current session' },
  { method: 'post', path: '/auth/logout-all', summary: 'Revoke all sessions' },
  { method: 'get', path: '/recruiters/me', summary: 'Recruiter profile' },
  {
    method: 'patch',
    path: '/recruiters/me',
    summary: 'Confirm professional recruiter profile',
    body: recruiterSchema,
  },
  { method: 'get', path: '/recruiters/me/onboarding', summary: 'Resume persisted onboarding' },
  {
    method: 'post',
    path: '/companies',
    summary: 'Create company with owner membership',
    body: companySchema,
    status: 201,
  },
  { method: 'get', path: '/companies/search', summary: 'Find verified companies', public: true },
  { method: 'get', path: '/companies/{slug}', summary: 'Approved public company', public: true },
  {
    method: 'patch',
    path: '/companies/{id}',
    summary: 'Update company; requires new verification',
    body: companySchema.partial(),
  },
  {
    method: 'get',
    path: '/companies/{id}/memberships',
    summary: 'Authorized team membership list',
  },
  {
    method: 'post',
    path: '/companies/{id}/verification',
    summary: 'Request manual company verification',
    status: 201,
  },
  {
    method: 'get',
    path: '/skills',
    summary: 'Skills and alias autocomplete; q, page, limit',
    public: true,
  },
  { method: 'get', path: '/categories', summary: 'Active job categories', public: true },
  {
    method: 'get',
    path: '/jobs',
    summary:
      'Published jobs; q, skills, skillMatch, workMode, country, salary filters, sort, page, limit',
    public: true,
  },
  { method: 'get', path: '/jobs/mine', summary: 'Company jobs including drafts' },
  { method: 'get', path: '/jobs/{id}', summary: 'Published job', public: true },
  {
    method: 'get',
    path: '/jobs/{id}/manage',
    summary: 'Company-authorized job management details',
  },
  { method: 'post', path: '/jobs', summary: 'Create draft', body: jobSchema, status: 201 },
  { method: 'put', path: '/jobs/{id}', summary: 'Replace draft or paused job', body: jobSchema },
  {
    method: 'patch',
    path: '/jobs/{id}/status',
    summary: 'Publish, pause, close or archive',
    body: jobStatusSchema,
  },
  {
    method: 'get',
    path: '/candidates/me',
    summary: 'Private candidate profile and completion percentage',
  },
  {
    method: 'patch',
    path: '/candidates/me',
    summary: 'Explicitly confirm or edit professional data',
    body: candidateSchema,
  },
  { method: 'get', path: '/resumes', summary: 'Own resume versions' },
  {
    method: 'get',
    path: '/resumes/{id}/download',
    summary: 'Private resume download; owner or authorized application recruiter',
  },
  { method: 'delete', path: '/resumes/{id}', summary: 'Delete an unreferenced resume version' },
  { method: 'get', path: '/applications', summary: 'Own applications or company ATS' },
  {
    method: 'post',
    path: '/applications',
    summary: 'Explicitly submit with consent and immutable snapshots',
    body: applicationSchema,
    status: 201,
  },
  { method: 'get', path: '/applications/{id}', summary: 'Authorized application details' },
  {
    method: 'patch',
    path: '/applications/{id}/status',
    summary: 'Human-controlled application transition',
    body: applicationStatusSchema,
  },
  { method: 'get', path: '/applications/{id}/notes', summary: 'Private recruiter notes' },
  { method: 'get', path: '/matches/jobs', summary: 'Explainable candidate recommendations' },
  {
    method: 'get',
    path: '/matches/jobs/{id}/candidates',
    summary: 'Opted-in discovery for an authorized published vacancy',
  },
  { method: 'get', path: '/conversations', summary: 'Application conversations and unread counts' },
  {
    method: 'get',
    path: '/conversations/{id}/messages',
    summary: 'Private history; cursor and limit',
  },
  {
    method: 'post',
    path: '/conversations/{id}/messages',
    summary: 'Persist idempotent message',
    body: sendMessageSchema,
    status: 201,
  },
  {
    method: 'post',
    path: '/conversations/messages/{id}/read',
    summary: 'Recipient-confirmed read receipt',
  },
  {
    method: 'post',
    path: '/ai/tasks',
    summary: 'Queue a bounded recruitment AI task',
    body: aiRequestSchema,
    status: 202,
  },
  { method: 'get', path: '/ai/tasks/{id}', summary: 'Owner-only task result and reviewable draft' },
  { method: 'get', path: '/notifications', summary: 'Own notification inbox and unread count' },
  { method: 'patch', path: '/notifications/{id}/read', summary: 'Mark own notification read' },
  { method: 'patch', path: '/notifications/read-all', summary: 'Mark all notifications read' },
  {
    method: 'get',
    path: '/analytics/recruiter',
    summary: 'Authorized company recruitment counts; from and to UTC date filters',
  },
  { method: 'get', path: '/analytics/candidate', summary: 'Candidate dashboard metrics' },
  {
    method: 'get',
    path: '/subscriptions/plans',
    summary: 'Mock plans and database-defined limits',
  },
  { method: 'get', path: '/subscriptions/me', summary: 'Current subscriptions and monthly usage' },
  { method: 'get', path: '/admin/statistics', summary: 'Actual platform counts' },
  { method: 'get', path: '/admin/users', summary: 'Administrator user list' },
  { method: 'get', path: '/admin/companies', summary: 'Company verification history' },
  {
    method: 'get',
    path: '/admin/ai/tasks',
    summary: 'Task metadata; excludes private source and output',
  },
  { method: 'get', path: '/admin/audit', summary: 'Administrative audit records' },
  {
    method: 'delete',
    path: '/users/me',
    summary: 'Deactivate account and hide from future discovery; retain application history',
  },
];

// 2. Additional bounded workflows and administrator contracts.
operations.push(
  {
    method: 'get',
    path: '/ai/tasks/latest-company-description',
    summary:
      'Recover the current user’s latest company-scoped description draft without exposing source prompts',
  },
  {
    method: 'post',
    path: '/auth/register/candidate',
    summary: 'Candidate registration',
    public: true,
    body: registerSchema.omit({ role: true }),
    status: 202,
  },
  {
    method: 'post',
    path: '/auth/register/recruiter',
    summary: 'Recruiter registration',
    public: true,
    body: registerSchema.omit({ role: true }),
    status: 202,
  },
  { method: 'delete', path: '/auth/sessions/{id}', summary: 'Revoke an owned session' },
  {
    method: 'post',
    path: '/resumes',
    summary: 'Upload one private text PDF',
    multipart: true,
    status: 201,
  },
  {
    method: 'patch',
    path: '/resumes/{id}',
    summary: 'Rename owned resume',
    body: z.object({ name: z.string().min(1).max(150) }),
  },
  { method: 'get', path: '/candidates/me/saved-jobs', summary: 'Own saved job identifiers' },
  { method: 'put', path: '/candidates/me/saved-jobs/{id}', summary: 'Save a published job' },
  { method: 'delete', path: '/candidates/me/saved-jobs/{id}', summary: 'Unsave a job' },
  {
    method: 'post',
    path: '/applications/{id}/notes',
    summary: 'Add a company-private note',
    body: z.object({ text: z.string().min(1).max(10000) }),
    status: 201,
  },
  { method: 'get', path: '/invitations', summary: 'Own recruitment invitations' },
  {
    method: 'post',
    path: '/invitations',
    summary: 'Invite a discoverable candidate to an authorized job',
    body: z.object({
      candidateId: z.string().uuid(),
      jobId: z.string().uuid(),
      message: z.string().max(2000).optional(),
    }),
    status: 201,
  },
  {
    method: 'patch',
    path: '/invitations/{id}',
    summary: 'Candidate accepts or declines; does not submit an application',
    body: z.object({ status: z.enum(['ACCEPTED', 'DECLINED']) }),
  },
  {
    method: 'post',
    path: '/interviews',
    summary: 'Schedule an interview for a shortlisted applicant',
    body: z.object({
      applicationId: z.string().uuid(),
      title: z.string().min(3).max(200),
      type: z.enum(['PHONE', 'VIDEO', 'IN_PERSON', 'TECHNICAL', 'HR']),
      round: z.enum(['SCREENING', 'TECHNICAL', 'HR', 'FINAL']).default('SCREENING'),
      scheduledAt: z.string().datetime({ offset: true }),
      timezone: z.string(),
      duration: z.number().int().min(5).max(480),
      meetingUrl: z.string().url().optional(),
      instructions: z.string().max(3000).optional(),
    }),
    status: 201,
  },
  {
    method: 'patch',
    path: '/interviews/{id}/respond',
    summary: 'Candidate confirms or requests rescheduling',
    body: z.object({ status: z.enum(['CONFIRMED', 'RESCHEDULE_REQUESTED']) }),
  },
  { method: 'get', path: '/cover-letters', summary: 'Own editable cover letter drafts' },
  {
    method: 'patch',
    path: '/cover-letters/{id}',
    summary: 'Edit a draft',
    body: z.object({ text: z.string().max(15000) }),
  },
  {
    method: 'delete',
    path: '/cover-letters/{id}',
    summary: 'Delete own draft; application snapshot is preserved',
  },
  {
    method: 'get',
    path: '/ai/tasks/{id}/search-results',
    summary: 'Execute validated interpreted filters against published PostgreSQL jobs',
  },
  { method: 'get', path: '/saved-searches', summary: 'List own saved searches' },
  {
    method: 'post',
    path: '/saved-searches',
    summary: 'Save normal search filters with optional hourly alerts',
    body: z.object({
      name: z.string().max(100),
      filters: searchSchema,
      alertsEnabled: z.boolean().optional(),
    }),
    status: 201,
  },
  { method: 'delete', path: '/saved-searches/{id}', summary: 'Delete own saved search' },
  {
    method: 'put',
    path: '/companies/{id}/follow',
    summary: 'Follow a verified company for publication notifications',
  },
  { method: 'delete', path: '/companies/{id}/follow', summary: 'Unfollow a company' },
  {
    method: 'post',
    path: '/companies/{id}/invitations',
    summary: 'Owner invites a recruiter by email',
    body: z.object({
      email: z.string().email(),
      role: z.enum(['HIRING_MANAGER', 'RECRUITER', 'VIEWER']),
    }),
    status: 201,
  },
  {
    method: 'post',
    path: '/company-invitations/accept',
    summary: 'Verified recruiter consumes an email-bound invitation',
    body: tokenSchema,
  },
  {
    method: 'patch',
    path: '/companies/{id}/memberships/{membershipId}',
    summary: 'Owner changes or revokes a non-owner membership',
    body: z.object({
      role: z.enum(['HIRING_MANAGER', 'RECRUITER', 'VIEWER']).optional(),
      active: z.boolean().optional(),
    }),
  },
  { method: 'get', path: '/reports', summary: 'Administrator report list' },
  { method: 'get', path: '/reports/mine', summary: 'Own abuse reports' },
  {
    method: 'post',
    path: '/reports',
    summary: 'Report an accessible job or message',
    body: z.object({
      targetType: z.enum(['JOB', 'MESSAGE']),
      targetId: z.string().uuid(),
      reason: z.enum([
        'FAKE_JOB',
        'MISLEADING_DESCRIPTION',
        'PAYMENT_REQUEST',
        'SPAM',
        'DISCRIMINATORY_CONTENT',
        'INAPPROPRIATE_CONTENT',
        'SUSPICIOUS_COMPANY',
        'OTHER',
      ]),
      details: z.string().min(10).max(5000),
    }),
    status: 201,
  },
  {
    method: 'get',
    path: '/reports/{id}/evidence',
    summary: 'Audited administrator access to only the reported item',
  },
  {
    method: 'patch',
    path: '/reports/{id}',
    summary: 'Administrator records report resolution',
    body: z.object({
      status: z.enum(['INVESTIGATING', 'RESOLVED', 'DISMISSED']),
      resolution: z.string().min(5).max(3000),
    }),
  },
  {
    method: 'patch',
    path: '/admin/users/{id}/suspension',
    summary: 'Suspend or reactivate account',
    body: z.object({ suspended: z.boolean() }),
  },
  {
    method: 'patch',
    path: '/admin/recruiters/{id}/approval',
    summary: 'Manually approve or revoke recruiter',
    body: z.object({ approved: z.boolean() }),
  },
  {
    method: 'patch',
    path: '/admin/companies/{id}/verification',
    summary: 'Verify, reject or suspend company with reason',
    body: z.object({
      status: z.enum(['VERIFIED', 'REJECTED', 'SUSPENDED']),
      reason: z.string().min(3).max(2000),
    }),
  },
  {
    method: 'post',
    path: '/admin/skills',
    summary: 'Add canonical skill and explicit aliases',
    body: z.object({
      name: z.string().max(100),
      category: z.string().optional(),
      aliases: z.array(z.string()).optional(),
    }),
    status: 201,
  },
  {
    method: 'patch',
    path: '/admin/skills/{id}',
    summary: 'Activate or deactivate a referenced skill',
    body: z.object({ active: z.boolean() }),
  },
  {
    method: 'post',
    path: '/admin/categories',
    summary: 'Add active category',
    body: z.object({ name: z.string().min(2).max(120), parentId: z.string().uuid().optional() }),
    status: 201,
  },
  {
    method: 'post',
    path: '/subscriptions/assign',
    summary: 'Administrator assigns a mock plan without charging money',
    body: z.object({
      planId: z.string().uuid(),
      userId: z.string().uuid().optional(),
      companyId: z.string().uuid().optional(),
    }),
    status: 201,
  },
  {
    method: 'get',
    path: '/subscriptions/company/{id}',
    summary: 'Authorized company entitlement details',
  },
);

const paths: Record<string, Record<string, unknown>> = {};
// Interview operations share their request contracts with runtime validators.
operations.push(
  {
    method: 'post',
    path: '/recruiters/interviews',
    summary:
      'Schedule an authorized shortlisted applicant; UTC conflict checks and idempotency key',
    body: scheduleSchema,
    status: 201,
  },
  {
    method: 'post',
    path: '/recruiters/interviews/{id}/reschedule',
    summary: 'Revision-checked reschedule with organizer permission and calendar availability',
    body: rescheduleSchema,
  },
  {
    method: 'post',
    path: '/recruiters/interviews/{id}/feedback',
    summary: 'Submit or update own panel feedback; deterministic score and assessed coverage',
    body: feedbackSchema,
  },
  {
    method: 'get',
    path: '/integrations/google/callback',
    summary: 'Single-use browser/session-bound PKCE OAuth callback',
    public: true,
    status: 302,
  },
);
for (const route of ['status', 'connect', 'calendars'])
  operations.push({
    method: 'get',
    path: `/integrations/google/${route}`,
    summary: `Personal Google Calendar ${route}; companyId required`,
  });
for (const [method, route] of [
  ['patch', 'calendar'],
  ['post', 'disconnect'],
  ['post', 'availability'],
])
  operations.push({
    method,
    path: `/integrations/google/${route}`,
    summary: `Authorized personal Google Calendar ${route}`,
  });
for (const route of ['', '/calendar', '/context'])
  operations.push({
    method: 'get',
    path: `/recruiters/interviews${route}`,
    summary:
      'Company-authorized interview list, calendar or scheduling context; companyId required',
  });
operations.push({
  method: 'get',
  path: '/candidates/interviews',
  summary: 'Candidate own interviews; excludes recruiter notes, feedback and preparation',
});
for (const audience of ['recruiters', 'candidates']) {
  for (const suffix of ['', '/resume'])
    operations.push({
      method: 'get',
      path: `/${audience}/interviews/{id}${suffix}`,
      summary: `Authorized interview ${suffix ? 'submitted resume' : 'details'}`,
    });
  for (const method of ['get', 'post', 'patch'])
    operations.push({
      method,
      path: `/${audience}/interviews/{id}/preparation`,
      summary:
        'Own audience-specific AI preparation; POST returns task ID, PATCH saves reviewed edits',
      ...(method === 'post'
        ? { body: interviewAiRequest.omit({ kind: true, interviewId: true }), status: 202 }
        : {}),
    });
}
for (const action of ['cancel', 'start', 'complete', 'no-show', 'sync', 'retry-email'])
  operations.push({
    method: 'post',
    path: `/recruiters/interviews/{id}/${action}`,
    summary: `Authorized interview ${action}; organizer permissions apply to provider changes`,
  });
for (const action of ['accept', 'decline', 'request-reschedule'])
  operations.push({
    method: 'post',
    path: `/candidates/interviews/{id}/${action}`,
    summary: `Candidate own interview ${action}; independent of application hiring status`,
  });
for (const suffix of ['history', 'notes', 'feedback'])
  operations.push({
    method: 'get',
    path: `/recruiters/interviews/{id}/${suffix}`,
    summary: `Authorized interview ${suffix}; notes are author-private`,
  });
operations.push(
  {
    method: 'post',
    path: '/recruiters/interviews/{id}/notes',
    summary: 'Create own private interview note',
    body: z.object({ text: z.string().min(1).max(10000) }).strict(),
    status: 201,
  },
  {
    method: 'delete',
    path: '/recruiters/interviews/{id}/notes/{noteId}',
    summary: 'Delete own private note',
  },
  {
    method: 'patch',
    path: '/recruiters/interviews/{id}/panel',
    summary: 'Assign active company panel members; check overlap and refresh provider event',
  },
  {
    method: 'put',
    path: '/recruiters/interviews/{id}/scorecard',
    summary: 'Configure criterion weights totaling 100%; frozen after first feedback',
  },
  {
    method: 'post',
    path: '/recruiters/interviews/availability',
    summary:
      'Authorized candidate and active panel availability; no other workspace event contents',
  },
  {
    method: 'get',
    path: '/candidates/interviews/{id}/calendar.ics',
    summary: 'Candidate own interview calendar export',
  },
);
for (const kind of ['avatar', 'logo', 'cover']) {
  const path = kind === 'avatar' ? '/recruiters/me/avatar' : `/companies/{id}/${kind}`;
  operations.push({
    method: 'post',
    path,
    summary: `Upload a private PNG, JPEG or WebP ${kind}, at most 2 MB`,
    multipart: true,
    status: 201,
  });
  operations.push({ method: 'get', path, summary: `Read an authorized private ${kind} image` });
}
operations.push({
  method: 'get',
  path: '/recruiters/me/dashboard',
  summary:
    'Company-scoped dashboard, subscriptions and exactly 14 activity dates. Requires companyId; optional status filter.',
});
operations.push({
  method: 'get',
  path: '/recruiters/me/search',
  summary:
    'Authorized company search. Requires companyId and q of at least two characters; candidate results require verified recruiter permissions.',
});
// Company workspace reads and actions reuse the profile and team contracts.
for (const [method, path, summary] of [
  [
    'get',
    '/companies/{id}/dashboard',
    'Company statistics, completion, recent jobs and active team',
  ],
  ['get', '/companies/{id}/profile', 'Private company profile and current membership permissions'],
  ['get', '/companies/{id}/completion', 'Server-calculated company profile completion'],
  ['get', '/companies/{id}/catalogue', 'Benefits taxonomy and bounded editor input schema'],
  ['get', '/companies/{id}/members', 'Team membership directory'],
  ['get', '/companies/{id}/preview', 'Allowlisted public company profile preview'],
  ['get', '/companies/{id}/invitations', 'Owner-only invitation history without credentials'],
  [
    'post',
    '/companies/{id}/invitations/{invitationId}/{action}',
    'Owner resend or cancel invitation; resend rotates single-use token',
  ],
  ['delete', '/companies/{id}/memberships/{membershipId}', 'Remove a nonowner membership'],
  ['delete', '/companies/{id}/logo', 'Remove company logo'],
  ['delete', '/companies/{id}/cover', 'Remove company cover'],
  [
    'patch',
    '/companies/{id}/gallery',
    'Save gallery order, captions, alt text and visibility; omitted images are removed',
  ],
  ['get', '/companies/{id}/media/{assetId}', 'Authenticated gallery image'],
  [
    'get',
    '/companies/{id}/verification/details',
    'Verification status, review history and authorized document metadata',
  ],
  [
    'get',
    '/companies/{id}/verification/documents/{documentId}',
    'Owner or Hiring Manager private document download',
  ],
  [
    'delete',
    '/companies/{id}/verification/documents/{documentId}',
    'Remove private supporting document',
  ],
  ['get', '/admin/companies/{id}/documents', 'Administrator verification document inventory'],
  [
    'get',
    '/admin/companies/{id}/documents/{documentId}',
    'Audited administrator document download',
  ],
])
  operations.push({ method, path, summary });
for (const part of ['gallery', 'verification/documents'])
  operations.push({
    method: 'post',
    path: `/companies/{id}/${part}`,
    summary: 'Upload a bounded signature-validated company file',
    multipart: true,
    status: 201,
  });
operations.push({
  method: 'get',
  path: '/public/companies/{slug}/assets/{kind}',
  summary: 'Verified public company branding or explicitly public gallery image',
  public: true,
});
// 3. Company-scoped Jobs management reuses the canonical draft and status write services.
operations.push(
  {
    method: 'get',
    path: '/recruiters/jobs',
    summary: 'Company-authorized search, filters, statistics, stable sort and pagination',
  },
  {
    method: 'get',
    path: '/recruiters/jobs/context/{id}',
    summary: 'Publishing permissions, active-job allowance and AI usage for a company',
  },
  {
    method: 'get',
    path: '/recruiters/jobs/form/{id}',
    summary: 'Server-owned draft and publication input contracts',
  },
  {
    method: 'put',
    path: '/recruiters/jobs/drafts/{id}',
    summary: 'Idempotently create or update an incomplete draft (or permitted paused job)',
    body: draftJobSchema,
  },
  {
    method: 'get',
    path: '/recruiters/jobs/{id}',
    summary: 'Private job details, current matching status, statistics and recorded status history',
  },
  {
    method: 'post',
    path: '/recruiters/jobs/{id}/duplicate',
    summary: 'Copy requirements into a new unpublished draft requiring deadline review',
    status: 201,
  },
  {
    method: 'post',
    path: '/recruiters/jobs/{id}/recalculate-matches',
    summary: 'Queue an authorized deterministic candidate match recalculation',
    status: 202,
  },
);
for (const operation of operations) {
  paths[operation.path] ??= {};
  const parameters = [...operation.path.matchAll(/\{(\w+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
  if (
    operation.method === 'get' &&
    ([
      '/recruiters/interviews',
      '/recruiters/interviews/calendar',
      '/recruiters/interviews/context',
    ].includes(operation.path) ||
      [
        '/integrations/google/status',
        '/integrations/google/connect',
        '/integrations/google/calendars',
      ].includes(operation.path))
  )
    parameters.push({ name: 'companyId', in: 'query', required: true, schema: { type: 'string' } });
  if (
    operation.method === 'get' &&
    ['/jobs', '/recruiters/jobs', '/recruiters/applications'].includes(operation.path)
  ) {
    const schema = z.toJSONSchema(
      operation.path === '/jobs'
        ? searchSchema
        : operation.path === '/recruiters/applications'
          ? applicantQuerySchema
          : managementQuery,
      {
        io: 'input',
        unrepresentable: 'any',
      },
    );
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      parameters.push({ name, in: 'query', required: false, schema: property as { type: string } });
    }
  }
  if (operation.path === '/recruiters/applications/compare')
    for (const name of ['companyId', 'ids'])
      parameters.push({ name, in: 'query', required: true, schema: { type: 'string' } });
  if (['/recruiters/me/dashboard', '/recruiters/me/search'].includes(operation.path)) {
    parameters.push({ name: 'companyId', in: 'query', required: true, schema: { type: 'string' } });
    if (operation.path.endsWith('/search'))
      parameters.push({ name: 'q', in: 'query', required: true, schema: { type: 'string' } });
    else
      parameters.push({ name: 'status', in: 'query', required: false, schema: { type: 'string' } });
  }
  paths[operation.path][operation.method] = {
    summary: operation.summary,
    tags: [operation.path.split('/')[1]],
    security: operation.public ? [] : [{ bearerAuth: [] }],
    parameters,
    ...(operation.multipart
      ? {
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: { file: { type: 'string', format: 'binary' } },
                },
              },
            },
          },
        }
      : {}),
    ...(operation.body
      ? {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: z.toJSONSchema(operation.body, { io: 'input', unrepresentable: 'any' }),
              },
            },
          },
        }
      : {}),
    responses: {
      [operation.status ?? 200]: { description: 'Successful operation' },
      401: { description: 'Authentication required' },
      403: { description: 'Permission denied' },
      422: { description: 'Validation rejected' },
    },
  };
}
export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Independent Recruitment API',
    version: '0.1.0',
    description:
      'Working local recruitment backend. See IMPLEMENTATION_STATUS.md for explicit scope and outstanding requirements.',
  },
  servers: [{ url: `${env.BACKEND_URL}${env.API_PREFIX}` }],
  paths,
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
  },
};
