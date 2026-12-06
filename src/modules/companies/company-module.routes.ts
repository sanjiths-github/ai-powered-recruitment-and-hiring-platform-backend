// Company workspace reads, private uploads and public preview share permission checks.
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { env } from '../../config/env.js';
import { authenticate, actor } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import { idParam } from '../../utils/http.js';
import { benefitOptions } from './company-profile.schema.js';
import { companySchema } from './company.schema.js';
import {
  companyDashboard,
  getCompanyProfile,
  companyMembers,
  profileDetails,
  publicCompanyProjection,
  emitCompanyEvent,
} from './company-profile.service.js';

export const companyModuleRoutes = Router();
companyModuleRoutes.get(
  '/admin/companies/:id/documents',
  authenticate,
  authorize('ADMIN'),
  async (req, res) => {
    res.json({
      success: true,
      data: await database.companyDocument.findMany({
        where: { companyId: idParam(req) },
        select: { id: true, name: true, mime: true, size: true, createdAt: true },
      }),
    });
  },
);
companyModuleRoutes.get(
  '/admin/companies/:id/documents/:documentId',
  authenticate,
  authorize('ADMIN'),
  async (req, res) => {
    const doc = await database.companyDocument.findFirst({
      where: { id: idParam(req, 'documentId'), companyId: idParam(req) },
    });
    assert(doc, 404, 'NOT_FOUND', 'Document not found.');
    await database.auditLog.create({
      data: { actorId: actor(req).id, action: 'COMPANY_DOCUMENT_REVIEWED', resourceId: doc.id },
    });
    res.type(doc.mime).attachment(doc.name).sendFile(path.join(storage, doc.storageKey));
  },
);
const base = '/companies/:id';
const scopes = [
  'dashboard',
  'profile',
  'completion',
  'members',
  'preview',
  'catalogue',
  'gallery',
  'media',
  'verification/documents',
  'verification/details',
].map((part) => `${base}/${part}`);
companyModuleRoutes.use(scopes, authenticate, authorize('RECRUITER'));
companyModuleRoutes.get(`${base}/dashboard`, async (req, res) =>
  res.json({ success: true, data: await companyDashboard(actor(req), idParam(req)) }),
);
companyModuleRoutes.get(`${base}/profile`, async (req, res) =>
  res.json({ success: true, data: await getCompanyProfile(actor(req), idParam(req)) }),
);
companyModuleRoutes.get(`${base}/completion`, async (req, res) =>
  res.json({ success: true, data: (await getCompanyProfile(actor(req), idParam(req))).completion }),
);
companyModuleRoutes.get(`${base}/catalogue`, async (req, res) => {
  await companyAccess(actor(req), idParam(req));
  res.json({
    success: true,
    data: {
      benefits: benefitOptions,
      editor: z.toJSONSchema(companySchema, { io: 'input', unrepresentable: 'any' }),
    },
  });
});
companyModuleRoutes.get(`${base}/members`, async (req, res) => {
  const id = idParam(req);
  await companyAccess(actor(req), id);
  res.json({ success: true, data: await companyMembers(id) });
});
companyModuleRoutes.get(`${base}/preview`, async (req, res) => {
  const member = await companyAccess(actor(req), idParam(req));
  res.json({ success: true, data: await publicCompanyProjection(member.company) });
});
const storage = path.resolve(env.STORAGE_PATH, 'branding');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0 },
});
function mime(bytes: Buffer) {
  return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      ? 'image/jpeg'
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
        ? 'image/webp'
        : bytes.subarray(0, 5).toString() === '%PDF-'
          ? 'application/pdf'
          : null;
}
companyModuleRoutes.post(
  [`${base}/gallery`, `${base}/verification/documents`],
  upload.single('file'),
  async (req, res) => {
    const id = idParam(req);
    await companyAccess(actor(req), id, true, database, ['OWNER', 'HIRING_MANAGER']);
    const doc = req.path.includes('/verification/');
    const file = req.file;
    assert(file, 422, 'FILE_REQUIRED', 'Choose a file.');
    const type = mime(file.buffer);
    assert(
      type &&
        type === file.mimetype &&
        (doc ? type !== 'image/webp' : type !== 'application/pdf' && file.size <= 2 * 1024 * 1024),
      422,
      'INVALID_FILE',
      'Use PNG/JPEG/PDF up to 10 MB for documents, or PNG/JPEG/WebP up to 2 MB for gallery.',
    );
    const key = `${randomUUID()}.asset`;
    await mkdir(storage, { recursive: true });
    await writeFile(path.join(storage, key), file.buffer, { flag: 'wx', mode: 0o600 });
    const data = await transaction(async (client) => {
      const member = await companyAccess(actor(req), id, true, client, ['OWNER', 'HIRING_MANAGER']);
      if (doc) {
        assert(
          (await client.companyDocument.count({ where: { companyId: id } })) < 20,
          422,
          'FILE_LIMIT',
          'Maximum 20 verification documents.',
        );
        const row = await client.companyDocument.create({
          data: {
            companyId: id,
            uploadedBy: actor(req).id,
            name: file.originalname.slice(0, 200),
            storageKey: key,
            mime: type,
            size: file.size,
          },
          select: { id: true, name: true, mime: true, size: true, createdAt: true },
        });
        await client.auditLog.create({
          data: { actorId: actor(req).id, action: 'COMPANY_DOCUMENT_UPLOADED', resourceId: id },
        });
        return row;
      }
      const details = profileDetails(member.company);
      const gallery = details.gallery ?? [];
      assert(gallery.length < 12, 422, 'FILE_LIMIT', 'Maximum 12 gallery images.');
      const asset = { id: randomUUID(), key, type, caption: '', alt: '', public: false };
      await client.company.update({
        where: { id },
        data: { details: JSON.parse(JSON.stringify({ ...details, gallery: [...gallery, asset] })) },
      });
      await emitCompanyEvent(client, id, 'company:profile-updated');
      return { id: asset.id };
    });
    res.status(201).json({ success: true, data });
  },
);
companyModuleRoutes.patch(`${base}/gallery`, async (req, res) => {
  const rows = z
    .array(
      z
        .object({
          id: z.string().uuid(),
          caption: z.string().max(500),
          alt: z.string().max(300),
          public: z.boolean(),
        })
        .strict(),
    )
    .max(12)
    .parse(req.body);
  await transaction(async (client) => {
    const id = idParam(req);
    const member = await companyAccess(actor(req), id, true, client, ['OWNER', 'HIRING_MANAGER']);
    const details = profileDetails(member.company);
    const old = details.gallery ?? [];
    assert(
      new Set(rows.map((r) => r.id)).size === rows.length &&
        rows.every((r) => old.some((a) => a.id === r.id)),
      422,
      'INVALID_ASSETS',
      'Choose existing gallery images.',
    );
    await client.company.update({
      where: { id },
      data: {
        details: JSON.parse(
          JSON.stringify({
            ...details,
            gallery: rows.map((r) => ({ ...old.find((a) => a.id === r.id)!, ...r })),
          }),
        ),
      },
    });
    await emitCompanyEvent(client, id, 'company:profile-updated');
  });
  res.json({ success: true, data: {} });
});
companyModuleRoutes.get(`${base}/media/:assetId`, async (req, res) => {
  const member = await companyAccess(actor(req), idParam(req));
  const asset = profileDetails(member.company).gallery?.find(
    (a) => a.id === String(req.params.assetId),
  );
  assert(asset && /^[a-f0-9-]{36}\.asset$/.test(asset.key), 404, 'NOT_FOUND', 'Image not found.');
  res.type(asset.type).sendFile(path.join(storage, asset.key));
});
companyModuleRoutes.get(`${base}/verification/details`, async (req, res) => {
  const id = idParam(req);
  const member = await companyAccess(actor(req), id);
  const reviews = await database.companyVerification.findMany({
    where: { companyId: id },
    orderBy: { createdAt: 'desc' },
    take: 30,
  });
  const canManage = ['OWNER', 'HIRING_MANAGER'].includes(member.role);
  const documents = canManage
    ? await database.companyDocument.findMany({
        where: { companyId: id },
        select: { id: true, name: true, mime: true, size: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      })
    : [];
  res.json({
    success: true,
    data: {
      status:
        reviews.length || member.company.verification !== 'PENDING'
          ? member.company.verification
          : 'NOT_SUBMITTED',
      reviews,
      documents,
      canManage,
    },
  });
});
companyModuleRoutes.get(`${base}/verification/documents/:documentId`, async (req, res) => {
  const id = idParam(req);
  await companyAccess(actor(req), id, false, database, ['OWNER', 'HIRING_MANAGER']);
  const doc = await database.companyDocument.findFirst({
    where: { id: idParam(req, 'documentId'), companyId: id },
  });
  assert(doc, 404, 'NOT_FOUND', 'Document not found.');
  res.type(doc.mime).attachment(doc.name).sendFile(path.join(storage, doc.storageKey));
});
companyModuleRoutes.delete(`${base}/verification/documents/:documentId`, async (req, res) => {
  const id = idParam(req);
  await companyAccess(actor(req), id, true, database, ['OWNER', 'HIRING_MANAGER']);
  await database.companyDocument.deleteMany({
    where: { id: idParam(req, 'documentId'), companyId: id },
  });
  res.json({ success: true, data: {} });
});
companyModuleRoutes.get('/public/companies/:slug/assets/:kind', async (req, res) => {
  const company = await database.company.findUnique({ where: { slug: String(req.params.slug) } });
  assert(company && company.verification === 'VERIFIED', 404, 'NOT_FOUND', 'Company not found.');
  const d = profileDetails(company);
  assert((d.visibility ?? 'PUBLIC') === 'PUBLIC', 404, 'NOT_FOUND', 'Company not found.');
  const kind = String(req.params.kind);
  const asset =
    kind === 'logo' || kind === 'cover'
      ? d.publicSections?.branding !== false
        ? d[kind]
        : null
      : d.publicSections?.gallery !== false
        ? d.gallery?.find((a) => a.id === kind && a.public)
        : null;
  assert(asset && /^[a-f0-9-]{36}\.asset$/.test(asset.key), 404, 'NOT_FOUND', 'Image not found.');
  res.type(asset.type).sendFile(path.join(storage, asset.key));
});
