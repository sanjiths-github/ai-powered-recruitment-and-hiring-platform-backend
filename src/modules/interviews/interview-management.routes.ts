import { platformAvailability } from './interview-availability.js';
import { Router } from 'express';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import { idParam, paginationSchema } from '../../utils/http.js';
import {
  scheduleSchema,
  rescheduleSchema,
  feedbackSchema,
  calculateScore,
} from './interview.schema.js';
import { interviewAccess } from './interview.policy.js';
import { projectInterview, listInterviews } from './interview-query.service.js';
import * as service from './interview.service.js';
import { privatePath } from '../../infrastructure/storage/private-storage.js';

export const interviewManagementRoutes = Router();
interviewManagementRoutes.use(['/recruiters/interviews', '/candidates/interviews'], authenticate);
const querySchema = paginationSchema.extend({
  companyId: z.string().uuid().optional(),
  q: z.string().max(150).optional(),
  status: z
    .enum(['UPCOMING', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW'])
    .optional(),
  candidateResponse: z
    .enum(['AWAITING', 'ACCEPTED', 'DECLINED', 'RESCHEDULE_REQUESTED'])
    .optional(),
  scope: z
    .enum(['all', 'scheduled-by-me', 'assigned-to-me', 'participating', 'others'])
    .default('all'),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  sort: z.enum(['upcoming', 'latest']).default('upcoming'),
  rescheduled: z.enum(['true']).optional(),
});
interviewManagementRoutes.get(
  '/recruiters/interviews',
  authorize('RECRUITER'),
  async (req, res) => {
    const q = querySchema.parse(req.query);
    assert(q.companyId, 422, 'COMPANY_REQUIRED', 'Select a company workspace.');
    res.json({
      success: true,
      data: await listInterviews(actor(req), { ...q, rescheduled: q.rescheduled === 'true' }),
    });
  },
);
interviewManagementRoutes.post(
  '/recruiters/interviews/:id/retry-email',
  authorize('RECRUITER'),
  async (req, res) => {
    const row = await interviewAccess(actor(req), idParam(req), 'manage');
    const result = await database.interviewReminder.updateMany({
      where: { interviewId: row.id, revision: row.revision, minutes: -1, status: 'FAILED' },
      data: { status: 'PENDING', dueAt: new Date() },
    });
    assert(
      result.count,
      409,
      'NO_FAILED_EMAIL',
      'No failed email is available to retry. An interrupted sending attempt requires delivery review before resending.',
    );
    res.status(202).json({ success: true, data: { queued: true } });
  },
);
interviewManagementRoutes.get(
  '/recruiters/interviews/calendar',
  authorize('RECRUITER'),
  async (req, res) => {
    const q = querySchema.parse(req.query);
    assert(
      q.companyId &&
        q.from &&
        q.to &&
        new Date(q.to).getTime() - new Date(q.from).getTime() <= 50 * 86400000,
      422,
      'INVALID_RANGE',
      'Select a calendar range of up to 50 days.',
    );
    res.json({
      success: true,
      data: await listInterviews(actor(req), {
        ...q,
        page: 1,
        limit: 500,
        rescheduled: q.rescheduled === 'true',
      }),
    });
  },
);
interviewManagementRoutes.get(
  '/recruiters/interviews/context',
  authorize('RECRUITER'),
  async (req, res) => {
    const companyId = z.string().uuid().parse(req.query.companyId),
      member = await companyAccess(actor(req), companyId);
    const manager = ['OWNER', 'HIRING_MANAGER'].includes(member.role);
    const jobs = await database.job.findMany({
      where: { companyId, ...(!manager ? { recruiterId: actor(req).id } : {}) },
      select: { id: true, title: true, recruiterId: true },
    });
    const applicants = await database.application.findMany({
      where: {
        jobId: { in: jobs.map((j) => j.id) },
        status: { in: ['SHORTLISTED', 'INTERVIEW_SCHEDULED'] },
      },
      select: {
        id: true,
        jobId: true,
        status: true,
        interviews: {
          where: {
            status: {
              in: ['PROPOSED', 'CONFIRMED', 'SCHEDULED', 'IN_PROGRESS', 'RESCHEDULE_REQUESTED'],
            },
          },
          select: { id: true },
          take: 1,
        },
        candidate: { select: { id: true, name: true, email: true } },
      },
      take: 500,
    });
    const panel = await database.companyMembership.findMany({
      where: {
        companyId,
        active: true,
        removedAt: null,
        user: { deletedAt: null, suspendedAt: null },
      },
      select: { userId: true, role: true, user: { select: { name: true } }, professional: true },
    });
    res.json({
      success: true,
      data: { jobs, applicants, panel, canSchedule: member.role !== 'VIEWER' },
    });
  },
);
interviewManagementRoutes.post('/recruiters/interviews', authorize('RECRUITER'), async (req, res) =>
  res.status(201).json({
    success: true,
    data: await service.scheduleInterview(actor(req), scheduleSchema.parse(req.body)),
  }),
);
interviewManagementRoutes.get(
  ['/recruiters/interviews/:id', '/candidates/interviews/:id'],
  async (req, res) => {
    if (req.path.startsWith('/candidates'))
      assert(actor(req).role === 'CANDIDATE', 403, 'FORBIDDEN', 'Candidate account required.');
    else assert(actor(req).role === 'RECRUITER', 403, 'FORBIDDEN', 'Recruiter account required.');
    res.json({
      success: true,
      data: await projectInterview(actor(req), await interviewAccess(actor(req), idParam(req))),
    });
  },
);
interviewManagementRoutes.post(
  '/recruiters/interviews/:id/reschedule',
  authorize('RECRUITER'),
  async (req, res) =>
    res.json({
      success: true,
      data: await service.rescheduleInterview(
        actor(req),
        idParam(req),
        rescheduleSchema.parse(req.body),
      ),
    }),
);
for (const action of ['cancel', 'start', 'complete', 'no-show'] as const)
  interviewManagementRoutes.post(
    `/recruiters/interviews/:id/${action}`,
    authorize('RECRUITER'),
    async (req, res) => {
      const input = z
        .object({
          reason: z.string().trim().max(2000).default(''),
          revision: z.number().int().positive(),
        })
        .strict()
        .parse(req.body);
      if (action === 'cancel')
        assert(input.reason.length >= 5, 422, 'REASON_REQUIRED', 'Provide a cancellation reason.');
      res.json({
        success: true,
        data: await service.transitionInterview(
          actor(req),
          idParam(req),
          action,
          input.reason,
          input.revision,
        ),
      });
    },
  );
interviewManagementRoutes.patch(
  '/recruiters/interviews/:id/panel',
  authorize('RECRUITER'),
  async (req, res) => {
    const input = z
      .object({
        panelIds: z.array(z.string().uuid()).max(12),
        revision: z.number().int().positive(),
      })
      .strict()
      .parse(req.body);
    res.json({
      success: true,
      data: await service.assignPanel(actor(req), idParam(req), input.panelIds, input.revision),
    });
  },
);
interviewManagementRoutes.post(
  '/recruiters/interviews/:id/sync',
  authorize('RECRUITER'),
  async (req, res) => {
    await transaction(async (tx) => {
      const row = await interviewAccess(actor(req), idParam(req), 'manage', tx);
      const { assertCalendarEditor } = await import('./interview.policy.js');
      await assertCalendarEditor(actor(req), row, tx);
      assert(
        row.connectionId,
        409,
        'NO_CALENDAR_EVENT',
        'This interview has no connected calendar event.',
      );
      await service.queueCalendar(
        tx,
        row.id,
        actor(req).id,
        row.status === 'CANCELLED' ? 'CANCEL' : 'UPSERT',
      );
    });
    res.status(202).json({ success: true, data: { queued: true } });
  },
);
interviewManagementRoutes.get(
  '/recruiters/interviews/:id/history',
  authorize('RECRUITER'),
  async (req, res) => {
    await interviewAccess(actor(req), idParam(req));
    res.json({
      success: true,
      data: await database.interviewHistory.findMany({
        where: { interviewId: idParam(req) },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    });
  },
);
interviewManagementRoutes.get(
  '/recruiters/interviews/:id/notes',
  authorize('RECRUITER'),
  async (req, res) => {
    await interviewAccess(actor(req), idParam(req));
    res.json({
      success: true,
      data: await database.interviewNote.findMany({
        where: { interviewId: idParam(req), authorId: actor(req).id },
        orderBy: { createdAt: 'desc' },
      }),
    });
  },
);
interviewManagementRoutes.post(
  '/recruiters/interviews/:id/notes',
  authorize('RECRUITER'),
  async (req, res) => {
    await interviewAccess(actor(req), idParam(req), 'feedback');
    const { text } = z
      .object({ text: z.string().trim().min(1).max(10000) })
      .strict()
      .parse(req.body);
    res.status(201).json({
      success: true,
      data: await database.interviewNote.create({
        data: { interviewId: idParam(req), authorId: actor(req).id, text },
      }),
    });
  },
);
interviewManagementRoutes.delete(
  '/recruiters/interviews/:id/notes/:noteId',
  authorize('RECRUITER'),
  async (req, res) => {
    await interviewAccess(actor(req), idParam(req), 'feedback');
    await database.interviewNote.deleteMany({
      where: {
        id: z.string().uuid().parse(req.params.noteId),
        interviewId: idParam(req),
        authorId: actor(req).id,
      },
    });
    res.json({ success: true, data: { deleted: true } });
  },
);
interviewManagementRoutes.get(
  '/recruiters/interviews/:id/feedback',
  authorize('RECRUITER'),
  async (req, res) => {
    await interviewAccess(actor(req), idParam(req));
    res.json({
      success: true,
      data: await database.interviewFeedback.findMany({
        where: { interviewId: idParam(req) },
        orderBy: { submittedAt: 'asc' },
      }),
    });
  },
);
interviewManagementRoutes.post(
  '/recruiters/interviews/:id/feedback',
  authorize('RECRUITER'),
  async (req, res) => {
    const input = feedbackSchema.parse(req.body);
    const result = await transaction(async (tx) => {
      const interview = await interviewAccess(actor(req), idParam(req), 'feedback', tx);
      const scores = calculateScore(
        input.ratings,
        interview.scorecard as typeof import('./interview.schema.js').scoreWeights,
      );
      const row = await tx.interviewFeedback.upsert({
        where: { interviewId_authorId: { interviewId: idParam(req), authorId: actor(req).id } },
        create: { interviewId: idParam(req), authorId: actor(req).id, ...input, ...scores },
        update: { ...input, ...scores },
      });
      await service.interviewHistory(tx, idParam(req), actor(req).id, 'FEEDBACK_SUBMITTED', {
        coverage: scores.coverage,
      });
      await service.notifyInterview(tx, idParam(req), 'interview:feedback-submitted');
      return row;
    });
    res.json({ success: true, data: result });
  },
);
interviewManagementRoutes.get(
  '/candidates/interviews',
  authorize('CANDIDATE'),
  async (req, res) => {
    const q = querySchema.parse(req.query);
    res.json({
      success: true,
      data: await listInterviews(actor(req), { ...q, rescheduled: q.rescheduled === 'true' }),
    });
  },
);
for (const [action, response] of [
  ['accept', 'ACCEPTED'],
  ['decline', 'DECLINED'],
  ['request-reschedule', 'RESCHEDULE_REQUESTED'],
] as const)
  interviewManagementRoutes.post(
    `/candidates/interviews/:id/${action}`,
    authorize('CANDIDATE'),
    async (req, res) => {
      const { reason } = z
        .object({ reason: z.string().trim().max(2000).default('') })
        .strict()
        .parse(req.body);
      res.json({
        success: true,
        data: await service.respondInterview(actor(req), idParam(req), response, reason),
      });
    },
  );
interviewManagementRoutes.get(
  ['/recruiters/interviews/:id/resume', '/candidates/interviews/:id/resume'],
  async (req, res) => {
    const row = await interviewAccess(actor(req), idParam(req));
    assert(row.application.resumeId, 404, 'NOT_FOUND', 'No submitted resume.');
    const resume = await database.resume.findUniqueOrThrow({
      where: { id: row.application.resumeId },
    });
    res
      .type('application/pdf')
      .set('Cache-Control', 'private,no-store')
      .sendFile(privatePath(resume.storageKey));
  },
);
interviewManagementRoutes.get(
  '/candidates/interviews/:id/calendar.ics',
  authorize('CANDIDATE'),
  async (req, res) => {
    const row = await interviewAccess(actor(req), idParam(req));
    const format = (d: Date) =>
      d
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, '');
    const escape = (s: string) =>
      s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');
    res
      .type('text/calendar')
      .attachment('interview.ics')
      .send(
        [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//RemoteSaaS//Interview//EN',
          'BEGIN:VEVENT',
          `UID:${row.id}@remote-saas`,
          `DTSTAMP:${format(new Date())}`,
          `DTSTART:${format(row.scheduledAt)}`,
          `DTEND:${format(new Date(row.scheduledAt.getTime() + row.duration * 60000))}`,
          `SUMMARY:${escape(row.title)}`,
          `DESCRIPTION:${escape(row.instructions ?? '')}`,
          `LOCATION:${escape(row.meetingUrl ?? row.provider)}`,
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n'),
      );
  },
);
interviewManagementRoutes.post(
  '/recruiters/interviews/availability',
  authorize('RECRUITER'),
  async (req, res) => {
    const input = z
      .object({
        companyId: z.string().uuid(),
        candidateId: z.string().uuid(),
        panelIds: z.array(z.string().uuid()).max(12),
        scheduledAt: z.iso.datetime({ offset: true }),
        duration: z.number().int().min(15).max(240),
      })
      .strict()
      .parse(req.body);
    res.json({ success: true, data: await platformAvailability(actor(req), input) });
  },
);

interviewManagementRoutes.put(
  '/recruiters/interviews/:id/scorecard',
  authorize('RECRUITER'),
  async (req, res) => {
    const number = z.number().int().min(0).max(100);
    const input = z
      .object({
        weights: z
          .object({
            technical: number,
            problemSolving: number,
            experience: number,
            communication: number,
            practical: number,
          })
          .strict(),
      })
      .strict()
      .refine(
        (v) => Object.values(v.weights).reduce((a, b) => a + b, 0) === 100,
        'Weights must total 100%.',
      )
      .parse(req.body);
    await transaction(async (tx) => {
      await interviewAccess(actor(req), idParam(req), 'manage', tx);
      assert(
        (await tx.interviewFeedback.count({ where: { interviewId: idParam(req) } })) === 0,
        409,
        'SCORECARD_FROZEN',
        'Scorecard weights are fixed after the first feedback submission.',
      );
      await tx.interview.update({
        where: { id: idParam(req) },
        data: { scorecard: input.weights },
      });
      await service.interviewHistory(
        tx,
        idParam(req),
        actor(req).id,
        'SCORECARD_CONFIGURED',
        input.weights,
      );
    });
    res.json({ success: true, data: { saved: true } });
  },
);
