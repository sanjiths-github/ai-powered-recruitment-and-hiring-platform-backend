// 1. Shared taxonomy endpoints support normalized names, aliases and autocomplete.
import { Router } from 'express';
import { z } from 'zod';
import { database } from '../../config/database.js';
import { paginationSchema, pagination } from '../../utils/http.js';

export const skillRoutes = Router();
skillRoutes.get('/', async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const ids =
    typeof req.query.ids === 'string'
      ? z.array(z.string().uuid()).max(100).parse(req.query.ids.split(','))
      : undefined;
  const where = {
    ...(ids ? { id: { in: ids } } : {}),
    active: true,
    approved: true,
    OR: [
      { name: { contains: q, mode: 'insensitive' as const } },
      { aliases: { some: { normalizedName: { contains: q.toLowerCase() } } } },
    ],
  };
  const [data, total] = await Promise.all([
    database.skill.findMany({
      where,
      orderBy: { name: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    database.skill.count({ where }),
  ]);
  res.json({ success: true, data, pagination: pagination(page, limit, total) });
});

export const categoryRoutes = Router();
categoryRoutes.get('/', async (_req, res) => {
  res.json({
    success: true,
    data: await database.category.findMany({ where: { active: true }, orderBy: { name: 'asc' } }),
  });
});
