# Recruitment AI review and implementation

## Outcome and scope

The existing 17 named AI task types were reviewed and exercised against the local Ollama service. This update strengthens the current recruitment workflows rather than introducing an unrestricted assistant or an automated hiring decision system. The largest feature improvement is structured, personalized interview preparation in the Applicants module.

Numerical matching remains the shared deterministic professional matching engine. AI text does not change scores, shortlist candidates, reject applicants, schedule interviews or send invitations/messages. Those actions still require an authorized person's explicit confirmation.

## Features reviewed, improved and tested

| Task                    | Location                                                            | Purpose and improvement                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| COMPANY_DESCRIPTION     | Company overview/editor and onboarding branding                     | Drafts from supplied company facts. Reuses identical source/model/version results, rejects unsupported numerical claims and displays actionable failures.                                                       |
| JOB_DESCRIPTION         | Jobs → New/Edit → AI assistance                                     | Produces editable vacancy content. Required/preferred skill output is constrained by exact approved-taxonomy mentions and source quotes before independent validation.                                          |
| JOB_IMPROVEMENT         | Jobs editor AI review                                               | Improves clarity while preserving requirements. Added numeric grounding, shared caching and model policy.                                                                                                       |
| JOB_SKILL_SUGGESTIONS   | Jobs editor AI review                                               | Offers optional, clearly unconfirmed related-skill ideas, including resolved taxonomy IDs where available. No automatic requirement changes.                                                                    |
| SKILL_EXTRACTION        | Job creation skill extraction                                       | Uses source-anchored schema alternatives for canonical skill names and evidence. Separates distinct skills and approved aliases. Unknown technologies cannot become confirmed tags through a fabricated quote.  |
| JOB_SCREENING           | Jobs editor screening suggestions                                   | Suggests job-related screening prompts; recruiter reviews before adding. Shared cache and error handling apply. Technical “race condition” questions no longer trigger the protected-characteristic word check. |
| SCREENING_QUESTIONS     | Existing authorized vacancy API                                     | Retains its role-scoped source and screening contract; tested separately from the editor task.                                                                                                                  |
| APPLICATION_RESUME      | Applicant details → AI assistance                                   | Selects permitted evidence excerpts from the submitted resume, with source links, minimization and no invented achievements.                                                                                    |
| APPLICATION_SUMMARY     | Applicant details → AI assistance                                   | Summarizes confirmed professional and documented job facts, identifies uncertainty and preserves human review.                                                                                                  |
| APPLICATION_EXPLANATION | Applicant details → AI assistance                                   | Explains stored matching evidence and contributions without changing numeric matching or predicting hiring success.                                                                                             |
| APPLICATION_QUESTIONS   | Applicant details → AI assistance; linked from interview scheduling | Now creates a structured interview plan with technical, practical, experience, behavioral and evidence-clarification sections, timing, follow-ups and listening cues.                                           |
| MATCH_EXPLANATION       | AI Matches → candidate details                                      | Explains stored, current discovery evidence; privacy and matching revision checks remain mandatory.                                                                                                             |
| INVITATION_DRAFT        | AI Matches → Invite to Apply                                        | Uses permitted discovery facts and the actual vacancy/company. The result remains editable and requires separate send confirmation.                                                                             |
| MESSAGE_DRAFT           | Application-linked conversation assistance                          | Rewrites the supplied professional message with editable output, numeric grounding, caching and no automatic sending.                                                                                           |
| SEARCH_FILTERS          | Existing natural-language job search API                            | Interprets supported filters, normalizes taxonomy skills and validates explicitly supplied numbers/currency. Search results still query current PostgreSQL records.                                             |
| RESUME_ANALYSIS         | Candidate resume API                                                | Extracts copied professional fields with independent source-evidence checks. Does not silently update a candidate's confirmed profile.                                                                          |
| COVER_LETTER            | Candidate application API                                           | Selects confirmed skills and exact profile quotes for a controlled editable letter addressed to the real vacancy. Completion persists a letter once; identical task reuse does not create another letter.       |

The latter candidate-facing tasks are implemented APIs; the complete job seeker interface remains a separate development phase. Existing screening and search APIs were tested even where a separate dashboard page is not implemented.

## Interview preparation

