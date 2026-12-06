// 1. Providers can return data only; they have no access to business actions or SQL.
import type { z } from 'zod';

export interface AiProvider {
  generate<T>(
    instruction: string,
    source: string,
    schema: z.ZodType<T>,
    options?: { model: string; maxOutputTokens: number; contextSize: number },
  ): Promise<T>;
  health(): Promise<{ available: boolean; modelInstalled: boolean }>;
}
