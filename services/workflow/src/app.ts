import { DecisionBody } from '@diva/contracts';
import { createApp, requireAuth, type Db } from '@diva/platform';
import type { Express } from 'express';
import { decideBatch, getHistory, getQueue } from './workflow';

export function createWorkflowApp(db: Db): Express {
  const app = createApp('workflow');

  app.get('/queue', requireAuth('DISTRICT_OFFICER', 'STATE_OFFICER'), async (req, res) => {
    res.json(await getQueue(db, req.user!));
  });

  app.post('/batches/:batchId/decision', requireAuth('DISTRICT_OFFICER', 'STATE_OFFICER'), async (req, res) => {
    const body = DecisionBody.parse(req.body);
    const view = await decideBatch(db, {
      batchId: String(req.params.batchId),
      user: req.user!,
      body,
      correlationId: req.correlationId,
    });
    res.json(view);
  });

  app.get('/batches/:batchId/history', requireAuth(), async (req, res) => {
    res.json(await getHistory(db, String(req.params.batchId), req.user!));
  });

  return app;
}
