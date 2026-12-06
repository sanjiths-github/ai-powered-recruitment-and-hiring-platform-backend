// 1. ATS endpoints expose only the caller's applications or authorized company applications.
import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { emitCompanyEvent } from '../companies/company-profile.service.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { assert } from '../../utils/errors.js';
import { idParam, paginationSchema } from '../../utils/http.js';
import { applicationInclude } from './application.repository.js';
import { applicationSchema, applicationStatusSchema } from './application.schema.js';
import * as service from './application.service.js';
import { authorizedApplicationWhere } from './applicant-policy.js';

export const applicationRoutes = Router();
applicationRoutes.use(authenticate);
applicationRoutes.post(
  '/',
  authorize('CANDIDATE'),
  validate(applicationSchema),
  async (req, res) => {
    res
      .status(201)
      .json({ success: true, data: await service.submitApplication(actor(req), req.body) });
  },
);
applicationRoutes.get('/', async (req, res) => {
  const current = actor(req);
  const { page, limit } = paginationSchema.parse(req.query);
  const where = authorizedApplicationWhere(current);
  res.json({
    success: true,
    data: await database.application.findMany({
      where,
      include: applicationInclude,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: (page - 1) * limit,
    }),
  });
});
applicationRoutes.get('/:id', async (req, res) => {
  res.json({ success: true, data: await service.applicationAccess(actor(req), idParam(req)) });
});
// Recruiter deletion is scoped to the authorized vacancy and commits linked record cleanup together.
applicationRoutes.delete('/:id', authorize('RECRUITER'), async (req, res) => {
  const current = actor(req);
  const id = idParam(req);
  await transaction(async (client) => {
    const application = await service.applicationAccess(current, id, true, client);
    const conversation = await client.conversation.findUnique({ where: { applicationId: id } });
    if (conversation) {
      await client.messageAttachment.deleteMany({ where: { conversationId: conversation.id } });
      await client.conversationHandover.deleteMany({ where: { conversationId: conversation.id } });
      await client.conversationParticipant.deleteMany({
        where: { conversationId: conversation.id },
      });
      await client.messageReceipt.deleteMany({
        where: { message: { conversationId: conversation.id } },
      });
      await client.message.deleteMany({ where: { conversationId: conversation.id } });
      await client.conversation.delete({ where: { id: conversation.id } });
    }
    const interviews=await client.interview.findMany({where:{applicationId:id},select:{id:true,connectionId:true,syncStatus:true}});
    assert(!interviews.some((i)=>i.connectionId&&i.syncStatus!=='CANCELLED'),409,'CALENDAR_CANCELLATION_REQUIRED','Cancel and synchronize the linked calendar interview before deleting this application.');
    const interviewIds=interviews.map((i)=>i.id);
    await client.calendarSynchronizationTask.deleteMany({where:{interviewId:{in:interviewIds}}});
    await client.interviewReminder.deleteMany({where:{interviewId:{in:interviewIds}}});
    await client.interviewPreparation.deleteMany({where:{interviewId:{in:interviewIds}}});
    await client.interviewFeedback.deleteMany({where:{interviewId:{in:interviewIds}}});
    await client.interviewNote.deleteMany({where:{interviewId:{in:interviewIds}}});
    await client.interviewHistory.deleteMany({where:{interviewId:{in:interviewIds}}});
    await client.interviewScheduleRevision.deleteMany({where:{interviewId:{in:interviewIds}}});
    await client.interviewParticipant.deleteMany({where:{interviewId:{in:interviewIds}}});
    await client.interview.deleteMany({ where: { applicationId: id } });
    await client.recruiterNote.deleteMany({ where: { applicationId: id } });
    await client.applicationHistory.deleteMany({ where: { applicationId: id } });
    await client.aiTask.updateMany({
      where: { input: { path: ['applicationId'], equals: id } },
      data: {
        status: 'FAILED',
        input: {},
        output: Prisma.DbNull,
        error: 'APPLICATION_DELETED',
        lockToken: null,
        lockedUntil: null,
      },
    });
    await client.application.delete({ where: { id } });
    await client.auditLog.create({
      data: { actorId: current.id, action: 'APPLICATION_DELETED', resourceId: id },
    });
    await emitCompanyEvent(client, application.job.companyId, 'application:deleted', {
      applicationId: id,
    });
  });
  res.json({ success: true, data: { deleted: true } });
});
applicationRoutes.patch('/:id/status', validate(applicationStatusSchema), async (req, res) => {
  res.json({
    success: true,
    data: await service.updateApplicationStatus(
      actor(req),
      idParam(req),
      req.body.status,
      req.body.internalReason,
    ),
  });
});
applicationRoutes.get('/:id/notes', authorize('RECRUITER'), async (req, res) => {
  const id = idParam(req);
  await service.applicationAccess(actor(req), id);
  res.json({
    success: true,
    data: await database.recruiterNote.findMany({ where: { applicationId: id } }),
  });
});
applicationRoutes.post(
  '/:id/notes',
  authorize('RECRUITER'),
  validate(z.object({ text: z.string().trim().min(1).max(10000) }).strict()),
  async (req, res) => {
    const id = idParam(req);
    const note = await transaction(async (client) => {
      const application = await service.applicationAccess(actor(req), id, true, client);
      const result = await client.recruiterNote.create({
        data: { applicationId: id, authorId: actor(req).id, text: req.body.text },
      });
      await client.auditLog.create({
        data: { actorId: actor(req).id, action: 'APPLICATION_NOTE_CREATED', resourceId: result.id },
      });
      await emitCompanyEvent(client, application.job.companyId, 'application:notes-updated', {
        applicationId: id,
      });
      return result;
    });
    res.status(201).json({ success: true, data: note });
  },
);
