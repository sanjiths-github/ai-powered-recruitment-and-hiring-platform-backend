// 1. Notifications are scoped to the authenticated account, including read operations.
import { Router } from 'express';
import { database } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { idParam, paginationSchema } from '../../utils/http.js';

export const notificationRoutes = Router();
notificationRoutes.use(authenticate);
notificationRoutes.get('/', async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  const userId = actor(req).id;
  const [data, unreadCount] = await Promise.all([
    database.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: (page - 1) * limit,
    }),
    database.notification.count({ where: { userId, readAt: null } }),
  ]);
  res.json({ success: true, data, unreadCount });
});
notificationRoutes.patch('/read-all', async (req, res) => {
  await database.notification.updateMany({
    where: { userId: actor(req).id, readAt: null },
    data: { readAt: new Date() },
  });
  res.json({ success: true, data: {} });
});
notificationRoutes.patch('/:id/read', async (req, res) => {
  await database.notification.updateMany({
    where: { id: idParam(req), userId: actor(req).id, readAt: null },
    data: { readAt: new Date() },
  });
  res.json({ success: true, data: {} });
});
