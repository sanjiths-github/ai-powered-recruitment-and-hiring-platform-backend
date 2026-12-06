import { hash } from '../../utils/crypto.js';
/** Comparison requires the same professional vacancy requirements, including screening version. */
export function comparisonFingerprint(snapshot: unknown) {
  const job = snapshot as Record<string, unknown>;
  return hash(
    JSON.stringify(
      Object.fromEntries(
        [
          'title',
          'description',
          'skills',
          'minimumExperience',
          'workMode',
          'employmentType',
          'worldwide',
          'eligibleCountries',
          'authorizationRequired',
          'salaryMax',
          'currency',
          'salaryPeriod',
          'screeningQuestions',
          'details',
        ].map((k) => [k, job[k]]),
      ),
    ),
  );
}
/** AI selects evidence; factual assertions remain controlled by the submitted data. */
export function applicationEvidence(source: string, kind: string) {
  type Evidence = { text: string; evidence: string };
  const catalog: Evidence[] = [];
  const add = (text: string, value: unknown) => {
    if (value !== null && value !== undefined)
      catalog.push({ text, evidence: typeof value === 'string' ? value : JSON.stringify(value) });
  };
  try {
    const parsed = JSON.parse(source) as {
      confirmed?: {
        skills?: string[];
        experienceYears?: number;
        workModes?: string[];
        employmentTypes?: string[];
      };
      submittedResumeEvidence?: string[];
      jobRequirements?: { requiredSkills?: string[]; preferredSkills?: string[] };
      numericalAnalysis?: {
        matchedRequiredSkills?: string[];
        missingRequiredSkills?: string[];
        matchedPreferredSkills?: string[];
        missingPreferredSkills?: string[];
        scoreBreakdown?: Record<string, number | null>;
      };
    };
    if (kind === 'APPLICATION_RESUME') {
      for (const snippet of parsed.submittedResumeEvidence ?? []) add(snippet, snippet);
    } else {
      for (const skill of parsed.jobRequirements?.requiredSkills ?? [])
        add(`Documented required job skill: ${skill}`, skill);
      for (const skill of parsed.jobRequirements?.preferredSkills ?? [])
        add(`Documented preferred job skill: ${skill}`, skill);
      for (const skill of parsed.confirmed?.skills ?? [])
        add(`Candidate-confirmed skill: ${skill}`, skill);
      if (parsed.confirmed?.experienceYears != null)
        add(
          `Candidate-confirmed experience: ${parsed.confirmed.experienceYears} years`,
          parsed.confirmed.experienceYears,
        );
      for (const mode of parsed.confirmed?.workModes ?? []) add(`Work preference: ${mode}`, mode);
      for (const type of parsed.confirmed?.employmentTypes ?? [])
        add(`Employment preference: ${type}`, type);
      const match = parsed.numericalAnalysis;
      for (const skill of match?.matchedRequiredSkills ?? [])
        add(`Required skill evidenced: ${skill}`, skill);
      for (const skill of match?.missingRequiredSkills ?? [])
        add(`Required skill not evidenced: ${skill}. Clarify manually.`, skill);
      for (const skill of match?.matchedPreferredSkills ?? [])
        add(`Preferred skill evidenced: ${skill}`, skill);
      for (const skill of match?.missingPreferredSkills ?? [])
        add(`Preferred skill not evidenced: ${skill}. Clarify manually.`, skill);
      if (kind === 'APPLICATION_EXPLANATION' || kind === 'MATCH_EXPLANATION')
        for (const [key, value] of Object.entries(match?.scoreBreakdown ?? {}))
          if (value !== null)
            add(`Recorded ${key} contribution: ${value} normalized points`, value);
    }
  } catch {
    add(source, source);
  }
  // Entries are constructed only from parsed source fields; raw JSON string matching loses escaped quotes.
  return catalog.slice(0, 60);
}
