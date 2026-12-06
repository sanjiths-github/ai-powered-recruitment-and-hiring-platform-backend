// 1. Private branding uploads use signature validation, random keys and authenticated reads.
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { emitCompanyEvent } from './company-profile.service.js';
import { env } from '../../config/env.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0 },
});
const root = path.resolve(env.STORAGE_PATH, 'branding');
export const brandingRoutes = Router();
const paths = [
  '/recruiters/me/avatar',
  '/recruiters/me/cover',
  '/companies/:id/logo',
  '/companies/:id/cover',
];
brandingRoutes.use(paths, authenticate, authorize('RECRUITER'));

brandingRoutes.post(paths, upload.single('file'), async (req, res) => {
  const file = req.file;
  assert(file, 422, 'FILE_REQUIRED', 'Choose a PNG, JPEG or WebP image.');
  const bytes = file.buffer;
  const type = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      ? 'image/jpeg'
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
        ? 'image/webp'
        : null;
  assert(
    type && type === file.mimetype,
    422,
    'INVALID_IMAGE',
    'Choose a valid PNG, JPEG or WebP image up to 2 MB.',
  );
  const companyId = req.params.id ? z.string().uuid().parse(req.params.id) : null;
  if (companyId)
    await companyAccess(actor(req), companyId, true, database, ['OWNER', 'HIRING_MANAGER']);
  const kind = companyId
    ? req.path.endsWith('/logo')
      ? 'logo'
      : 'cover'
    : req.path.endsWith('/cover')
      ? 'cover'
      : 'avatar';
  const key = `${randomUUID()}.asset`;
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, key), bytes, { flag: 'wx', mode: 0o600 });
  if (companyId) {
    const company = await database.company.findUniqueOrThrow({ where: { id: companyId } });
    await database.company.update({
      where: { id: companyId },
      data: { details: { ...(company.details as object), [kind]: { key, type } } },
    });
    await transaction((client) => emitCompanyEvent(client, companyId, 'company:profile-updated'));
  } else {
    const profile = await database.recruiterProfile.findUniqueOrThrow({
      where: { userId: actor(req).id },
    });
    await database.recruiterProfile.update({
      where: { userId: actor(req).id },
      data: { details: { ...(profile.details as object), [kind]: { key, type } } },
    });
  }
  res.status(201).json({ success: true, data: { kind } });
});
brandingRoutes.delete(['/companies/:id/logo', '/companies/:id/cover'], async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  await transaction(async (client) => {
    const member = await companyAccess(actor(req), id, true, client, ['OWNER', 'HIRING_MANAGER']);
    const details = { ...(member.company.details as Record<string, unknown>) };
    delete details[req.path.endsWith('/logo') ? 'logo' : 'cover'];
    await client.company.update({
      where: { id },
      data: { details: JSON.parse(JSON.stringify(details)) },
    });
    await emitCompanyEvent(client, id, 'company:profile-updated');
  });
  res.json({ success: true, data: {} });
});
brandingRoutes.get(paths, async (req, res) => {
  const companyId = req.params.id ? z.string().uuid().parse(req.params.id) : null;
  let details: unknown;
  if (companyId) {
    const member = await companyAccess(actor(req), companyId);
    details = member.company.details;
  } else
    details = (
      await database.recruiterProfile.findUniqueOrThrow({ where: { userId: actor(req).id } })
    ).details;
  const kind = companyId
    ? req.path.endsWith('/logo')
      ? 'logo'
      : 'cover'
    : req.path.endsWith('/cover')
      ? 'cover'
      : 'avatar';
  const asset = (details as Record<string, { key: string; type: string }>)[kind];
  assert(asset && /^[a-f0-9-]{36}\.asset$/.test(asset.key), 404, 'NOT_FOUND', 'Image not found.');
  res.type(asset.type).setHeader('Cache-Control', 'private, no-store');
  res.sendFile(path.join(root, asset.key));
});
