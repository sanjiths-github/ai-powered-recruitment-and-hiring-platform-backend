// 1. Model selection is server-owned, auditable and shared by API, worker and health checks.
import { env } from '../../config/env.js';
export const AI_PROMPT_VERSION = 'recruitment-v3-private';
export type TaskFamily = 'extraction' | 'drafting' | 'analysis' | 'interview';
export function taskPolicy(kind: string) {
  const family: TaskFamily =
    kind === 'APPLICATION_QUESTIONS' || kind === 'INTERVIEW_ASSIST' || ['JOB_SCREENING', 'SCREENING_QUESTIONS'].includes(kind)
      ? 'interview'
      : ['SKILL_EXTRACTION', 'RESUME_ANALYSIS', 'SEARCH_FILTERS'].includes(kind)
        ? 'extraction'
        : kind.startsWith('APPLICATION_') ||
            kind === 'MATCH_EXPLANATION' ||
            kind === 'CONVERSATION_SUMMARY' ||
            kind === 'RECRUITER_ACTIVITY_SUMMARY'
          ? 'analysis'
          : 'drafting';
  return {
    family,
    model: env.OLLAMA_TASK_MODELS[family] ?? env.OLLAMA_MODEL,
    contextSize: env.OLLAMA_CONTEXT_SIZE,
    maxOutputTokens: family === 'interview' ? 1600 : family === 'analysis' ? 1800 : 2500,
    keepAlive: env.OLLAMA_KEEP_ALIVE,
    promptVersion: AI_PROMPT_VERSION,
  };
}
