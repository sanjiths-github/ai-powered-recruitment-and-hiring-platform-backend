// ======================================================
// 1. Company projections, completion and permission-aware updates
// ======================================================
import type { Company, Prisma } from '@prisma/client';
import type { z } from 'zod';
import { database, transaction, type Transaction } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import type { Actor } from '../../types/express.js';
import { assert } from '../../utils/errors.js';
import { resolveSkills } from '../skills/skills.service.js';
import type { companyDetailsSchema, companySchema } from './company.schema.js';
import { benefitOptions } from './company-profile.schema.js';
import { jobTransitions } from '../jobs/job-policy.js';

export interface ImageAsset {
  id: string;
  key: string;
  type: string;
  caption: string;
  alt: string;
  public: boolean;
}
export type ProfileDetails = z.infer<typeof companyDetailsSchema> & {
  logo?: ImageAsset;
  cover?: ImageAsset;
  gallery?: ImageAsset[];
};
export function profileDetails(company: Pick<Company, 'details'>): ProfileDetails {
  return company.details as unknown as ProfileDetails;
}
const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;

export function companyCompletion(
  company: Pick<Company, 'name' | 'website' | 'country' | 'description' | 'industry' | 'details'>,
) {
  const d = profileDetails(company);
  const sections = [
    {
      id: 'basic',
      label: 'Basic information',
      complete: Boolean(company.name && company.website && company.country),
    },
    {
      id: 'about',
      label: 'Company description',
      complete: company.description.trim().length >= 20,
    },
    { id: 'branding', label: 'Logo and cover image', complete: Boolean(d.logo && d.cover) },
    {
      id: 'basic',
      label: 'Industry and company size',
      complete: Boolean(company.industry && d.size),
    },
    {
      id: 'culture',
      label: 'Benefits and culture',
      complete: Boolean(
        nonempty(d.culture?.description) &&
        (d.benefits?.noAdditionalBenefits || d.benefits?.ids.length),
      ),
    },
  ];
  return { percentage: sections.filter((section) => section.complete).length * 20, sections };
}

export async function emitCompanyEvent(
  client: Transaction,
  companyId: string,
  type: string,
  extra: Prisma.InputJsonObject = {},
  extraRecipients: string[] = [],
) {
  const members = await client.companyMembership.findMany({
    where: { companyId, active: true, removedAt: null },
    select: { userId: true },
  });
  for (const userId of new Set([...members.map((member) => member.userId), ...extraRecipients])) {
    await client.outboxEvent.create({ data: { userId, type, data: { companyId, ...extra } } });
  }
}

export async function getCompanyProfile(current: Actor, id: string) {
  const membership = await companyAccess(current, id);
  const company = await database.company.findUniqueOrThrow({
    where: { id },
    include: { verifications: { orderBy: { createdAt: 'desc' }, take: 20 } },
  });
  const subscription = await database.subscription.findFirst({
    where: { companyId: id, active: true },
    include: { plan: true },
  });
  return {
    company,
    completion: companyCompletion(company),
    permissions: {
      edit: ['OWNER', 'HIRING_MANAGER'].includes(membership.role),
      manageTeam: ['OWNER', 'HIRING_MANAGER'].includes(membership.role),
      manageJobs: membership.role !== 'VIEWER',
      role: membership.role,
    },
    teamLimit: subscription?.plan.teamLimit ?? null,
  };
}

