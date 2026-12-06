// 1. Sender identity is derived from authentication, never accepted in message payloads.
import { z } from 'zod';

export const sendMessageSchema = z
  .object({
    clientId: z.string().uuid(),
    text: z.string().trim().max(5000).default(''),
    replyToId: z.string().uuid().optional(),
    attachmentIds: z
      .array(z.string().uuid())
      .max(5)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
  })
  .strict()
  .refine((v) => Boolean(v.text || v.attachmentIds?.length), 'Write a message or attach a file.');
export const messageCursorSchema = z
  .object({
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict();
