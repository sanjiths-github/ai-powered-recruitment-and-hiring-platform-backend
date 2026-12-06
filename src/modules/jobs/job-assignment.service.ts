import { transaction } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import { notify } from '../../infrastructure/queue/events.js';
import { emitCompanyEvent } from '../companies/company-profile.service.js';
import type { Actor } from '../../types/express.js';

// 1. Assignment changes preserve creators and fence all previous private message history.
export async function reassignJob(current: Actor, id: string, recruiterId: string, reason: string) {
  return transaction(async (tx) => {
    const job = await tx.job.findUnique({ where: { id } });
    assert(job, 404, 'NOT_FOUND', 'Job not found.');
    await companyAccess(current, job.companyId, true, tx, ['OWNER', 'HIRING_MANAGER']);
    const member = await tx.companyMembership.findFirst({
      where: {
        companyId: job.companyId,
        userId: recruiterId,
        active: true,
        removedAt: null,
        role: { not: 'VIEWER' },
        user: { role: 'RECRUITER', suspendedAt: null, deletedAt: null },
      },
    });
    assert(member, 422, 'INVALID_ASSIGNEE', 'Select an active recruiter from this company.');
    if (job.recruiterId === recruiterId) return job;
    await tx.jobAssignment.create({
      data: {
        jobId: id,
        previousRecruiterId: job.recruiterId,
        recruiterId,
        actorId: current.id,
        reason,
      },
    });
    const updated = await tx.job.update({
      where: { id },
      data: { recruiterId, lastUpdatedById: current.id },
    });
    await tx.application.updateMany({
      where: { jobId: id },
      data: { assignedRecruiterId: recruiterId },
    });
    const conversations = await tx.conversation.findMany({ where: { application: { jobId: id } } });
    for (const conversation of conversations) {
      const epoch = conversation.epoch + 1;
      await tx.conversation.update({
        where: { id: conversation.id },
        data: { assignedRecruiterId: recruiterId, epoch },
      });
      await tx.conversationParticipant.updateMany({
        where: { conversationId: conversation.id, userId: { not: conversation.candidateId! } },
        data: { revokedAt: new Date() },
      });
      await tx.conversationParticipant.upsert({
        where: { conversationId_userId: { conversationId: conversation.id, userId: recruiterId } },
        create: { conversationId: conversation.id, userId: recruiterId, fromEpoch: epoch },
        update: { revokedAt: null, fromEpoch: epoch },
      });
      await notify(tx, conversation.candidateId!, 'recruiter:reassigned', {
        applicationId: conversation.applicationId,
        conversationId: conversation.id,
        jobId: id,
        recruiterId,
        historyTransferred: false,
      });
    }
    await notify(tx, recruiterId, 'job:assigned', { jobId: id, companyId: job.companyId });
    await tx.auditLog.create({
      data: { actorId: current.id, action: 'JOB_REASSIGNED', resourceId: id },
    });
    await emitCompanyEvent(tx, job.companyId, 'job:updated', { jobId: id });
    return updated;
  });
}

// 2. History transfer is a separate administrator action with a reason and candidate notice.
export async function handoverConversation(current: Actor, id: string, reason: string) {
  return transaction(async (tx) => {
    const c = await tx.conversation.findUnique({
      where: { id },
      include: { application: { include: { job: true } } },
    });
    assert(c?.assignedRecruiterId && c.candidateId, 404, 'NOT_FOUND', 'Conversation not found.');
    await companyAccess(current, c.application.job.companyId, true, tx, [
      'OWNER',
      'HIRING_MANAGER',
    ]);
    const member = await tx.companyMembership.findFirst({
      where: {
        companyId: c.application.job.companyId,
        userId: c.assignedRecruiterId,
        active: true,
        removedAt: null,
        role: { not: 'VIEWER' },
        user: { suspendedAt: null, deletedAt: null },
      },
    });
    assert(
      member,
      409,
      'INVALID_ASSIGNEE',
      'Assign an active recruiter before transferring history.',
    );
    await tx.conversationParticipant.update({
      where: { conversationId_userId: { conversationId: id, userId: c.assignedRecruiterId } },
      data: { fromEpoch: 0, revokedAt: null },
    });
    const handover = await tx.conversationHandover.create({
      data: { conversationId: id, actorId: current.id, recruiterId: c.assignedRecruiterId, reason },
    });
    await notify(tx, c.candidateId, 'conversation:handover', {
      conversationId: id,
      recruiterId: c.assignedRecruiterId,
      reason,
    });
    await notify(tx, c.assignedRecruiterId, 'conversation:handover', { conversationId: id });
    await tx.auditLog.create({
      data: {
        actorId: current.id,
        action: 'CONVERSATION_HISTORY_HANDED_OVER',
        resourceId: handover.id,
      },
    });
    return { id: handover.id, candidateNotifiedAt: handover.candidateNotifiedAt };
  });
}
