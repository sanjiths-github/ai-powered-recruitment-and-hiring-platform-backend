// 1. Strip nothing silently: schemas reject unknown body keys to prevent mass assignment.
import type { RequestHandler } from 'express';
import type { z } from 'zod';

export function validate(schema: z.ZodTypeAny): RequestHandler {
  return (req, _res, next) => {
    req.body = schema.parse(req.body);
    next();
  };
}
