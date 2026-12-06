// 1. Normalization preserves punctuation distinctions such as C, C++ and C#.
import { database, type Transaction } from '../../config/database.js';
import { assert } from '../../utils/errors.js';

export function normalizeSkill(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

export async function resolveSkills(values: string[], client: Transaction = database) {
  const normalized = [...new Set(values.map(normalizeSkill))];
  const found = await client.skill.findMany({
    where: {
      active: true,
      approved: true,
      OR: [
        { normalizedName: { in: normalized } },
        { slug: { in: normalized } },
        { id: { in: normalized.filter((value) => /^[0-9a-f-]{36}$/.test(value)) } },
        { aliases: { some: { normalizedName: { in: normalized } } } },
      ],
    },
    include: { aliases: true },
  });
  const resolved = normalized.map((value) =>
    found.find(
      (skill) =>
        skill.normalizedName === value ||
        skill.slug === value ||
        skill.id === value ||
        skill.aliases.some((alias) => alias.normalizedName === value),
    ),
  );
  assert(resolved.every(Boolean), 422, 'UNKNOWN_SKILL', 'Select existing approved skills.');
  return [...new Map(resolved.map((skill) => [skill!.id, skill!])).values()];
}
