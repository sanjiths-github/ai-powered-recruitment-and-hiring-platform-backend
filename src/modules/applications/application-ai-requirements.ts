import type { Prisma } from '@prisma/client';
import { database, type Transaction } from '../../config/database.js';
import { assert } from '../../utils/errors.js';
import { jobInclude, publicJob } from '../jobs/job.repository.js';

// Keep the interview role/requirements consistent with the basis of the recorded matching evidence.
export async function applicationAiRequirements(
  application: {
    jobId: string;
    jobSnapshot: Prisma.JsonValue;
    analysis: Prisma.JsonValue | null;
    analysisJobUpdatedAt: Date | null;
  },
  client: Transaction = database,
  requireFresh = true,
) {
  if ((application.analysis as { basis?: string } | null)?.basis !== 'CURRENT_VACANCY')
    return {
      ...(application.jobSnapshot as Prisma.JsonObject),
      aiRequirementsBasis: 'SUBMISSION',
    };
  const job = await client.job.findUniqueOrThrow({
    where: { id: application.jobId },
    include: jobInclude,
  });
  if (requireFresh)
    assert(
      application.analysisJobUpdatedAt?.getTime() === job.updatedAt.getTime(),
      409,
      'MATCH_OUTDATED',
      'Current-vacancy matching evidence is outdated. Recalculate the application match before requesting AI assistance.',
    );
  return { ...publicJob(job), aiRequirementsBasis: 'CURRENT_VACANCY' };
}
