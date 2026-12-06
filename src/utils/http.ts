// 1. Shared transport helpers keep pagination bounded and route parameters validated.
import { z } from 'zod';
import type { Request } from 'express';

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function idParam(req: Request, key = 'id'): string {
  return z.string().uuid().parse(req.params[key]);
}

export function pagination(page: number, limit: number, total: number) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
