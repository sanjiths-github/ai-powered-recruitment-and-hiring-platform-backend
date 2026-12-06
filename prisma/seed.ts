// ======================================================
// 1. Idempotent, fictional demonstration data
// ======================================================
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { database } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { hash } from '../src/utils/crypto.js';
import { slugify } from '../src/utils/http.js';
import { normalizeSkill } from '../src/modules/skills/skills.service.js';
import { candidateMatches } from '../src/modules/job-matching/matching.service.js';
import { textPdf } from '../fixtures/pdf.js';
import { skillNames, categoryNames, skillGroups, aliases } from './taxonomy.js';

const settings = z
  .object({
    SEED_ADMIN_EMAIL: z.string().email(),
    SEED_ADMIN_PASSWORD: z.string().min(12).max(72),
    SEED_DEMO_PASSWORD: z.string().min(12).max(72),
  })
  .parse(process.env);

async function main(): Promise<void> {
  const adminPassword = await bcrypt.hash(settings.SEED_ADMIN_PASSWORD, 12);
  const demoPassword = await bcrypt.hash(settings.SEED_DEMO_PASSWORD, 12);
  await database.user.upsert({
    where: { email: settings.SEED_ADMIN_EMAIL },
    update: {},
    create: {
      email: settings.SEED_ADMIN_EMAIL,
      name: 'Demo Administrator',
      passwordHash: adminPassword,
      role: 'ADMIN',
      emailVerifiedAt: new Date(),
    },
  });
  const plans = [];
  for (const [name, jobLimit, aiMonthlyLimit, invitationMonthlyLimit] of [
    ['CANDIDATE_FREE', 0, 10, 0],
    ['CANDIDATE_PRO', 0, 100, 0],
    ['RECRUITER_FREE', 2, 20, 20],
    ['RECRUITER_PRO', 20, 200, 200],
  ] as const) {
    plans.push(
      await database.plan.upsert({
        where: { name },
        update: {},
        create: { name, jobLimit, aiMonthlyLimit, invitationMonthlyLimit },
      }),
    );
  }
  const skills = new Map<string, string>();
  for (const name of skillNames) {
    const specialSlugs: Record<string, string> = { 'C++': 'cpp', 'C#': 'csharp', '.NET': 'dotnet' };
    const skill = await database.skill.upsert({
      where: { normalizedName: normalizeSkill(name) },
      update: {},
      create: {
        name,
        normalizedName: normalizeSkill(name),
        slug: specialSlugs[name] ?? slugify(name),
        aliases: {
          create: (aliases[name] ?? []).map((alias) => ({ normalizedName: normalizeSkill(alias) })),
        },
      },
    });
    skills.set(name, skill.id);
  }
  const categories = [];
  for (const name of categoryNames)
    categories.push(
      await database.category.upsert({
        where: { slug: slugify(name) },
        update: {},
        create: { name, slug: slugify(name) },
      }),
    );
  const companies = [];
  const recruiters = [];
  for (let index = 1; index <= 10; index += 1) {
    recruiters.push(
      await database.user.upsert({
        where: { email: `recruiter${index}@example.test` },
        update: {},
        create: {
          email: `recruiter${index}@example.test`,
          name: `Fictional Recruiter ${index}`,
          passwordHash: demoPassword,
          role: 'RECRUITER',
          emailVerifiedAt: new Date(),
          recruiter: {
            create: {
              designation: 'Hiring Specialist',
              phone: '+1-202-555-0100',
              biography: 'Fictional demonstration recruiter.',
              approved: true,
              experienceYears: 3,
            },
          },
        },
      }),
    );
  }
  for (let index = 1; index <= 5; index += 1) {
    companies.push(
      await database.company.upsert({
        where: { domain: `company${index}.example.test` },
        update: {},
        create: {
          name: ['Cedar Cloud', 'Pebble Commerce', 'Orchid Data', 'Lantern Mobile', 'Maple Design'][
            index - 1
          ],
          slug: `demo-company-${index}`,
          domain: `company${index}.example.test`,
          website: `https://company${index}.example.test`,
          industry: 'Technology',
          description:
            'A fictional company created exclusively for local recruitment demonstrations.',
          country: 'IN',
          verification: 'VERIFIED',
          memberships: {
            create: [
              { userId: recruiters[index - 1].id, role: 'OWNER' },
              { userId: recruiters[index + 4].id, role: 'RECRUITER' },
            ],
          },
          verifications: {
            create: {
              status: 'VERIFIED',
              reason: 'Fictional administrator-created demonstration company.',
            },
          },
          subscriptions: {
            create: { planId: plans.find((plan) => plan.name === 'RECRUITER_PRO')!.id },
          },
        },
      }),
    );
  }
  const candidates = [];
  for (let index = 1; index <= 20; index += 1) {
    const group = skillGroups[(index - 1) % skillGroups.length];
    candidates.push(
      await database.user.upsert({
        where: { email: `candidate${index}@example.test` },
        update: {},
        create: {
          email: `candidate${index}@example.test`,
          name: `Fictional Candidate ${index}`,
          passwordHash: demoPassword,
          role: 'CANDIDATE',
          emailVerifiedAt: new Date(),
          candidate: {
            create: {
              headline: `${group[0]} professional`,
              summary: `I build projects with ${group.slice(0, 3).join(', ')}.`,
              experienceYears: index % 6,
              country: index % 2 ? 'IN' : 'US',
              visibility: index % 4 ? 'VERIFIED_RECRUITERS' : 'PRIVATE',
              openToWork: true,
              workModes: ['REMOTE'],
              employmentTypes: ['FULL_TIME'],
              skills: { create: group.map((name) => ({ skillId: skills.get(name)! })) },
            },
          },
          subscriptions: {
            create: { planId: plans.find((plan) => plan.name === 'CANDIDATE_FREE')!.id },
          },
        },
      }),
    );
  }
  const jobs = [];
  for (let index = 0; index < 30; index += 1) {
    const group = skillGroups[index % 5];
    const status = (['PUBLISHED', 'PUBLISHED', 'PUBLISHED', 'DRAFT', 'CLOSED', 'EXPIRED'] as const)[
      index % 6
    ];
    jobs.push(
      await database.job.upsert({
        where: { slug: `demo-job-${index + 1}` },
        update: {},
        create: {
          slug: `demo-job-${index + 1}`,
          companyId: companies[index % 5].id,
          recruiterId: recruiters[index % 5].id,
          categoryId: categories[[2, 5, 9, 4, 7][index % 5]].id,
          title: `${group[0]} ${index % 2 ? 'Developer' : 'Specialist'}`,
          description: `Join our fictional team working with ${group.slice(0, 3).join(', ')}. This demonstration vacancy accepts internal applications only.`,
          status,
          workMode: (['REMOTE', 'HYBRID', 'ONSITE'] as const)[index % 3],
          minimumExperience: index % 5,
          worldwide: index % 2 === 0,
          eligibleCountries: index % 2 ? ['IN', 'US'] : [],
          salaryMin: 1500 + index * 50,
          salaryMax: 3000 + index * 100,
          currency: ['USD', 'INR', 'EUR'][index % 3],
          salaryPeriod: index % 2 ? 'MONTHLY' : 'ANNUALLY',
          salaryVisible: true,
          deadline: new Date(Date.now() + (status === 'EXPIRED' ? -1 : 60) * 86400000),
          publishedAt: status === 'PUBLISHED' ? new Date() : null,
          skills: {
            create: group.map((name, skillIndex) => ({
              skillId: skills.get(name)!,
              requirement: skillIndex < 3 ? 'REQUIRED' : 'PREFERRED',
            })),
          },
        },
      }),
    );
  }

  // 2. Resume files are immutable versions; applications preserve the selected version.
  const directory = path.resolve(env.STORAGE_PATH, 'resumes');
  await mkdir(directory, { recursive: true });
  for (let index = 0; index < 10; index += 1) {
    const candidate = candidates[index];
    const group = skillGroups[index % 5];
    let resume = await database.resume.findFirst({ where: { userId: candidate.id } });
    if (!resume) {
      const lines = [
        candidate.name,
        `${group[0]} professional`,
        `Skills: ${group.join(', ')}`,
        'Fictional resume for local testing only.',
      ];
      const bytes = textPdf(lines);
      const storageKey = `${randomUUID()}.pdf`;
      await writeFile(path.join(directory, storageKey), bytes, { flag: 'wx' });
      resume = await database.resume.create({
        data: {
          userId: candidate.id,
          name: 'Demo Resume.pdf',
          storageKey,
          sha256: hash(bytes),
          size: bytes.length,
          text: lines.join('\n'),
        },
      });
    }
    const job = jobs.find(
      (item, jobIndex) => jobIndex % 5 === index % 5 && item.status === 'PUBLISHED',
    )!;
    const letter = `Dear hiring team, I am interested in your ${job.title} role. My skills include ${group.slice(0, 3).join(', ')}.`;
    const application = await database.application.upsert({
      where: { candidateId_jobId: { candidateId: candidate.id, jobId: job.id } },
      update: {},
      create: {
        candidateId: candidate.id,
        jobId: job.id,
        resumeId: resume.id,
        coverLetter: letter,
        jobSnapshot: JSON.parse(JSON.stringify(job)),
        consentAt: new Date(),
        history: { create: { status: 'SUBMITTED', actorId: candidate.id } },
        conversation: {
          create: {
            messages: {
              create: {
                senderId: candidate.id,
                clientId: randomUUID(),
                text: 'Thank you for reviewing my demonstration application.',
              },
            },
          },
        },
      },
    });
    if (!(await database.coverLetter.findFirst({ where: { userId: candidate.id, jobId: job.id } })))
      await database.coverLetter.create({
        data: { userId: candidate.id, jobId: job.id, text: letter },
      });
    await database.invitation.upsert({
      where: { candidateId_jobId: { candidateId: candidate.id, jobId: job.id } },
      update: {},
      create: {
        candidateId: candidate.id,
        jobId: job.id,
        recruiterId: job.recruiterId,
        status: 'ACCEPTED',
        expiresAt: new Date(Date.now() + 14 * 86400000),
        message: 'Fictional invitation for demonstration.',
      },
    });
    if (
      !(await database.notification.findFirst({
        where: { userId: candidate.id, type: 'DEMO_WELCOME' },
      }))
    )
      await database.notification.create({
        data: {
          userId: candidate.id,
          type: 'DEMO_WELCOME',
          data: { applicationId: application.id },
        },
      });
    await candidateMatches(candidate.id, 1, 20);
  }
  console.log(
    'Demo seed complete: 5 companies, 10 recruiters, 20 candidates, 30 jobs, 100+ skills. Existing records were preserved.',
  );
  console.log('Account passwords come from local SEED_* settings; no credentials are printed.');
}

try {
  await main();
} finally {
  await database.$disconnect();
}
