import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { database, transaction } from '../../config/database.js';
import { env } from '../../config/env.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { idParam } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import { conversationAccess } from './conversation.service.js';
import { attachmentMime } from './attachment-validation.js';

// Private attachments never have public storage URLs or user-supplied storage paths.
const root = path.resolve(env.STORAGE_PATH, 'messages');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
});
export const attachmentRoutes = Router();
attachmentRoutes.use(['/conversations', '/message-attachments'], authenticate);
attachmentRoutes.post('/conversations/:id/attachments', upload.single('file'), async (req, res) => {
  const current = actor(req),
    conversationId = idParam(req),
    file = req.file;
  assert(file, 422, 'FILE_REQUIRED', 'Choose a PNG, JPEG, WebP, PDF or DOCX up to 5 MB.');
  const b = file.buffer;
  const mime = attachmentMime(b);
  assert(
    mime && mime === file.mimetype,
    422,
    'INVALID_ATTACHMENT',
    'Choose a valid PNG, JPEG, WebP, PDF or DOCX document.',
  );
  await conversationAccess(current, conversationId, true);
  const key = `${randomUUID()}.asset`;
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, key), b, { flag: 'wx', mode: 0o600 });
  try {
    const data = await transaction(async (tx) => {
      const conversation = await conversationAccess(current, conversationId, true, tx);
      const pending = await tx.messageAttachment.count({
        where: { uploadedBy: current.id, messageId: null },
      });
      assert(
        pending < 20,
        429,
        'ATTACHMENT_LIMIT',
        'Send existing attachments before uploading more.',
      );
      return tx.messageAttachment.create({
        data: {
          conversationId,
          uploadedBy: current.id,
          epoch: conversation.epoch,
          name: [...path.basename(file.originalname)]
            .filter((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
            .join('')
            .slice(0, 150),
          mime,
          storageKey: key,
          size: file.size,
        },
        select: { id: true, name: true, mime: true, size: true },
      });
    });
    res.status(201).json({ success: true, data });
  } catch (error) {
    await unlink(path.join(root, key));
    throw error;
  }
});
attachmentRoutes.get('/message-attachments/:id', async (req, res) => {
  const file = await database.messageAttachment.findUnique({ where: { id: idParam(req) } });
  assert(file, 404, 'NOT_FOUND', 'Attachment unavailable.');
  const conversation = await conversationAccess(actor(req), file.conversationId);
  assert(
    file.epoch >= conversation.fromEpoch && (file.messageId || file.uploadedBy === actor(req).id),
    404,
    'NOT_FOUND',
    'Attachment unavailable.',
  );
  assert(
    /^[a-f0-9-]{36}\.asset$/.test(file.storageKey),
    404,
    'NOT_FOUND',
    'Attachment unavailable.',
  );
  res
    .type(file.mime)
    .attachment(file.name)
    .set('Cache-Control', 'private, no-store')
    .sendFile(path.join(root, file.storageKey));
});
// Unsent uploads can be removed by their uploader; sent records remain conversation history.
attachmentRoutes.delete('/message-attachments/:id', async (req, res) => {
  const file = await transaction(async (tx) => {
    const attachment = await tx.messageAttachment.findUnique({ where: { id: idParam(req) } });
    assert(
      attachment && attachment.uploadedBy === actor(req).id && !attachment.messageId,
      404,
      'NOT_FOUND',
      'Unsent attachment unavailable.',
    );
    await conversationAccess(actor(req), attachment.conversationId, true, tx);
    await tx.messageAttachment.delete({ where: { id: attachment.id } });
    return attachment;
  });
  await unlink(path.join(root, file.storageKey)).catch(() => undefined);
  res.json({ success: true, data: { deleted: true } });
});