/** Merge only validated fields, retain media metadata and reverify actual identity changes. */
export async function updateCompanyProfile(
  current: Actor,
  id: string,
  input: Partial<z.infer<typeof companySchema>>,
) {
  return transaction(async (client) => {
    await companyAccess(current, id, true, client, ['OWNER', 'HIRING_MANAGER']);
    const previous = await client.company.findUniqueOrThrow({ where: { id } });
    if (input.details?.productsServices)
      assert(
        input.details.productsServices.every(
          (product) =>
            !product.imageId ||
            profileDetails(previous).gallery?.some((asset) => asset.id === product.imageId),
        ),
        422,
        'INVALID_PRODUCT_IMAGE',
        'Choose an image from this company’s gallery.',
      );
    if (input.details?.technologyIds) await resolveSkills(input.details.technologyIds, client);
    if (input.details?.benefits)
      assert(
        input.details.benefits.ids.every((benefit) =>
          benefitOptions.some((option) => option.id === benefit),
        ),
        422,
        'UNKNOWN_BENEFIT',
        'Choose supported benefits.',
      );
    const identityChanged =
      (['name', 'website', 'country'] as const).some(
        (key) => input[key] !== undefined && input[key] !== previous[key],
      ) ||
      (input.details?.legalName !== undefined &&
        input.details.legalName !== (profileDetails(previous).legalName ?? ''));
    const company = await client.company.update({
      where: { id },
      data: {
        ...input,
        domain: input.website
          ? new URL(input.website).hostname.toLowerCase().replace(/^www\./, '')
          : undefined,
        details: input.details
          ? JSON.parse(JSON.stringify({ ...profileDetails(previous), ...input.details }))
          : undefined,
        ...(identityChanged && previous.verification === 'VERIFIED'
          ? { verification: 'PENDING' as const }
          : {}),
      },
    });
    if (identityChanged && previous.verification === 'VERIFIED')
      await client.companyVerification.create({
        data: {
          companyId: id,
          status: 'PENDING',
          reason: 'Company identity changed; an administrator must review the new information.',
        },
      });
    await client.auditLog.create({
      data: { actorId: current.id, action: 'COMPANY_PROFILE_UPDATED', resourceId: id },
    });
    await emitCompanyEvent(client, id, 'company:profile-updated');
    await emitCompanyEvent(client, id, 'company:completion-updated');
    if (identityChanged) await emitCompanyEvent(client, id, 'company:verification-updated');
    return company;
  });
}

// 2. One explicit public allowlist is shared by public routes and authenticated preview.
export async function publicCompanyProjection(company: Company) {
  const d = profileDetails(company);
  const visible = (key: keyof NonNullable<ProfileDetails['publicSections']>) =>
    d.publicSections?.[key] !== false;
  const skills =
    visible('technologies') && d.technologyIds?.length
      ? await database.skill.findMany({
          where: { id: { in: d.technologyIds }, approved: true, active: true },
          select: { id: true, name: true, category: true },
        })
      : [];
  const jobs =
    visible('jobs') && company.verification === 'VERIFIED'
      ? await database.job.findMany({
          where: { companyId: company.id, status: 'PUBLISHED', deadline: { gt: new Date() } },
          select: { id: true, title: true, workMode: true, publishedAt: true },
          orderBy: { publishedAt: 'desc' },
          take: 20,
        })
      : [];
  return {
    id: company.id,
    name: company.name,
    slug: company.slug,
    website: company.website,
    industry: company.industry,
    country: company.country,
    verification: company.verification,
    createdAt: company.createdAt,
    tagline: d.tagline ?? '',
    size: d.size ?? '',
    foundedYear: d.foundedYear ?? null,
    description: visible('description') ? company.description : '',
    about: visible('description') ? (d.about ?? null) : null,
    branding: visible('branding')
      ? { logo: Boolean(d.logo), cover: Boolean(d.cover) }
      : { logo: false, cover: false },
    culture: visible('culture') ? (d.culture ?? null) : null,
    benefits: visible('benefits') ? (d.benefits ?? null) : null,
    technologies: skills,
    products: visible('products')
      ? (d.productsServices ?? [])
          .filter((product) => product.public)
          .map((product) => ({
            ...product,
            imageId:
              visible('gallery') &&
              d.gallery?.some((asset) => asset.public && asset.id === product.imageId)
                ? product.imageId
                : null,
          }))
      : [],
    locations: visible('locations')
      ? (d.locations ?? []).filter((location) => location.public)
      : [],
    gallery: visible('gallery')
      ? (d.gallery ?? [])
          .filter((asset) => asset.public)
          .map(({ id, caption, alt }) => ({ id, caption, alt }))
      : [],
    socialLinks: visible('socialLinks')
      ? (d.contacts?.socialLinks ?? []).filter((link) => link.public)
      : [],
    publicEmail: d.contacts?.publicEmail ? (d.email ?? null) : null,
    publicPhone: d.contacts?.publicPhone ? (d.phone ?? null) : null,
    jobs,
    visibility:
      company.verification === 'SUSPENDED'
        ? 'SUSPENDED'
        : (d.visibility ?? (company.verification === 'VERIFIED' ? 'PUBLIC' : 'DRAFT')),
  };
}

