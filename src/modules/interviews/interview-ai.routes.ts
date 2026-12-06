import { Router } from 'express';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { authenticate, actor } from '../../middleware/authenticate.js';
import { idParam } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import { interviewAccess } from './interview.policy.js';
import { interviewAiRequest, interviewAiTypes } from './interview-ai.service.js';
import { enqueueAiTask } from '../ai/ai.service.js';
import { interviewHistory } from './interview.service.js';

export const interviewAiRoutes = Router();
const paths = ['/recruiters/interviews/:id/preparation', '/candidates/interviews/:id/preparation'];
interviewAiRoutes.use(paths, authenticate);
interviewAiRoutes.get(paths, async (req, res) => {
  await interviewAccess(actor(req), idParam(req));
  const audience = actor(req).role === 'CANDIDATE' ? 'CANDIDATE' : 'RECRUITER';
  res.json({
    success: true,
    data: await database.interviewPreparation.findMany({
      where: { interviewId: idParam(req), userId: actor(req).id, audience },
      orderBy: { updatedAt: 'desc' },
    }),
  });
});
interviewAiRoutes.post(paths, async (req, res) => {
  const input = interviewAiRequest.omit({ kind: true, interviewId: true }).parse(req.body);
  const task = await enqueueAiTask(actor(req), {
    ...input,
    kind: 'INTERVIEW_ASSIST',
    interviewId: idParam(req),
  });
  res.status(202).json({ success: true, data: { taskId: task.id, status: task.status } });
});
interviewAiRoutes.patch(paths, async (req, res) => {
  const input = z
    .object({ kind: z.enum(interviewAiTypes), content: z.record(z.string(), z.unknown()) })
    .strict()
    .refine((v) => JSON.stringify(v.content).length <= 60000, 'Preparation is too large.')
    .parse(req.body);
  const audience = actor(req).role === 'CANDIDATE' ? 'CANDIDATE' : 'RECRUITER';
  await transaction(async (tx) => {
    const interview = await interviewAccess(actor(req), idParam(req), 'view', tx);
    if (input.kind === 'AGENDA') {
      const agenda = z
        .array(
          z
            .object({ label: z.string().min(1).max(200), minutes: z.number().int().positive() })
            .strict(),
        )
        .min(1)
        .max(30)
        .parse(input.content.agenda);
      assert(
        agenda.reduce((sum, item) => sum + item.minutes, 0) === interview.duration,
        422,
        'AGENDA_DURATION_MISMATCH',
        'Agenda minutes must match the scheduled interview duration.',
      );
    }
    const previous = await tx.interviewPreparation.findUnique({
      where: {
        interviewId_userId_audience_kind: {
          interviewId: idParam(req),
          userId: actor(req).id,
          audience,
          kind: input.kind,
        },
      },
    });
    assert(previous, 404, 'NOT_FOUND', 'Generate this preparation before editing it.');
    await tx.interviewPreparation.update({
      where: { id: previous.id },
      data: { content: JSON.parse(JSON.stringify(input.content)) },
    });
    await interviewHistory(tx, idParam(req), actor(req).id, 'PREPARATION_EDITED', {
      kind: input.kind,
      audience,
    });
  });
  res.json({ success: true, data: { saved: true } });
});