`APPLICATION_QUESTIONS` accepts an application ID, a round (SCREENING, TECHNICAL, HR or FINAL) and a duration (30, 45 or 60 minutes). It reuses the existing authenticated task queue and task retrieval APIs.

The server reads the immutable submission-time professional profile, the exact selected resume, the vacancy requirements associated with the recorded matching basis and recorded matching evidence. Original submission requirements remain the default; explicit CURRENT_VACANCY analysis uses the current vacancy and must be recalculated again if that vacancy changes. It removes unnecessary identity/contact information, bounds resume excerpts, includes up to three professional projects and keeps structured JSON valid. Reported total experience is explicitly distinguished from unconfirmed role-specific duration. Current profile edits do not rewrite historical application facts.

A reviewed question bank supplies technical and practical probes for Node.js, Express.js, PostgreSQL, React, Next.js, TypeScript, Docker, REST APIs, Git and WordPress. Other documented skills receive a generic professional reasoning/assessment prompt rather than an invented specialist answer. Only documented vacancy skills are considered when a vacancy supplies them; unrelated additional candidate skills are excluded from that role's technical bank.

Examples include diagnosing Node.js event-loop blocking, designing transaction-safe PostgreSQL seat reservations, handling stale React search responses, choosing Next.js server/client boundaries and validating TypeScript data at runtime. The experience section probes actual submitted projects or resume excerpts. Behavioral questions ask for observable workplace actions and learning, without personality predictions. Clarification questions treat a missing skill as absent evidence and invite the candidate to explain relevant experience or onboarding needs.

Ollama chooses IDs from that evidence-linked bank using a schema with explicit category choices and bounded counts. The server rejects duplicate or invented IDs. It then supplies the immutable question wording, evidence, purpose, follow-ups and listening cues. This gives the model a useful role in topic selection while preventing invented candidate accomplishments, technologies, answer grades or hiring recommendations.

The plan allocates five minutes to opening/context and five minutes to candidate questions. Remaining time is distributed across the selected prompts and sums to the chosen duration. Recruiters can expand evidence/cues, edit the full preparation text, copy it or explicitly save it through the existing private recruiter-notes API. Preparation is linked from the application actions menu and scheduling dialog. Scheduling remains a separate confirmed action.

The local state and shared design system retain keyboard-accessible controls, semantic disclosure elements, labelled selects/textarea, visible loading/errors and responsive wrapping. The saved AI plan remains available through task history; edited preparation notes are persisted only when the recruiter chooses Save private preparation note.

## Model policy and hardware decision

The actual local inventory contained only `llama3.2:3b` (Q4_K_M, approximately 2.02 GB on disk). The machine reports 16 GiB RAM and 24 logical CPU threads on an Intel i7-13700HX, with limited free RAM during development/build activity. This is a selection from the installed inventory, not a claim that 3B outperforms uninstalled larger models. No model was downloaded, and no unmeasured model was automatically enabled.

