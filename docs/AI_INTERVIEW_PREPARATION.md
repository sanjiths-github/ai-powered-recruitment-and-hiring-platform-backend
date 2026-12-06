# Interview preparation AI

## Features and purpose

Recruiter Interview Details → AI Prep and the expanded preparation page expose ten task types: documented candidate briefing, editable interview questions, skill evidence gaps, difficulty selection/override, timed agenda, practical assessment prompts, follow-up questions based on an entered answer, feedback summary, evidence comparison for the same vacancy, and editable candidate communication drafts. Questions can be edited, removed, saved and individually regenerated. Recruiter-only expected concepts and evaluation guidance remain private.

Candidate My Interviews exposes two independent tasks: public-job-skill practice and improvement of the candidate's own entered practice answer. These sources never load the recruiter's question plan, expected answers, private notes or panel feedback.

## Grounding and privacy

The existing application professional snapshot, submitted resume text and actual application job requirements form the professional source. Candidate names/contact details and unrelated personal attributes are minimized. Missing documentation is labeled as unconfirmed evidence, not proof of inability. Model-selected evidence IDs are resolved to exact supplied facts. Follow-up/answer feedback must quote the supplied answer. Feedback summaries use recorded observations, and comparisons require authorization to every interview and the same vacancy. Private chat is never part of interview preparation sources.

The authenticated user's active company/interview authorization is rechecked at enqueue, worker execution, completion and task retrieval. Source hashes prevent stale queued work from being saved against changed evidence. Preparation is keyed by interview, user, audience and task kind. Editable agenda minutes must sum to the scheduled duration; deterministic code calculates weighted feedback and assessed coverage. No AI action hires/rejects candidates, executes submitted code, records meetings or automatically sends communication drafts.

## Models and resources

The existing centralized Ollama provider and `interview` task family are reused. The locally installed `llama3.2:3b` was selected for the current development machine; a larger uninstalled model is not assumed available. `OLLAMA_TASK_MODELS` can override the interview family centrally. Existing bounded context, timeout/retry, queue concurrency, source-specific cache and keep-alive policy apply. Calendar/reminder processing runs independently so inference does not block scheduling.

On-demand generation avoids spending model resources on opening a page. Exact evidence selection and a reviewed role/skill question bank reduce unsupported factual prose. The question bank is finite and should be extended/reviewed for specialized roles before use in high-stakes professional assessment. Human review remains necessary.

## Actual live audit

`npx tsx scripts/interview-ai-smoke.ts` exercised all twelve task types through the installed local Ollama provider using a fictional, read-only professional fixture. The recorded JSON is `docs/interview-ai-live-results.json`. All twelve passed their structured output contracts. Recorded durations range from 185 ms to 16,770 ms; these include warm/cache effects and are not independent production latency benchmarks. This audit does not establish universal factual accuracy or bias-free assessment.

The PostgreSQL integration suite separately tests audience restrictions, current authorization, candidate-source separation and feedback arithmetic. Google consent/event delivery and subjective assessment quality are separate verification obligations.
