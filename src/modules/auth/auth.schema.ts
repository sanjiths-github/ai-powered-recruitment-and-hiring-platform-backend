// 1. Public registration permits recruitment roles only, never administrator access.
import { z } from 'zod';

export const passwordSchema = z
  .string()
  .min(12)
  .max(72)
  .refine(
    (value) => Buffer.byteLength(value, 'utf8') <= 72,
    'Password must not exceed 72 UTF-8 bytes.',
  );
export const registerSchema = z
  .object({
    email: z
      .string()
      .email()
      .max(254)
      .transform((value) => value.trim().toLowerCase()),
    password: passwordSchema,
    name: z.string().trim().min(2).max(120),
    role: z.enum(['CANDIDATE', 'RECRUITER']),
  })
  .strict();
export const loginSchema = registerSchema.pick({ email: true, password: true });
export const emailSchema = registerSchema.pick({ email: true });
export const tokenSchema = z.object({ token: z.string().min(32).max(200) }).strict();
export const resetSchema = tokenSchema.extend({ password: passwordSchema });
export const changePasswordSchema = z
  .object({ currentPassword: passwordSchema, password: passwordSchema })
  .strict();
