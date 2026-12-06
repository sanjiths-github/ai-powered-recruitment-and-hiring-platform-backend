import type { JobStatus, Prisma } from '@prisma/client';
export const jobTransitions: Partial<Record<JobStatus, JobStatus[]>> = {
  DRAFT: ['PUBLISHED', 'ARCHIVED'],
  PAUSED: ['PUBLISHED', 'CLOSED', 'ARCHIVED'],
  PUBLISHED: ['PAUSED', 'CLOSED'],
  CLOSED: ['ARCHIVED'],
  EXPIRED: ['ARCHIVED'],
  REJECTED: ['ARCHIVED'],
};
export const discoverableMatchWhere: Prisma.MatchWhereInput = {
  score: { gte: 60 },
  candidate: {
    blockedCompanies: { none: {} },
    visibility: 'VERIFIED_RECRUITERS',
    openToWork: true,
    user: { deletedAt: null, suspendedAt: null, emailVerifiedAt: { not: null } },
  },
};
