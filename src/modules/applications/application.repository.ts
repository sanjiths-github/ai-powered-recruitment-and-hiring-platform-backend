// 1. Candidate views never include private recruitment notes or account credentials.
import type { Prisma } from '@prisma/client';

export const applicationInclude = {
  job: { select: { id: true, title: true, companyId: true, recruiterId: true } },
  history: { orderBy: { createdAt: 'asc' } },
  conversation: { select: { id: true } },
  interviews: true,
} satisfies Prisma.ApplicationInclude;
