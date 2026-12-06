// 1. Interview prompts come from a reviewed question bank, grounded in submitted professional evidence.
// Ollama selects relevant prompts; it cannot invent candidate accomplishments or answer scores.
import { z } from 'zod';
import { assert } from '../../utils/errors.js';
import type { AiProvider } from './providers/ai-provider.interface.js';

export type InterviewQuestion = {
  id: string;
  category: string;
  topic: string;
  question: string;
  purpose: string;
  evidence: string;
  followUps: string[];
  listenFor: string[];
  minutes: number;
};
type Source = {
  confirmed?: { skills?: string[]; experienceYears?: number | null };
  jobRequirements?: {
    basis?: string;
    title?: string;
    requiredSkills?: string[];
    preferredSkills?: string[];
    minimumExperience?: number | null;
  };
  submittedResumeEvidence?: string[];
  professionalProjects?: { name: string; description: string }[];
  numericalAnalysis?: {
    matchedRequiredSkills?: string[];
    missingRequiredSkills?: string[];
    matchedPreferredSkills?: string[];
    missingPreferredSkills?: string[];
  };
};

// 2. Role-specific probes test reasoning and trade-offs. Additional skills use an honest generic probe.
const probes: Record<string, { technical: string; practical: string; indicators: string[] }> = {
  'node.js': {
    technical:
      'How does the Node.js event loop affect a service that mixes I/O work and CPU-intensive work? Explain how you would diagnose a slow endpoint.',
    practical:
      'Design a bounded-concurrency Node.js job processor. Discuss cancellation, retries, idempotency and how you would test failure paths.',
    indicators: [
      'Distinguishes asynchronous I/O from CPU blocking',
      'Explains measurement before optimization',
      'Recognizes bounded concurrency and failure handling',
    ],
  },
  'express.js': {
    technical:
      'How would you structure validation, authorization and centralized error handling in an Express.js API?',
    practical:
      'Outline an Express.js endpoint that accepts a request once despite retries. Explain validation, authorization, idempotency and integration tests.',
    indicators: [
      'Separates authentication from authorization',
      'Validates input before persistence',
      'Handles asynchronous errors consistently',
    ],
  },
  postgresql: {
    technical:
      'How would you investigate a slow PostgreSQL query? Explain query plans, index trade-offs and transaction isolation using a concrete example.',
    practical:
      'Design a PostgreSQL transaction for reserving the last available seat under concurrent requests. Explain the invariant, locking or isolation choice and a concurrency test.',
    indicators: [
      'Uses EXPLAIN with awareness of production impact',
      'Explains selectivity and index cost',
      'Identifies a race condition and a transaction-level invariant',
    ],
  },
  react: {
    technical:
      'How do you decide where state belongs in React? Explain effects, derived state and stale asynchronous responses with an example.',
    practical:
      'Design an accessible React search view with debouncing, loading, empty and error states. Explain keyboard use and how stale responses are prevented.',
    indicators: [
      'Separates server state from local interaction state',
      'Avoids redundant effects',
      'Explains accessible semantics and race handling',
    ],
  },
  'next.js': {
    technical:
      'How do you choose server and client boundaries in Next.js? Explain caching, authentication checks and what information must remain on the server.',
    practical:
      'Outline a Next.js page with authenticated data, a small interactive control and explicit loading/error handling. Explain cache scope and data-leak prevention.',
    indicators: [
      'Keeps credentials and authorization on the server',
      'Understands rendering boundaries',
      'Explains cache invalidation and user-specific data',
    ],
  },
  typescript: {
    technical:
      'Explain how TypeScript narrowing and discriminated unions help model states. Where is runtime validation still necessary?',
    practical:
      'Model a request lifecycle using TypeScript so loading, success and error states cannot be mixed. Describe runtime validation for an untrusted API response.',
    indicators: [
      'Distinguishes compile-time types from runtime guarantees',
      'Uses explicit states',
      'Avoids unchecked casts for external data',
    ],
  },
  docker: {
    technical:
      'How would you make a Docker image reproducible and suitable for a service that handles private data? Discuss secrets, image size and runtime permissions.',
    practical:
      'Outline a Docker build and runtime configuration for an application with a database dependency. Discuss health checks, migrations and configuration.',
    indicators: [
      'Avoids baking secrets into layers',
      'Uses least-privilege runtime permissions',
      'Separates build-time and runtime configuration',
    ],
  },
  'rest apis': {
    technical:
      'How do you choose HTTP methods, status codes and pagination for a REST API? Discuss idempotency, authorization and versioning.',
    practical:
      'Design an API for creating and retrieving a resource with retries and pagination. Include validation, access boundaries and failure responses.',
    indicators: [
      'Explains HTTP semantics',
      'Preserves authorization on every resource request',
      'Considers retries and stable pagination',
    ],
  },
  git: {
    technical:
      'How would you review and integrate a change that conflicts with concurrent work? Explain your approach to history, review and recovery.',
    practical:
      'Describe a safe workflow for diagnosing and reverting a faulty change while preserving another developer’s work.',
    indicators: [
      'Uses reviewable commits',
      'Understands revert versus history rewriting',
      'Communicates the impact of changes',
    ],
  },
  wordpress: {
    technical:
      'How would you extend WordPress while preserving upgradeability and security? Discuss hooks, capabilities, nonces and database access.',
    practical:
      'Design a small WordPress feature with a form and persisted data. Explain validation, escaping, permissions and testing.',
    indicators: [
      'Distinguishes nonces from authorization',
      'Uses appropriate hooks and APIs',
      'Avoids editing core and unsafe SQL',
    ],
  },
};

