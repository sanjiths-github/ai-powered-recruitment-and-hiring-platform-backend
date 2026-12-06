// Company oversight never implies participation in a private candidate conversation.
import type { Prisma } from '@prisma/client';
import type { Actor } from '../../types/express.js';
export function privateConversationWhere(current: Actor): Prisma.ConversationWhereInput {
  return {
    participants: { some: { userId: current.id, revokedAt: null } },
    ...(current.role === 'CANDIDATE'
      ? { candidateId: current.id }
      : {
          application: {
            job: {
              company: {
                memberships: { some: { userId: current.id, active: true, removedAt: null } },
              },
            },
          },
        }),
  };
}
