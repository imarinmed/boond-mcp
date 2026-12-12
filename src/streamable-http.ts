import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import cors from 'cors';
import express from 'express';
import { observeBoondToolCall, type BoondAuditSink, type BoondAuditTools } from './innoops-audit.js';

export function mountStreamableHttp(
  app: express.Express,
  createServer: (auditTools?: BoondAuditTools, compensationAccess?: boolean) => McpServer,
  authorize: express.RequestHandler,
  origins: readonly string[],
  checkBoond: () => Promise<unknown>,
  authorizeStream = authorize,
  audit?: BoondAuditSink
): void {
  const checkOrigin: express.RequestHandler = (request, response, next) => {
    const origin = request.header('origin');
    if (origin !== undefined && !origins.includes(origin)) {
      response.status(403).json({ error: 'Origin not allowed' });
      return;
    }
    next();
  };

  app.use('/mcp/stream', checkOrigin, cors({ origin: [...origins] }), authorizeStream);
  app.all('/mcp/stream', express.json(), async (request, response) => {
    const tools: BoondAuditTools | undefined = audit ? new Map() : undefined;
    const server = createServer(tools, response.locals['compensationAccess'] === true);
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    if (audit && tools) {
      const digest = typeof response.locals['innoOpsKeyDigest'] === 'string'
        ? response.locals['innoOpsKeyDigest'] as string : null;
      const record = observeBoondToolCall(transport, request.body, tools, digest, audit);
      if (record) response.once('finish', () => { void record(response.statusCode >= 500 ? 'error' : 'rejected'); });
    }
    // The SDK transport implements this contract. Its optional accessor declarations
    // differ from Transport under exactOptionalPropertyTypes.
    await server.connect(transport as Parameters<McpServer['connect']>[0]);
    response.once('close', () => {
      void server.close().catch(() => console.error('Could not close the MCP response.'));
    });
    await transport.handleRequest(request, response, request.body);
  });

  app.get('/health/boond', checkOrigin, authorize, async (_request, response) => {
    response.set('Cache-Control', 'no-store');
    try {
      await checkBoond();
      response.json({ status: 'connected' });
    } catch {
      response.status(503).json({ status: 'unavailable' });
    }
  });
}