export function interviewQuestionBank(source: string) {
  let data: Source;
  try {
    data = JSON.parse(source) as Source;
  } catch {
    throw new Error('Interview preparation requires structured professional evidence.');
  }
  const required = data.jobRequirements?.requiredSkills ?? [
    ...(data.numericalAnalysis?.matchedRequiredSkills ?? []),
    ...(data.numericalAnalysis?.missingRequiredSkills ?? []),
  ];
  const preferred = data.jobRequirements?.preferredSkills ?? [];
  const roleSkills = [...required, ...preferred];
  const skills = [
    ...new Set(roleSkills.length ? roleSkills : (data.confirmed?.skills ?? [])),
  ].slice(0, 8);
  assert(
    skills.length > 0,
    422,
    'AI_EVIDENCE_UNAVAILABLE',
    'Interview preparation needs documented job skills or confirmed professional skills.',
  );
  const questions: InterviewQuestion[] = [];
  const add = (
    category: string,
    topic: string,
    question: string,
    purpose: string,
    evidence: string,
    followUps: string[],
    listenFor: string[],
  ) =>
    questions.push({
      id: `${category.toLowerCase()}-${questions.length}`,
      category,
      topic,
      question,
      purpose,
      evidence,
      followUps,
      listenFor,
      minutes: 0,
    });
  for (const skill of skills) {
    const confirmed = data.confirmed?.skills?.includes(skill);
    const requirement = required.includes(skill)
      ? 'Required job skill'
      : preferred.includes(skill)
        ? 'Preferred job skill'
        : 'Candidate-confirmed skill';
    const evidence = `${requirement}: ${skill}. ${confirmed ? 'Listed in the submitted professional profile; proficiency needs interview evidence.' : 'Not confirmed in the submitted profile; ask without assuming inability.'}`;
    const probe = probes[skill.toLowerCase()] ?? {
      technical: `How would you use ${skill} to solve a requirement in this role? Explain one design choice, an alternative and how you would validate it.`,
      practical: `Outline a small, job-relevant assessment using ${skill}. State assumptions, test cases and a failure scenario before proposing a solution.`,
      indicators: [
        'Explains assumptions and trade-offs',
        'Uses a concrete professional example',
        'Describes validation and limitations',
      ],
    };
    add(
      'TECHNICAL',
      skill,
      probe.technical,
      'Assess job-related technical reasoning through an explanation rather than trivia.',
      evidence,
      [
        'What alternative would you consider and why?',
        (data.confirmed?.experienceYears ?? 0) >= 5
          ? 'How would you review this design across a team and plan a safe migration as requirements change?'
          : 'Walk through a small example and a test that would expose an incorrect assumption.',
      ],
      probe.indicators,
    );
    add(
      'PRACTICAL',
      skill,
      probe.practical,
      'Observe problem framing, testing and communication with a small synthetic exercise.',
      evidence,
      ['What would you test first?', 'How would the approach behave under failure or concurrency?'],
      probe.indicators,
    );
  }
  const project = data.professionalProjects?.find((p) => p.name && p.description);
  const resume = data.submittedResumeEvidence?.find(Boolean);
  add(
    'EXPERIENCE',
    'Professional experience',
    project
      ? `Your submitted profile lists “${project.name}”. What was your individual contribution, a difficult decision and how did you validate the result?`
      : 'If applicable, walk through a professional project related to these job requirements. What did you personally contribute, what alternatives did you consider and what did you learn?',
    'Clarify individual contribution and relevant depth without treating reported total years as role-specific expertise.',
    project
      ? `Submitted project: ${project.name}: ${project.description}`
      : `Reported total experience: ${data.confirmed?.experienceYears ?? 'unknown'} years. Role-specific duration is unconfirmed.`,
    [
      'Which parts were your responsibility versus the team’s?',
      'How would you approach the same problem now?',
    ],
    [
      'Separates individual and team contributions',
      'Explains a specific decision and its evidence',
      'Acknowledges uncertainty and lessons learned',
    ],
  );
  if (resume)
    add(
      'EXPERIENCE',
      'Submitted resume',
      'Choose a relevant example from the submitted resume evidence and explain the problem, your contribution, validation and lessons learned.',
      'Verify the scope of a submitted professional claim through concrete examples.',
      `Submitted resume excerpt: ${resume}`,
      [
        'What part of the implementation did you own?',
        'What would a reviewer need to reproduce your conclusion?',
      ],
      ['Connects the discussion to the submitted evidence', 'Explains validation and limitations'],
    );
  add(
    'BEHAVIORAL',
    'Collaboration',
    'Describe a work-related disagreement about a technical or product decision. What did you do, what evidence did the team use and what did you learn?',
    'Explore job-related collaboration through a specific situation; do not infer personality.',
    'General professional collaboration competency; no past event is assumed.',
    ['How did you understand the other person’s constraints?', 'What would you do differently?'],
    [
      'Gives context, actions and outcome',
      'Explains professional communication',
      'Reflects on a specific improvement',
    ],
  );
  add(
    'BEHAVIORAL',
    'Quality and ownership',
    'Tell me about a time you discovered a mistake or risk in your work. How did you communicate it and reduce its impact?',
    'Explore concrete quality and incident-handling practices.',
    'General professional quality competency; no incident is asserted as a candidate fact.',
    ['How did you decide who needed to know?', 'What process or test changed afterward?'],
    [
      'Describes observable actions',
      'Communicates impact and uncertainty',
      'Explains prevention or follow-up',
    ],
  );
  const gaps = data.numericalAnalysis?.missingRequiredSkills?.slice(0, 3) ?? [];
  for (const skill of gaps)
    add(
      'CLARIFICATION',
      skill,
      `The submitted evidence does not confirm ${skill}. Have you used it in a relevant setting? If not, explain how you would approach learning and validating it for this role.`,
      'Clarify missing evidence without equating an omission with inability.',
      `Required job skill not evidenced: ${skill}.`,
      [
        'Is there a relevant example not included in your submitted materials?',
        'Which parts would require support or onboarding?',
      ],
      [
        'Distinguishes direct experience from transferable knowledge',
        'States limitations honestly',
        'Proposes a practical validation plan',
      ],
    );
  if (!gaps.length)
    add(
      'CLARIFICATION',
      'Role expectations',
      'Which documented responsibilities would need further clarification or onboarding, and what support would help you begin effectively?',
      'Identify open questions and align role expectations.',
      'No required-skill gap was recorded. This does not establish proficiency or completeness.',
      [
        'Which assumptions should the hiring team clarify?',
        'How would you validate readiness for the first task?',
      ],
      ['Identifies concrete uncertainties', 'Connects onboarding needs to documented work'],
    );
  return { data, questions };
}

