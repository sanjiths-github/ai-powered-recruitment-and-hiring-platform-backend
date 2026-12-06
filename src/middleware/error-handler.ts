// 1. Translate expected failures without exposing SQL, file paths or stack traces.
import type { ErrorRequestHandler } from 'express';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import multer from 'multer';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'The operation could not be completed.';
  if (error instanceof AppError) {
    ({ status, code, message } = error);
  } else if (error instanceof ZodError) {
    status = 422;
    code = 'VALIDATION_ERROR';
    message = error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
  } else if (error instanceof multer.MulterError) {
    status = 413;
    code = 'UPLOAD_REJECTED';
    message = 'Upload exceeds the permitted file count or size.';
  } else if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      status = 409;
      code = 'CONFLICT';
      message = 'This record already exists.';
    } else if (error.code === 'P2025') {
      status = 404;
      code = 'NOT_FOUND';
      message = 'Record not found.';
    }
  } else if (error instanceof Error && 'type' in error && error.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body exceeds the permitted size.';
  } else if (error instanceof SyntaxError) {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Request body contains invalid JSON.';
  }
  if (status === 500) {
    logger.error(
      { requestId: req.requestId, errorType: error instanceof Error ? error.name : 'unknown' },
      'Request failed',
    );
  }
  res.status(status).json({ success: false, error: { code, message, requestId: req.requestId } });
};
