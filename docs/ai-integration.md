# Local AI integration

The existing Ollama installation and `llama3.2:3b` model are reused at `http://localhost:11434/api/generate`. No model installation or paid API is needed.

## How the pieces fit

An HTTP request first validates the user's role and resource ownership. The service copies only authorized source material into an `AiTask` record and reserves a usage allowance. The separate worker claims that record, asks the model for JSON shaped by the supplied schema, validates the response, checks extracted facts against the source, and persists a reviewable result. A successful result never performs a recruitment action automatically.

This matters because structured JSON can still contain false statements. JSON-schema validation checks the shape; deterministic source checks verify whether extracted facts occur in the submitted text. Neither step proves the underlying resume is truthful. The candidate or recruiter remains responsible for reviewing drafts.

## Supported task contracts

All tasks use `POST /api/v1/ai/tasks` and return HTTP 202 with `taskId` and `PENDING`. Poll `GET /ai/tasks/:id`. Only the requesting user can read private output.

| kind                | Request fields                                 | Result and safeguards                                                                                                                                     |
| ------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SKILL_EXTRACTION    | text; optional companyId for recruiter billing | Canonical skills with exact evidence; unsupported taxonomy names, missing quotes and absent skill mentions are rejected                                   |
| JOB_DESCRIPTION     | text; optional companyId                       | Editable title/description, evidence-backed required/preferred tags, separately labelled suggestions and missing fields; no publication                   |
| RESUME_ANALYSIS     | owned resumeId                                 | Copied headline, skills, experience and education with evidence; no silent profile update                                                                 |
| COVER_LETTER        | jobId, owned resumeId, optional tone           | AI selects confirmed skills and exact confirmed-summary quotes; server constructs controlled prose and saves an editable draft; no application submission |
| SEARCH_FILTERS      | text; optional companyId                       | Structured normalized filters with supported skill/numeric/currency checks; `/ai/tasks/:id/search-results` executes ordinary published-job search         |
| COMPANY_DESCRIPTION | text; optional companyId                       | Editable description and suggestions; recruiter role required; no company update                                                                          |
| MESSAGE_DRAFT       | selected text; optional companyId              | Editable professional wording; no conversation history is fetched or automatically sent                                                                   |
| SCREENING_QUESTIONS | authorized jobId                               | Technical question suggestions; a conservative protected-topic filter rejects obvious discriminatory outputs; recruiter must review                       |

For recruiters in multiple writable companies, supply `companyId` on text tasks. Screening tasks infer it from their authorized job. Shared company counters consume the company plan. Candidates consume their own plan allowance. A recruiter with no company can use the limited recruiter free allowance for initial drafting. Per-user pending/running task count is limited to three.

## Queue behavior

The database-backed worker serializes claims with a PostgreSQL transaction advisory lock. At most one unexpired AI lease is active across worker processes for this database. A claim increments attempts and assigns a random fencing token. The lease exceeds the model timeout by two minutes. A crashed worker's expired lease can be reclaimed; an old worker cannot overwrite a newer completion.

Unavailable/timeout failures retry with bounded backoff, default maximum two retries. Invalid schema or unsupported evidence fails without blindly retrying. Safe error codes are persisted; prompts and private resumes are not logged. Usage is reserved on admission and not refunded on failure. `createdAt`/`updatedAt`, attempt count, input model identifier and prompt version support local inspection; there is no separate high-resolution inference duration log yet.

## Source validation details

- Skills resolve through canonical names and reviewed aliases.
- Evidence must be an exact substring of the source, and a canonical name or alias must occur inside that evidence.
- Word boundaries prevent Java matching JavaScript. React Native by itself cannot substantiate React.
- Resume headline, company, designation, dates, institution and qualification must be supported by their quote.
- Experience duration merges overlapping closed ISO-date intervals. Missing/ambiguous dates return unknown rather than inventing years.
- Cover letters accept only skills already confirmed in the profile and quotes from the confirmed summary. Selecting an owned resume does not automatically make all unconfirmed resume text eligible for claims.
- Search cannot execute model-authored SQL. Filters always pass through the normal search schema and repository logic.

System instructions treat source text as data and forbid following embedded instructions. This, strict schemas, evidence checks and lack of action capabilities reduce prompt-injection impact. These controls cannot certify that every generated sentence is factual or nondiscriminatory. Free prose is explicitly flagged for review. No AI output grants permissions, sends a message, changes application status, publishes a vacancy or shares a resume.

## Manual operation and optional features

AI failure does not block manual profile editing, job posting, filtering, applications, messaging or interviews. Set `AI_ENABLED=false` to reject AI task admission while keeping ordinary endpoints running. Normal search is the fallback if natural-language interpretation fails.

Embeddings, pgvector, caching, AI match explanations and automated matching recalculation are not implemented. No additional model is downloaded. The deterministic matcher works without them.

## Actual local model check

Run `npm.cmd run ai:check`. This checks `/api/tags` for the configured model, then runs:

```text
Hiring a React developer with Node.js experience.
```

The command requires exactly React and Node.js after evidence validation. It passed on the installed local model during this implementation. An earlier overly conservative empty extraction was fixed by improving format instructions for the small model.

`npm.cmd run ai:smoke` additionally checks job descriptions, fictional resume analysis and cover letters against the actual model. All three passed schema and evidence validation. This check initially rejected incomplete employment evidence and a cover-letter quote drawn from job context; stronger extraction instructions and excluding job-description prose from candidate-evidence context fixed those cases without weakening validation. These smoke checks do not assert completeness or editorial quality of every generated field. Regular integration/end-to-end tests mock only the model boundary. Company drafting, natural-language search, screening suggestions and message drafting have not been validated against the live model.
