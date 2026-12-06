import { database } from '../config/database.js';
import { sendRecruitmentEmail } from '../infrastructure/email/mail.js';
import { discoverableCandidateWhere } from '../modules/job-matching/discovery-policy.js';

// 1. Atomic state claims and a bounded lease recover delivery after worker restarts.
export async function processOneInvitationEmail() {
  await database.invitation.updateMany({
    where: { emailStatus: 'SENDING', lastSentAt: { lt: new Date(Date.now() - 300000) } },
    data: { emailStatus: 'QUEUED' },
  });
  const row = await database.invitation.findFirst({
    where: { emailStatus: 'QUEUED' },
    include: {
      candidate: {
        select: { email: true, candidate: { select: { invitationEmailEnabled: true } } },
      },
      job: {
        select: {
          title: true,
          companyId: true,
          status: true,
          deadline: true,
          company: { select: { name: true, verification: true } },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });
  if (!row) return false;
  const claim = await database.invitation.updateMany({
    where: { id: row.id, emailStatus: 'QUEUED' },
    data: { emailStatus: 'SENDING', lastSentAt: new Date() },
  });
  if (!claim.count) return true;
  const eligible = await database.candidateProfile.findFirst({
    where: {
      userId: row.candidateId,
      ...discoverableCandidateWhere(row.job.companyId),
      invitationEmailEnabled: true,
      invitationsEnabled: true,
    },
    select: { userId: true },
  });
  if (
    !eligible ||
    row.status !== 'PENDING' ||
    row.expiresAt <= new Date() ||
    row.job.status !== 'PUBLISHED' ||
    row.job.deadline <= new Date() ||
    row.job.company.verification !== 'VERIFIED'
  ) {
    await database.invitation.updateMany({
      where: { id: row.id, emailStatus: 'SENDING' },
      data: { emailStatus: 'CANCELLED' },
    });
    return true;
  }
  try {
    await sendRecruitmentEmail(
      row.candidate.email,
      `${row.job.company.name} invites you to review ${row.job.title}.\n\n${row.message}\n\nInvitation: ${row.id}\nExpires: ${row.expiresAt.toISOString()}\nReview vacancy: /api/v1/jobs/${row.jobId}\nRespond using your authenticated candidate account: PATCH /api/v1/invitations/${row.id} with status ACCEPTED or DECLINED.\nAcceptance does not submit an application.`,
    );
    await database.invitation.updateMany({
      where: { id: row.id, emailStatus: 'SENDING' },
      data: { emailStatus: 'SENT' },
    });
  } catch {
    await database.invitation.updateMany({
      where: { id: row.id, emailStatus: 'SENDING' },
      data: { emailStatus: 'FAILED' },
    });
  }
  return true;
}
