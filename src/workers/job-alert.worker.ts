// 1. Hourly alerts reuse ordinary database filters and aggregate new matches into one notification.
import { database, transaction } from '../config/database.js';
import { searchSchema } from '../modules/jobs/job.schema.js';
import { searchJobs } from '../modules/jobs/job.service.js';
import { notify } from '../infrastructure/queue/events.js';
import { logger } from '../utils/logger.js';

export async function sendSavedSearchAlerts(): Promise<void> {
  const searches = await database.savedSearch.findMany({
    where: { alertsEnabled: true, user: { deletedAt: null, suspendedAt: null } },
    take: 500,
    orderBy: { lastAlertAt: 'asc' },
  });
  for (const search of searches) {
    try {
      const cutoff = new Date();
      const query = searchSchema.parse({
        ...(search.filters as object),
        page: 1,
        limit: 100,
        sort: 'newest',
      });
      const result = await searchJobs(query);
      const jobIds = result.rows
        .filter(
          (job) =>
            job.publishedAt && job.publishedAt > search.lastAlertAt && job.publishedAt <= cutoff,
        )
        .map((job) => job.id);
      await transaction(async (client) => {
        const claimed = await client.savedSearch.updateMany({
          where: { id: search.id, lastAlertAt: search.lastAlertAt },
          data: { lastAlertAt: cutoff },
        });
        if (claimed.count && jobIds.length)
          await notify(client, search.userId, 'saved-search:matched', {
            searchId: search.id,
            jobIds,
          });
      });
    } catch {
      logger.warn({ searchId: search.id }, 'Saved search alert failed; cursor retained for retry');
    }
  }
}
