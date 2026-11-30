import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import cors from 'cors';
import express from 'express';

export function mountStreamableHttp(
  app: express.Express,
  createServer: () => McpServer,
  authorize: express.RequestHandler,
  origins: readonly string[],
  checkBoond: () => Promise<unknown>,
  authorizeStream = authorize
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
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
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
