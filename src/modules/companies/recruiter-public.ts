import { env } from '../../config/env.js';
export const publicProfileFields = [
  'name',
  'headline',
  'designation',
  'biography',
  'experienceYears',
  'recruitmentYears',
  'specialization',
  'location',
  'linkedin',
  'avatar',
  'cover',
] as const;
// 1. Only whitelisted, explicitly opted-in professional fields leave the public API.
export function projectPublicRecruiter(
  user: {
    id: string;
    name: string;
    recruiter: {
      designation: string;
      biography: string;
      experienceYears: number;
      specialization: string[];
      details: unknown;
    } | null;
    suspendedAt?: Date | null;
    deletedAt?: Date | null;
  },
  companyId: string,
  professional: unknown = {},
) {
  const profile = user.recruiter;
  if (!profile || user.suspendedAt || user.deletedAt) return null;
  const details = profile.details as Record<string, unknown>;
  const visible = Array.isArray(details.publicFields) ? details.publicFields : [];
  if (!visible.includes('name')) return null;
  const fields: Record<string, unknown> = {
    name: user.name,
    designation: (professional as { designation?: string }).designation ?? profile.designation,
    biography: profile.biography,
    experienceYears: profile.experienceYears,
    specialization: profile.specialization,
    ...Object.fromEntries(
      ['headline', 'recruitmentYears', 'location', 'linkedin'].map((key) => [
        key,
        details[key] ?? '',
      ]),
    ),
  };
  return {
    id: user.id,
    companyId,
    ...Object.fromEntries(
      publicProfileFields
        .filter((f) => visible.includes(f))
        .map((f) => [
          f,
          ['avatar', 'cover'].includes(f)
            ? details[f]
              ? `${env.API_PREFIX}/public/recruiters/${user.id}/image/${f}?companyId=${companyId}`
              : null
            : fields[f],
        ]),
    ),
  };
}
