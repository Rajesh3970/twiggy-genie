import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { CONFIG, ROOT_DIR } from './config.js';
import { seedDatabase } from './seed.js';
import { authRouter } from './routes/auth.js';
import { commerceRouter } from './routes/commerce.js';
import { chatRouter } from './routes/chat.js';
import { groupsRouter } from './routes/groups.js';
import { handleMcpRequest } from './mcp/server.js';
import { startOrderSimulator, stopOrderSimulator } from './services/orders.js';
import { resolveLlmConfig } from './agent/llm.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(
    cors({
      origin: CONFIG.corsOrigin === '*' ? true : CONFIG.corsOrigin.split(',').map((s) => s.trim()),
      credentials: true,
      exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate'],
    })
  );
  app.use(express.json({ limit: '1mb' }));

  // Basic security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.get('/health', (_req, res) => {
    const llm = resolveLlmConfig();
    res.json({
      status: 'ok',
      service: 'twiggy-genie',
      mcp_endpoint: '/mcp',
      eval_token_endpoint: '/api/eval/token',
      agent_provider: llm.provider,
      agent_model: llm.model,
      timestamp: new Date().toISOString(),
    });
  });

  // REST API routes
  app.use('/api', authRouter);
  app.use('/api', commerceRouter);
  app.use('/api', chatRouter);
  app.use('/api', groupsRouter);

  // Remote Streamable HTTP MCP Server endpoint (exact path: /mcp)
  app.all('/mcp', (req, res) => {
    handleMcpRequest(req, res).catch((err) => {
      console.error('[MCP] Unhandled error:', err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
      }
    });
  });

  // Serve built React SPA if present
  const clientDist = path.join(ROOT_DIR, 'dist', 'client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/mcp')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return app;
}

export function startServer() {
  const seedInfo = seedDatabase();
  console.log(
    `[DB] Ready: ${seedInfo.restaurants} restaurants, ${seedInfo.dishes} dishes, ${seedInfo.demoUsers} demo users`
  );

  startOrderSimulator();
  const app = createApp();
  const server = app.listen(CONFIG.port, () => {
    const llm = resolveLlmConfig();
    console.log(`[Twiggy] Server running at http://localhost:${CONFIG.port}`);
    console.log(`[Twiggy] MCP Streamable HTTP endpoint: http://localhost:${CONFIG.port}/mcp`);
    console.log(`[Twiggy] Eval token endpoint: POST http://localhost:${CONFIG.port}/api/eval/token`);
    console.log(`[Twiggy] Genie agent mode: ${llm.provider} (${llm.model})`);
  });

  const shutdown = () => {
    stopOrderSimulator();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('/index.ts') || process.argv[1]?.endsWith('/index.js')) {
  startServer();
}
