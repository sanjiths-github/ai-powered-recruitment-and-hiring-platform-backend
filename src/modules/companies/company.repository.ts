// 1. Approved public projections intentionally omit membership and verification history.
import { publicCompanyProjection, profileDetails } from './company-profile.service.js';
import { database } from '../../config/database.js';

export const publicCompanySelection = {
  id: true,
  name: true,
  slug: true,
  website: true,
  industry: true,
  description: true,
  country: true,
  verification: true,
} as const;

export const companyRepository = {
  async publicBySlug(slug: string) {
    const company = await database.company.findFirst({ where: { slug, verification: 'VERIFIED' } });
    return company && (profileDetails(company).visibility ?? 'PUBLIC') === 'PUBLIC'
      ? publicCompanyProjection(company)
      : null;
  },
};