The default remains `llama3.2:3b` for all four task families. Ollama describes this model family as suitable for instruction following, summarization and rewriting; the constrained evidence-selection tasks are a practical fit for the installed model. See the [official model page](https://ollama.com/library/llama3.2) and [Ollama generation API](https://docs.ollama.com/api/generate).

`task-policy.ts` centralizes extraction, drafting, analysis and interview profiles. Administrators can configure different _installed_ model tags per family without changing frontend code:

```dotenv
OLLAMA_MODEL=llama3.2:3b
OLLAMA_TASK_MODELS={"extraction":"llama3.2:3b","drafting":"llama3.2:3b","analysis":"llama3.2:3b","interview":"llama3.2:3b"}
OLLAMA_CONTEXT_SIZE=8192
OLLAMA_KEEP_ALIVE=3m
AI_CACHE_TTL_HOURS=168
```

Use actual installed tags when changing these settings. Invalid family keys/configuration are rejected at startup. The chosen model and prompt version are pinned in the task input and returned in safe execution metadata. `GET /ai/capabilities` reports current inventory, per-task routing, installation state and resource budgets to authenticated clients. The application assistance UI shows the selected model and actual processing time.

The provider interface remains injectable for deterministic tests or future provider adapters. This update supports multiple local model assignments; it does not claim to configure or test an external cloud provider.

## Accuracy, security and efficiency

- A schema-constrained result is independently validated before persistence. New source-anchored skill alternatives prevent mismatched names/quotes; direct validators still reject unsupported claims if a provider bypasses schema enforcement.
- Generated numerical statements in company, message and job drafts must appear in the supplied source. This is an additional factual check, not a semantic proof of every sentence.
- Professional source JSON is constructed structurally rather than cut mid-string. It includes bounded excerpts, source limits and an explicit uncertainty policy.
- Access is checked when queuing, immediately before inference, at fenced completion and when retrieving a task. Application evidence hashes are rechecked during processing. Interview roles and requirements follow the same original/current vacancy basis as the recorded analysis. A source change produces `APPLICATION_SOURCE_CHANGED` instead of presenting the old result as current.
- All company-billed AI task kinds now recheck current company membership, including company/job/message drafting. Suspended or removed members cannot retrieve private task results using an old task ID.
- Every task kind uses a user/company/source/settings/model/prompt-sensitive cache key. Identical pending/running/completed work within the configurable TTL is reused before another quota reservation. Failed tasks are not reused as successes. Different interview rounds/durations produce separate cache entries.
- The existing PostgreSQL advisory lock and durable leases continue to permit only one worker inference at a time. Per-user pending limits, source limits, timeout and output/context budgets remain enforced.
- Temperature is zero. Output budgets are 1,600 tokens for interview selection, 1,800 for analysis and 2,500 for drafting/extraction. A conservative character-based context guard rejects oversized sources rather than relying on silent model truncation. It is an approximate budget, not an exact tokenizer count.
- A three-minute `keep_alive` retains the model for nearby requests and allows unloading when idle. Provider logs record model, load/inference duration and token counts without logging prompts, resumes or generated answers.
- Retries use bounded backoff only for transient `AI_UNAVAILABLE`. Missing models, invalid output, unsupported claims and changed source require correction/review instead of repeated identical inference.
- Success and terminal failure publish persisted `ai:task-updated` notifications. Existing Socket.IO invalidation and pending-task polling update the appropriate UI. Persisted error codes are translated into clear guidance across Company, Jobs, Applicants, Matches and invitation drafting.

## APIs and database

All endpoints use `/api/v1` and bearer authentication. No model can be selected directly through an untrusted request field.

```http
POST /ai/tasks
Authorization: Bearer <accessToken>
Content-Type: application/json

{"kind":"APPLICATION_QUESTIONS","applicationId":"<authorized-application-uuid>","round":"TECHNICAL","duration":45}
```

The API returns 202 with `{taskId,status}` for queued or reused work. `GET /ai/tasks/{id}` returns the caller's authorized status/output. Completed interview results add `interviewPlan` with questions, evidence, timing and interviewer guidance, plus `execution` with model, prompt version, elapsed milliseconds and family. Existing `facts`, `clarificationQuestions`, warning and review-required fields remain available.

`GET /recruiters/applications/{id}` includes persisted assistance tasks and marks outdated source/prompt results. `POST /applications/{id}/notes` explicitly saves an edited private preparation plan. `GET /ai/capabilities` supplies the safe model inventory and task policy.

Migration `202611270002_ai_task_cache_index` adds a composite `(userId, kind, createdAt)` index to bound task-cache and history reads by owner and task kind. No existing columns or records are replaced. Existing `AiTask.input/output` JSON stores source hash, cache key, request settings, selected model, prompt version, interview plan and execution metadata. Existing usage counters, notification/outbox, application snapshots and recruiter notes remain authoritative. No existing PostgreSQL records were reset or removed by this update.

## Verification and reproducibility

Run the read-only live audit from `backend`:

```powershell
npm run ai:review
```

It executes all 17 named task types individually with fictional professional/job evidence using the local Ollama service, validates structured results, and writes `docs/ai-live-results.json`. It does not create applications or reserve credits. The full recorded outputs and per-task wall-clock times are retained for review. The first audit rejected invalid skill evidence in two tasks; after adding source-anchored contracts, the final audit passed all 17. These were genuine validation failures and subsequent successful reruns, not mocked live responses.

Repeatable tests use injected/mocked providers and isolated PostgreSQL schemas. They cover plan composition and exact duration, role relevance, source quotations, missing-evidence wording, invented question IDs, privacy, context overflow, malformed responses, missing models, unsupported numeric claims, queue execution, cache reuse without repeated inference, differing interview settings, task ownership and suspension. The existing recruitment end-to-end test retains real Socket.IO and HTTP application/interview behavior.

The frontend tests render the preparation view and verify editable notes, disclosure labels, evidence/cues, source escaping and uncertainty wording. Browser layout checks use real components/production CSS with explicitly fictional fixtures; they are separate from API/queue tests. A live fixture audit establishes local execution and schema/evidence acceptance for these samples, not universal accuracy on all future resumes or roles.

## Limits and recommendations

- Recruiter review remains necessary. Neither schema validation nor numeric/source anchoring proves the truth of self-reported claims or all generated prose. Job prose, company descriptions and message drafts require factual editing before use.
- The technical bank currently has specialized probes for ten technologies; other skills use generic reasoning prompts. Expand the reviewed bank with domain experts and version its prompt/cache policy rather than enabling unconstrained question invention.
- This implementation does not grade candidate answers, infer personality, predict hiring success or claim to eliminate bias. Comparable candidates should receive consistent core questions, accessible formats and documented human evaluation.
- Resume excerpts/projects are bounded and may omit useful details. Very long input may require a shorter professional excerpt or an administrator-reviewed context setting. Full-document chunking, retrieval and embeddings are not implemented.
- Only the installed 3B model was tested. Additional models should be evaluated against representative, consented professional fixtures, latency, memory and quality before assignment. Current low free memory argues against automatically loading larger models alongside development builds.
- Usage is reserved for new queued attempts under the existing billing policy; cached retrieval is free. Automatic refunds for failed inference are not introduced.
- Keep deployment-specific retention/deletion policies for task inputs/outputs under review. No production fairness certification, domain-expert benchmark or exhaustive multi-role accuracy claim is made.

See `docs/ai-live-results.json` for the actual live run and the frontend companion report for page placement and final command results.

## Recorded final verification

- Backend: 16 unit tests, 69 isolated PostgreSQL integration tests and 1 recruitment end-to-end test passed.
- Frontend: 39 tests passed; production build and TypeScript checks passed.
- Frontend and backend lint passed; backend production build passed.
- Swagger regenerated for 147 implemented API operations.
- Interview preparation rendered at 320, 768 and 1440 CSS pixels with all evidence disclosures expanded; document width stayed within each viewport. This was a layout fixture check, not a claim of a full browser acceptance walkthrough.
- Live audit timestamp (UTC): 2026-11-27T05:02:25.802Z. All 17 tasks passed. Overall median wall-clock time: 1.200s; interview preparation: 1.200s. These small-fictional-fixture timings include validation and do not predict production latency. The first call includes model loading.

| Task                      | Actual result | Wall time |
| ------------------------- | ------------- | --------- |
| `MATCH_EXPLANATION`       | PASSED        | 5.660s    |
| `INVITATION_DRAFT`        | PASSED        | 1.069s    |
| `APPLICATION_RESUME`      | PASSED        | 0.395s    |
| `APPLICATION_SUMMARY`     | PASSED        | 1.038s    |
| `APPLICATION_EXPLANATION` | PASSED        | 1.891s    |
| `APPLICATION_QUESTIONS`   | PASSED        | 1.200s    |
| `JOB_IMPROVEMENT`         | PASSED        | 2.496s    |
| `JOB_SKILL_SUGGESTIONS`   | PASSED        | 2.173s    |
| `JOB_SCREENING`           | PASSED        | 1.259s    |
| `SKILL_EXTRACTION`        | PASSED        | 0.506s    |
| `JOB_DESCRIPTION`         | PASSED        | 1.698s    |
| `RESUME_ANALYSIS`         | PASSED        | 1.995s    |
| `COVER_LETTER`            | PASSED        | 0.509s    |
| `SEARCH_FILTERS`          | PASSED        | 0.971s    |
| `COMPANY_DESCRIPTION`     | PASSED        | 0.978s    |
| `MESSAGE_DRAFT`           | PASSED        | 0.785s    |
| `SCREENING_QUESTIONS`     | PASSED        | 1.274s    |
