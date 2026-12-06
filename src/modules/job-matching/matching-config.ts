import { env } from '../../config/env.js';
import { hash } from '../../utils/crypto.js';
import { calculationVersion } from './matching.engine.js';
// 1. Compensation and logistics are shown separately, never scored as competence.
export const matchingWeights = {
  requiredSkills: env.MATCH_REQUIRED_WEIGHT,
  preferredSkills: env.MATCH_PREFERRED_WEIGHT,
  experience: env.MATCH_EXPERIENCE_WEIGHT,
  workPreferences: 0,
  salary: 0,
};
export const configuredMatchingVersion = `${calculationVersion}:${hash(JSON.stringify(matchingWeights)).slice(0, 12)}`;
