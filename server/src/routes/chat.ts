import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db.js';
import { type AuthedRequest, requireAuth } from '../domain/auth.js';
import { getConversationMessages, runGenieTurn } from '../agent/genie.js';
import { resolveLlmConfig } from '../agent/llm.js';

export const chatRouter = Router();

chatRouter.get('/conversations', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20'
    )
    .all(req.user!.id);
  const llm = resolveLlmConfig();
  res.json({
    conversations: rows,
    agent_info: { provider: llm.provider, model: llm.model },
  });
});

chatRouter.get('/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
  const data = getConversationMessages(req.user!, String(req.params.id));
  if (!data) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  res.json(data);
});

const chatRequestSchema = z.object({
  message: z.string().min(1).max(2000),
  conversation_id: z.string().optional(),
  stream: z.boolean().optional().default(true),
});

chatRouter.post('/chat', requireAuth, async (req: AuthedRequest, res) => {
  const parsed = chatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'message is required', details: parsed.error.flatten() });
    return;
  }

  const wantsStream =
    parsed.data.stream !== false &&
    (req.headers.accept?.includes('text/event-stream') || parsed.data.stream === true);

  if (!wantsStream) {
    try {
      const result = await runGenieTurn({
        user: req.user!,
        authToken: req.authToken!,
        message: parsed.data.message,
        conversationId: parsed.data.conversation_id,
      });
      res.json(result);
    } catch (err) {
      console.error('[Genie Chat]', err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Agent error' });
    }
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    if (!res.writableEnded) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };

  try {
    const result = await runGenieTurn({
      user: req.user!,
      authToken: req.authToken!,
      message: parsed.data.message,
      conversationId: parsed.data.conversation_id,
      callbacks: {
        onTool: (entry) => sendEvent('tool', entry),
        onToken: (delta) => sendEvent('token', { delta }),
      },
    });
    sendEvent('done', result);
    res.end();
  } catch (err) {
    console.error('[Genie Chat Stream]', err);
    sendEvent('error', { error: err instanceof Error ? err.message : 'Agent error' });
    res.end();
  }
});
