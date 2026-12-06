// 1. Public job responses omit internal metadata and hidden salary information.
import type { Prisma } from '@prisma/client';
import { database } from '../../config/database.js';
import { projectPublicRecruiter } from '../companies/recruiter-public.js';
import { publicCompanySelection } from '../companies/company.repository.js';

export const jobInclude = {
  company: { select: publicCompanySelection },
  recruiter: {
    select: {
      id: true,
      name: true,
      deletedAt: true,
      suspendedAt: true,
      recruiter: {
        select: {
          designation: true,
          biography: true,
          experienceYears: true,
          specialization: true,
          details: true,
        },
      },
      memberships: {
        select: { companyId: true, active: true, removedAt: true, professional: true },
      },
    },
  },
  category: true,
  skills: { include: { skill: true } },
} satisfies Prisma.JobInclude;

export function publicJob(job: Prisma.JobGetPayload<{ include: typeof jobInclude }>) {
  const {
    recruiterId: _recruiterId,
    createdById: _created,
    publishedById: _publisher,
    lastUpdatedById: _editor,
    recruiter,
    details: _details,
    ...safe
  } = job;
  const member = recruiter.memberships.find(
    (m) => m.companyId === job.companyId && m.active && !m.removedAt,
  );
  return {
    ...safe,
    responsibleRecruiter: member
      ? projectPublicRecruiter(recruiter, job.companyId, member.professional)
      : null,
    salaryMin: job.salaryVisible ? job.salaryMin : null,
    salaryMax: job.salaryVisible ? job.salaryMax : null,
    details: Object.fromEntries(
      Object.entries(job.details as object).filter(([key]) =>
        [
          'department',
          'vacancies',
          'experienceLevel',
          'maximumExperience',
          'responsibilities',
          'requiredQualifications',
          'preferredQualifications',
          'additionalInformation',
          'education',
          'degreeRequired',
          'certifications',
          'portfolioRequired',
          'contractDuration',
          'joiningDate',
          'noticePeriod',
          'weeklyHours',
          'workingDays',
          'flexible',
          'hybridAttendance',
          'timezones',
          'overlapHours',
          'internationalContractors',
          'visaSponsorship',
          'relocation',
          'benefitIds',
          'benefitsDescription',
          'instructions',
          'salaryNegotiable',
        ].includes(key),
      ),
    ),
  };
}

export const jobRepository = {
  byId(id: string) {
    return database.job.findUnique({ where: { id }, include: jobInclude });
  },
};
