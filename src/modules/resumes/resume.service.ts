// 1. PDF validation checks size, MIME, extension and signature before extraction.
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PDFParse } from 'pdf-parse';
import { database, transaction } from '../../config/database.js';
import { privatePath } from '../../infrastructure/storage/private-storage.js';
import { assert, AppError } from '../../utils/errors.js';
import { hash } from '../../utils/crypto.js';
import { env } from '../../config/env.js';
import {
  applicationJobAccess,
  authorizedApplicationWhere,
} from '../applications/applicant-policy.js';
import type { Actor } from '../../types/express.js';

export async function uploadResume(userId: string, file?: Express.Multer.File) {
  assert(file, 422, 'FILE_REQUIRED', 'Attach one PDF in the file field.');
  assert(
    file.size <= env.MAX_RESUME_SIZE_MB * 1024 * 1024 &&
      file.mimetype === 'application/pdf' &&
      path.extname(file.originalname).toLowerCase() === '.pdf' &&
      file.buffer.subarray(0, 5).toString() === '%PDF-',
    422,
    'INVALID_PDF',
    'A valid PDF file is required.',
  );
  let text: string;
  const parser = new PDFParse({ data: new Uint8Array(file.buffer) });
  try {
    const document = await parser.getInfo();
    assert(document.total <= 50, 422, 'PDF_TOO_COMPLEX', 'Resumes may contain at most 50 pages.');
    text = (await parser.getText()).text.trim();
  } catch {
    throw new AppError(
      422,
      'PDF_UNREADABLE',
      'This PDF could not be read. Export an unencrypted text PDF.',
    );
  } finally {
    await parser.destroy();
  }
  assert(
    text.length >= 30,
    422,
    'OCR_REQUIRED',
    'This PDF has insufficient extractable text. Upload a text PDF; OCR is not available.',
  );
  assert(text.length <= 100000, 422, 'PDF_TOO_COMPLEX', 'The extracted resume is too long.');
  const storageKey = `${randomUUID()}.pdf`;
  const filename = privatePath(storageKey);
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, file.buffer, { flag: 'wx', mode: 0o600 });
  try {
    return await database.resume.create({
      data: {
        userId,
        name: path.basename(file.originalname).slice(0, 150),
        storageKey,
        sha256: hash(file.buffer),
        size: file.size,
        text,
      },
      select: { id: true, name: true, sha256: true, size: true, createdAt: true },
    });
  } catch (error) {
    await unlink(filename);
    throw error;
  }
}

// 2. Recruiters may download only a resume version explicitly submitted to their company.
export async function authorizedResume(current: Actor, id: string) {
  const resume = await database.resume.findUnique({ where: { id } });
  assert(resume, 404, 'NOT_FOUND', 'Resume not found.');
  if (resume.userId !== current.id) {
    assert(current.role === 'RECRUITER', 404, 'NOT_FOUND', 'Resume not found.');
    const application = await database.application.findFirst({
      where: {
        resumeId: id,
        AND: [authorizedApplicationWhere(current)],
      },
      include: { job: true },
    });
    assert(application, 404, 'NOT_FOUND', 'Resume not found.');
    await applicationJobAccess(current, application.job);
  }
  return resume;
}

export async function deleteResume(userId: string, id: string): Promise<void> {
  const removed = await transaction(async (client) => {
    const resume = await client.resume.findFirst({
      where: { id, userId },
      include: { _count: { select: { applications: true } } },
    });
    assert(resume, 404, 'NOT_FOUND', 'Resume not found.');
    assert(
      resume._count.applications === 0,
      409,
      'RESUME_REFERENCED',
      'Submitted resume versions must be retained.',
    );
    await client.resume.delete({ where: { id } });
    return resume;
  });
  await unlink(privatePath(removed.storageKey)).catch(() => undefined);
}