// 3. Constrained selection cannot change source facts, introduce skills or generate a hiring verdict.
export async function prepareInterview(
  source: string,
  round: string,
  duration: number,
  provider: AiProvider,
) {
  const { data, questions } = interviewQuestionBank(source);
  const categories = ['TECHNICAL', 'PRACTICAL', 'EXPERIENCE', 'BEHAVIORAL', 'CLARIFICATION'];
  const schema = z
    .object(
      Object.fromEntries(
        categories.map((category) => {
          const ids = questions.filter((q) => q.category === category).map((q) => q.id);
          const count =
            category === 'TECHNICAL' && round !== 'HR'
              ? Math.min(ids.length, duration === 60 ? 3 : duration === 45 ? 2 : 1)
              : 1;
          return [category, z.array(z.enum(ids as [string, ...string[]])).length(count)];
        }),
      ),
    )
    .strict();
  const chosen = schema.parse(
    await provider.generate(
      `Prepare a ${duration}-minute ${round.toLowerCase()} interview by selecting question IDs from the reviewed bank. Include exactly the number requested for each category. Prioritize required job skills, submitted resume evidence and genuine uncertainty. For HR prioritize collaboration within the supplied bank. Never infer personality or hiring outcomes. Return only the requested category arrays of IDs.`,
      JSON.stringify({
        role: data.jobRequirements?.title ?? 'Documented vacancy',
        reportedTotalExperience: data.confirmed?.experienceYears ?? null,
        requiredSkills: data.jobRequirements?.requiredSkills ?? [],
        questions: questions.map(({ id, category, topic, evidence, question }) => ({
          id,
          category,
          topic,
          evidence,
          question,
        })),
      }),
      schema,
    ),
  );
  const selectedIds = Object.values(chosen).flat() as string[];
  assert(
    new Set(selectedIds).size === selectedIds.length,
    422,
    'AI_INVALID_OUTPUT',
    'The interview selection contains duplicate questions. Retry to select distinct topics.',
  );
  const discussionMinutes = duration - 10;
  const selected = selectedIds.map((id, index) => ({
    ...questions.find((q) => q.id === id)!,
    minutes:
      Math.floor(discussionMinutes / selectedIds.length) +
      (index < discussionMinutes % selectedIds.length ? 1 : 0),
  }));
  return {
    interviewPlan: {
      version: 'interview-bank-v1',
      round,
      durationMinutes: duration,
      requirementsBasis: data.jobRequirements?.basis ?? 'SUBMISSION',
      role: data.jobRequirements?.title ?? 'Documented vacancy',
      reportedTotalExperienceYears: data.confirmed?.experienceYears ?? null,
      openingMinutes: 5,
      candidateQuestionsMinutes: 5,
      questions: selected,
      interviewerGuidance: [
        'Use the same core job-related questions and evaluation criteria for comparable applicants.',
        'Adapt accessibility and exercise format when requested; use synthetic data and a sandbox.',
        'Record observed evidence, follow-up needs and uncertainty. Do not infer personality or protected attributes.',
        'Reported total experience does not establish role-specific duration. Missing evidence is not proof of inability.',
        'These prompts and listening cues require interviewer review; no model-generated hiring verdict or answer score is provided.',
      ],
    },
    facts: selected.map((q) => ({ text: q.purpose, evidence: q.evidence })),
    clarificationQuestions: selected.map((q) => q.question),
    reviewRequired: true,
    warning:
      'AI-selected, evidence-linked interview draft. Review the role, questions, time allocation and listening cues before use. Hiring decisions remain with authorized people.',
  };
}