export async function companyMembers(companyId: string) {
  const rows = await database.companyMembership.findMany({
    where: { companyId },
    include: {
      user: { select: { id: true, name: true, email: true, suspendedAt: true, deletedAt: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map(({ user, ...member }) => ({
    ...member,
    user: { id: user.id, name: user.name, email: user.email },
    status: member.removedAt
      ? 'REMOVED'
      : !member.active
        ? 'SUSPENDED'
        : user.deletedAt || user.suspendedAt
          ? 'ACCOUNT_UNAVAILABLE'
          : 'ACTIVE',
  }));
}

export async function companyDashboard(current: Actor, id: string) {
  const profile = await getCompanyProfile(current, id);
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [jobs, jobsThisMonth, applicants, matches, members, recentJobs, pending] =
    await Promise.all([
      database.job.count({ where: { companyId: id } }),
      database.job.count({ where: { companyId: id, createdAt: { gte: month } } }),
      database.application.groupBy({
        by: ['candidateId'],
        where: { job: { companyId: id } },
        _min: { createdAt: true },
      }),
      database.match.findMany({
        where: {
          score: { gte: 60 },
          job: {
            companyId: id,
            status: 'PUBLISHED',
            deadline: { gt: now },
            company: { verification: 'VERIFIED' },
          },
          candidate: {
            visibility: 'VERIFIED_RECRUITERS',
            openToWork: true,
            user: { deletedAt: null, suspendedAt: null, emailVerifiedAt: { not: null } },
          },
        },
        select: { candidateId: true, createdAt: true },
      }),
      companyMembers(id),
      database.job.findMany({
        where: { companyId: id },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: {
          id: true,
          title: true,
          status: true,
          publishedAt: true,
          _count: { select: { applications: true } },
        },
      }),
      database.companyInvitation.count({
        where: { companyId: id, acceptedAt: null, cancelledAt: null, expiresAt: { gt: now } },
      }),
    ]);
  const active = members.filter((member) => member.status === 'ACTIVE');
  const earliest = new Map<string, Date>();
  for (const match of matches)
    if (
      match.createdAt &&
      (!earliest.has(match.candidateId) || match.createdAt < earliest.get(match.candidateId)!)
    )
      earliest.set(match.candidateId, match.createdAt);
  return {
    ...profile,
    statistics: {
      totalJobs: jobs,
      jobsThisMonth,
      uniqueApplicants: applicants.length,
      newApplicantsThisMonth: applicants.filter(
        (group) => group._min.createdAt && group._min.createdAt >= month,
      ).length,
      uniqueMatches: new Set(matches.map((match) => match.candidateId)).size,
      newMatchesThisMonth: matches.some((match) => match.createdAt === null)
        ? null
        : [...earliest.values()].filter((date) => date >= month).length,
      activeMembers: active.length,
    },
    recentJobs: recentJobs.map((job) => ({
      ...job,
      availableActions: profile.permissions.manageJobs ? (jobTransitions[job.status] ?? []) : [],
    })),
    team: active.slice(0, 4),
    pendingInvitations: pending,
    capacity: { limit: profile.teamLimit, active: active.length, pending },
  };
}
