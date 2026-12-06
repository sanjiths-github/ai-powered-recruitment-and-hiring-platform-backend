// 1. AI outputs require exact evidence for extracted professional claims.
import { z } from 'zod';
import { interviewAiRequest } from '../interviews/interview-ai.service.js';

export const supportedSkillSchema = z
  .object({ name: z.string().min(1).max(100), evidence: z.string().min(1).max(2000) })
  .strict();
export const extractionSchema = z
  .object({ skills: z.array(supportedSkillSchema).max(100) })
  .strict();
export const resumeAnalysisSchema = z
  .object({
    skills: z.array(supportedSkillSchema).max(100),
    headline: z.string().max(200).nullable(),
    experience: z
      .array(
        z
          .object({
            company: z.string().max(200),
            title: z.string().max(200),
            startDate: z.string().max(40).nullable(),
            endDate: z.string().max(40).nullable(),
            evidence: z.string().min(1).max(4000),
          })
          .strict(),
      )
      .max(50),
    education: z
      .array(
        z
          .object({
            qualification: z.string().max(300),
            institution: z.string().max(300),
            evidence: z.string().min(1).max(4000),
          })
          .strict(),
      )
      .max(30),
  })
  .strict();
export const jobGenerationSchema = z
  .object({
    jobTitle: z.string().min(3).max(200),
    description: z.string().min(20).max(15000),
    requiredSkills: z.array(supportedSkillSchema).max(50),
    preferredSkills: z.array(supportedSkillSchema).max(50),
    suggestedSkills: z.array(z.string().max(100)).max(20),
    missingFields: z.array(z.string().max(100)).max(30),
  })
  .strict();
export const coverSelectionSchema = z
  .object({
    selectedSkills: z.array(z.string().max(100)).max(30),
    sourceQuotes: z.array(z.string().min(1).max(500)).max(5),
  })
  .strict();

export const searchFiltersSchema = z
  .object({
    skills: z.array(z.string().max(100)).max(30),
    skillMatch: z.enum(['any', 'all']),
    candidateExperienceYears: z.number().min(0).max(80).nullable(),
    workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE']).nullable(),
    minimumSalary: z.number().nonnegative().nullable(),
    currency: z.string().length(3).nullable(),
    salaryPeriod: z
      .enum(['HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'ANNUALLY', 'PROJECT_BASED'])
      .nullable(),
  })
  .strict();
export const draftTextSchema = z
  .object({ text: z.string().min(1).max(10000), suggestions: z.array(z.string().max(500)).max(20) })
  .strict();
export const screeningSuggestionSchema = z
  .object({ questions: z.array(z.string().min(5).max(500)).max(10) })
  .strict();

export const aiRequestSchema = z.discriminatedUnion('kind', [
  interviewAiRequest,
  z.object({ kind: z.literal('CONVERSATION_SUMMARY'), conversationId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('CONVERSATION_REPLY'), conversationId: z.string().uuid() }).strict(),
  z
    .object({ kind: z.literal('CONVERSATION_FOLLOW_UP'), conversationId: z.string().uuid() })
    .strict(),
  z
    .object({
      kind: z.literal('MESSAGE_REWRITE'),
      conversationId: z.string().uuid(),
      text: z.string().trim().min(5).max(3000),
    })
    .strict(),
  z
    .object({ kind: z.literal('RECRUITER_ACTIVITY_SUMMARY'), companyId: z.string().uuid() })
    .strict(),
  z.object({ kind: z.literal('MATCH_EXPLANATION'), matchId: z.string().uuid() }).strict(),
  z
    .object({
      kind: z.literal('INVITATION_DRAFT'),
      matchId: z.string().uuid(),
      tone: z.enum(['PROFESSIONAL', 'FRIENDLY', 'CONCISE']).default('PROFESSIONAL'),
    })
    .strict(),
  z.object({ kind: z.literal('APPLICATION_RESUME'), applicationId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('APPLICATION_SUMMARY'), applicationId: z.string().uuid() }).strict(),
  z
    .object({ kind: z.literal('APPLICATION_EXPLANATION'), applicationId: z.string().uuid() })
    .strict(),
  z
    .object({
      kind: z.literal('APPLICATION_QUESTIONS'),
      applicationId: z.string().uuid(),
      round: z.enum(['SCREENING', 'TECHNICAL', 'HR', 'FINAL']).default('TECHNICAL'),
      duration: z.union([z.literal(30), z.literal(45), z.literal(60)]).default(45),
    })
    .strict(),
  z
    .object({
      kind: z.literal('JOB_IMPROVEMENT'),
      companyId: z.string().uuid(),
      text: z.string().min(20).max(30000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('JOB_SKILL_SUGGESTIONS'),
      companyId: z.string().uuid(),
      text: z.string().min(20).max(30000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('JOB_SCREENING'),
      companyId: z.string().uuid(),
      text: z.string().min(20).max(30000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('SKILL_EXTRACTION'),
      text: z.string().min(10).max(20000),
      companyId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('JOB_DESCRIPTION'),
      text: z.string().min(20).max(10000),
      companyId: z.string().uuid().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('RESUME_ANALYSIS'), resumeId: z.string().uuid() }).strict(),
  z
    .object({
      kind: z.literal('COVER_LETTER'),
      jobId: z.string().uuid(),
      resumeId: z.string().uuid(),
      tone: z
        .enum(['PROFESSIONAL', 'FORMAL', 'CONCISE', 'FRIENDLY', 'CONFIDENT'])
        .default('PROFESSIONAL'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('SEARCH_FILTERS'),
      text: z.string().min(10).max(3000),
      companyId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('COMPANY_DESCRIPTION'),
      text: z.string().min(20).max(20000),
      companyId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('MESSAGE_DRAFT'),
      text: z.string().min(5).max(5000),
      companyId: z.string().uuid().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('SCREENING_QUESTIONS'), jobId: z.string().uuid() }).strict(),
]);
