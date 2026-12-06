// 1. Word boundaries distinguish Java/JavaScript and React/React Native during extraction.
import { z } from 'zod';
import { AppError, assert } from '../../utils/errors.js';
import { database } from '../../config/database.js';
import { normalizeSkill } from '../skills/skills.service.js';
import type { supportedSkillSchema, resumeAnalysisSchema } from './ai.schema.js';

function includesTerm(source: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9+#])${escaped}(?![a-z0-9+#])`, 'i').test(source);
}

export function validateDraftNumbers(text: string, source: string) {
  const numbers = text.replaceAll(',', '').match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  const sourceNumbers = new Set(source.replaceAll(',', '').match(/\b\d+(?:\.\d+)?\b/g) ?? []);
  assert(
    numbers.every((number) => sourceNumbers.has(number)),
    422,
    'AI_UNSUPPORTED_CLAIM',
    'Generated numbers must be explicitly supported by the supplied source.',
  );
}

/** Schema-bound source anchors prevent the model from pairing an invented skill or quote. */
export async function skillEvidenceContract(source: string) {
  const taxonomy = await database.skill.findMany({
    where: { active: true, approved: true },
    include: { aliases: true },
  });
  const anchors = taxonomy
    .flatMap((skill) => {
      const forms = [skill.name, ...skill.aliases.map((alias) => alias.normalizedName)];
      const quotes = forms.flatMap((form) => {
        const safeSource =
          skill.normalizedName === 'react' ? source.replace(/react\s+native/gi, '') : source;
        if (!includesTerm(safeSource, form)) return [];
        const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = new RegExp(`(?<![a-z0-9+#])${escaped}(?![a-z0-9+#])`, 'i').exec(source);
        return match
          ? [match[0], ...source.split(/[\r\n]/).filter((line) => includesTerm(line, form)), source]
          : [];
      });
      return quotes.length
        ? [
            {
              name: skill.name,
              quotes: [...new Set(quotes)].filter((quote) => quote.length <= 300).slice(0, 4),
            },
          ]
        : [];
    })
    .filter((anchor) => anchor.quotes.length)
    .slice(0, 50);
  const variants = anchors.map((anchor) =>
    z
      .object({
        name: z.literal(anchor.name),
        evidence: z.enum(anchor.quotes as [string, ...string[]]),
      })
      .strict(),
  );
  const list = variants.length
    ? z
        .array(
          z.discriminatedUnion(
            'name',
            variants as [(typeof variants)[number], ...(typeof variants)[number][]],
          ),
        )
        .max(50)
    : z.array(z.never()).length(0);
  return {
    list,
    anchors: anchors.map((anchor) => ({ name: anchor.name, evidence: anchor.quotes[0] })),
  };
}

export async function groundedSkills(
  claims: z.infer<typeof supportedSkillSchema>[],
  source: string,
) {
  const skills = await database.skill.findMany({
    where: { active: true, approved: true },
    include: { aliases: true },
  });
  const accepted = [];
  for (const claim of claims) {
    const name = normalizeSkill(claim.name);
    const skill = skills.find(
      (item) =>
        item.normalizedName === name || item.aliases.some((alias) => alias.normalizedName === name),
    );
    assert(
      skill && source.includes(claim.evidence),
      422,
      'AI_UNSUPPORTED_CLAIM',
      'AI supplied an unsupported skill or evidence quote.',
    );
    const forms = [skill.name, ...skill.aliases.map((alias) => alias.normalizedName)];
    assert(
      forms.some((form) => includesTerm(claim.evidence, form)),
      422,
      'AI_UNSUPPORTED_CLAIM',
      'Extracted skill is not present in its source evidence.',
    );
    // React Native alone must not be reinterpreted as the distinct React skill.
    if (
      skill.normalizedName === 'react' &&
      !includesTerm(claim.evidence.replace(/react\s+native/gi, ''), 'React')
    ) {
      throw new AppError(422, 'AI_UNSUPPORTED_CLAIM', 'React Native is distinct from React.');
    }
    accepted.push({ skillId: skill.id, name: skill.name, evidence: claim.evidence });
  }
  return [...new Map(accepted.map((claim) => [claim.skillId, claim])).values()];
}

export function validateResumeEvidence(
  result: z.infer<typeof resumeAnalysisSchema>,
  source: string,
): void {
  assert(
    result.headline === null || source.includes(result.headline),
    422,
    'AI_UNSUPPORTED_CLAIM',
    'Headline must be copied from the resume.',
  );
  for (const experience of result.experience) {
    assert(
      source.includes(experience.evidence),
      422,
      'AI_UNSUPPORTED_CLAIM',
      'Experience evidence not found.',
    );
    for (const fact of [
      experience.company,
      experience.title,
      experience.startDate,
      experience.endDate,
    ]) {
      assert(
        fact === null || experience.evidence.includes(fact),
        422,
        'AI_UNSUPPORTED_CLAIM',
        'Experience fact is not supported by its evidence.',
      );
    }
  }
  for (const education of result.education) {
    assert(
      source.includes(education.evidence) &&
        education.evidence.includes(education.qualification) &&
        education.evidence.includes(education.institution),
      422,
      'AI_UNSUPPORTED_CLAIM',
      'Education is not supported by the resume.',
    );
  }
}

// 2. Merge overlapping closed employment intervals; unknown dates remain unknown.
export function experienceYears(
  intervals: { startDate: string | null; endDate: string | null }[],
): number | null {
  if (
    !intervals.length ||
    intervals.some(
      (item) =>
        !item.startDate ||
        !item.endDate ||
        !/^\d{4}-\d{2}-\d{2}$/.test(item.startDate) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(item.endDate),
    )
  )
    return null;
  const periods = intervals
    .map((item) => [Date.parse(item.startDate!), Date.parse(item.endDate!)])
    .sort((a, b) => a[0] - b[0]);
  if (
    periods.some(([start, end]) => !Number.isFinite(start) || !Number.isFinite(end) || end < start)
  )
    return null;
  let total = 0;
  let [start, end] = periods[0];
  for (const [nextStart, nextEnd] of periods.slice(1)) {
    if (nextStart <= end) end = Math.max(end, nextEnd);
    else {
      total += end - start;
      start = nextStart;
      end = nextEnd;
    }
  }
  return Math.round(((total + end - start) / (365.25 * 86400000)) * 100) / 100;
}
