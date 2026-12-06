// 1. One Prisma connection pool per process.
import { Prisma, PrismaClient } from '@prisma/client';

export const database = new PrismaClient();
export type Transaction = Prisma.TransactionClient;

// 2. Retry serialization conflicts so concurrent submissions cannot bypass limits.
export async function transaction<T>(operation: (client: Transaction) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await database.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10000,
        timeout: 15000,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034' &&
        attempt < 3
      ) {
        continue;
      }
      throw error;
    }
  }
}
