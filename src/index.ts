#!/usr/bin/env node
/**
 * BoondManager MCP Server
 * Entry point for the Model Context Protocol server
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import express from 'express';
import cors from 'cors';
import { createHash, timingSafeEqual } from 'node:crypto';
import { startInnoOpsClock } from './innoops-scheduler.js';
import { mountStreamableHttp } from './streamable-http.js';
import { verifyInnoOpsCredential } from './innoops-credentials.js';
import { collectBoondAuditTools, createBoondAuditSink, type BoondAuditTools } from './innoops-audit.js';
import { BoondAPIClient } from './api/client.js';
import { budgetConfig } from './api/request-budget.js';
import { resourceCompensationSchema } from './types/schemas.js';
import { registerAbsenceBalanceTool } from './tools/time/absences.js';
import { handleToolError } from './utils/error-handling.js';
import { applyInputSanitizationToServer } from './utils/input-sanitization.js';
import { applyRateLimitingToServer, createRateLimiterFromEnv } from './utils/rate-limiter.js';
import { applyToolRegistry, getRegisteredTools, callTool } from './utils/tool-registry.js';
import {
  // HR Domain
  registerCandidateTools,
  registerContractTools,
  registerResourceTools,
  registerContactTools as registerHRContactTools,
  registerBulkCreateCandidateTool,
  registerBulkUpdateCandidateTool,
  registerBulkDeleteCandidateTool,
  registerBulkCreateContactTool,
  registerBulkUpdateContactTool,
  registerBulkDeleteContactTool,
  registerBulkCreateResourceTool,
  registerBulkUpdateResourceTool,
  registerBulkDeleteResourceTool,
  // CRM Domain
  registerBulkCreateCompanyTool,
  registerBulkUpdateCompanyTool,
  registerBulkDeleteCompanyTool,
  registerCompanyTools,
  registerQuotationTools,
  registerOpportunityTools,
  // Finance Domain
  registerInvoiceTools,
  registerPurchaseTools,
  registerOrderTools,
  registerBankingTools,
  // Projects Domain
  registerProjectTools,
  registerDeliveryTools,
  registerActionTools,
  // Time Domain
  registerTimeReportTools,
  registerAbsenceTools,
  registerExpenseTools,
  // Admin Domain
  registerAgencyTools,
  registerAccountTools,
  registerBusinessUnitTools,
  // Documents Domain
  registerDocumentTools,
  // System Domain
  registerAppTools,
  registerSettingTools,
  registerAlertTools,
  registerDictionaryTools,
  registerFlagTools,
  registerPerimeterTools,
  registerCurrentUserTools,
  registerFullTextSearchTool,
  registerFacetedSearchTool,
  registerDateRangeSearchTool,
  registerAdvancedSearchTool,
  registerCapabilitiesProbeTool,
} from './tools/index.js';

/**
 * Main server initialization and startup
 */
async function main(): Promise<void> {
  try {
    // Initialize API client auth from environment
    const apiToken = process.env['BOOND_API_TOKEN'];
    const clientToken = process.env['BOOND_CLIENT_TOKEN'];
    const clientKey = process.env['BOOND_CLIENT_KEY'];
    const userToken = process.env['BOOND_USER_TOKEN'] || apiToken;
    const jwtModeEnv = process.env['BOOND_JWT_MODE'];
    const jwtMode = jwtModeEnv === 'god' ? 'god' : 'normal';

    const budget = budgetConfig(process.env);
    const cacheReads = process.env['BOOND_API_CACHE_READS'] !== 'false';
    const apiClient =
      clientToken && clientKey && userToken
        ? new BoondAPIClient({
            type: 'x-jwt-client',
            clientToken,
            clientKey,
            userToken,
            mode: jwtMode,
          }, undefined, undefined, budget, cacheReads)
        : apiToken
          ? new BoondAPIClient(apiToken, undefined, undefined, budget, cacheReads)
          : null;

    if (!apiClient) {
      console.error(
        'Error: missing Boond API credentials. Set either BOOND_API_TOKEN (legacy) OR BOOND_CLIENT_TOKEN + BOOND_CLIENT_KEY + BOOND_USER_TOKEN (X-Jwt-Client).'
      );
      process.exit(1);
    }

    if (clientToken && clientKey && userToken) {
      console.error('Boond auth mode: X-Jwt-Client-BoondManager');
    } else {
      console.error('Boond auth mode: X-Token-BoondManager');
    }

    // Apply API-level request rate limiting for tool calls
    const rateLimiter = createRateLimiterFromEnv(process.env);
    if (rateLimiter.getConfig().enabled) {
      const config = rateLimiter.getConfig();
      console.error(
        `Rate limiting enabled: ${config.maxRequests} requests per ${config.windowMs}ms`
      );
    }

    const createServer = (legacyRegistry = false, auditTools?: BoondAuditTools, compensationAccess = false) => {
      const server = new McpServer({ name: 'boond-mcp', version: '0.1.0' });
      applyRateLimitingToServer(server, rateLimiter);
      applyInputSanitizationToServer(server);
      if (legacyRegistry) applyToolRegistry(server);
      if (auditTools) collectBoondAuditTools(server, auditTools);
      if (compensationAccess) {
        server.registerTool('boond_resource_compensation_get', {
          description: 'Read contract dates and monthly salary as reported by Boond for a verified resource ID.',
          annotations: { readOnlyHint: true, destructiveHint: false },
          inputSchema: resourceCompensationSchema.shape,
        }, async ({ resourceId }) => {
          try {
            const result = await apiClient.getResourceCompensation(resourceId);
            const text = result.contracts.map(row =>
              `Contract ${row.id} · ${row.startDate ?? 'start unavailable'} to ${row.endDate || 'no end date'} · Monthly salary: ${row.monthlySalary ?? 'unavailable'}`);
            return { structuredContent: result, content: [{ type: 'text', text: text.join('\n') || 'No linked contracts.' }] };
          } catch (error) {
            return handleToolError(error, 'reading', 'Resource compensation');
          }
        });
        registerAbsenceBalanceTool(server, apiClient);
        return server;
      }
      // Register all tools
      // HR Domain
      registerCandidateTools(server, apiClient);
      registerContractTools(server, apiClient);
      registerResourceTools(server, apiClient);
      registerHRContactTools(server, apiClient);
      registerBulkCreateCandidateTool(server, apiClient);
      registerBulkUpdateCandidateTool(server, apiClient);
      registerBulkDeleteCandidateTool(server, apiClient);
      registerBulkCreateContactTool(server, apiClient);
      registerBulkUpdateContactTool(server, apiClient);
      registerBulkDeleteContactTool(server, apiClient);
      registerBulkCreateResourceTool(server, apiClient);
      registerBulkUpdateResourceTool(server, apiClient);
      registerBulkDeleteResourceTool(server, apiClient);

      // CRM Domain
      registerBulkCreateCompanyTool(server, apiClient);
      registerBulkUpdateCompanyTool(server, apiClient);
      registerBulkDeleteCompanyTool(server, apiClient);
      registerCompanyTools(server, apiClient);
      registerQuotationTools(server, apiClient);
      registerOpportunityTools(server, apiClient);

      // Finance Domain
      registerInvoiceTools(server, apiClient);
      registerPurchaseTools(server, apiClient);
      registerOrderTools(server, apiClient);
      registerBankingTools(server, apiClient);

      // Projects Domain
      registerProjectTools(server, apiClient);
      registerDeliveryTools(server, apiClient);
      registerActionTools(server, apiClient);

      // Time Domain
      registerTimeReportTools(server, apiClient);
      registerAbsenceTools(server, apiClient);
      registerExpenseTools(server, apiClient);

      // Admin Domain
      registerAgencyTools(server, apiClient);
      registerAccountTools(server, apiClient);
      registerBusinessUnitTools(server, apiClient);

      // Documents Domain
      registerDocumentTools(server, apiClient);

      // System Domain
      registerAppTools(server, apiClient);
      registerSettingTools(server, apiClient);
      registerAlertTools(server, apiClient);
      registerDictionaryTools(server, apiClient);
      registerFlagTools(server, apiClient);
      registerPerimeterTools(server, apiClient);
      registerCurrentUserTools(server, apiClient);
      registerFullTextSearchTool(server, apiClient);
      registerFacetedSearchTool(server, apiClient);
      registerDateRangeSearchTool(server, apiClient);
      registerAdvancedSearchTool(server, apiClient);
      registerCapabilitiesProbeTool(server, apiClient);
      server.registerTool('boond_api_usage_get', {
        description: 'Read actual upstream request attempts, cache savings and configured monthly usage without calling Boond.',
        annotations: { readOnlyHint: true, destructiveHint: false },
        inputSchema: {},
      }, async () => {
        const usage = await apiClient.getRequestUsage();
        return { structuredContent: usage, content: [{ type: 'text', text: JSON.stringify(usage) }] };
      });
      return server;
    };

    const transportType = process.env['TRANSPORT_TYPE'] || 'stdio';

    if (transportType === 'http' || transportType === 'streamable-http') {
      const mcpApiKey = process.env['MCP_API_KEY'];
      if (!mcpApiKey) {
        console.error(
          'Error: MCP_API_KEY environment variable is not set. HTTP transport requires client authentication.'
        );
        process.exit(1);
      }

      // HTTP/SSE Transport
      const app = express();
      const port = parseInt(process.env['PORT'] || '3000', 10);

      const keyDigest = createHash('sha256').update(mcpApiKey).digest();
      const innoOpsSigningKey = process.env['MCP_INNOOPS_SIGNING_KEY'];
      const audit = createBoondAuditSink(process.env['MCP_INNOOPS_AUDIT_URL'], innoOpsSigningKey);
      const authorize: express.RequestHandler = (req, res, next) => {
        const key = req.header('x-api-key');
        if (!key || !timingSafeEqual(keyDigest, createHash('sha256').update(key).digest())) {
          res.status(401).json({ error: 'Unauthorized' });
          return;
        }
        next();
      };
      const origins = (process.env['MCP_ALLOWED_ORIGINS'] ?? '')
        .split(',')
        .map(origin => origin.trim())
        .filter(Boolean);
      const payrollKey = process.env['BOOND_MCP_COMPENSATION_KEY'];
      if (payrollKey && (payrollKey.length < 32 || payrollKey === mcpApiKey)) {
        throw new Error('BOOND_MCP_COMPENSATION_KEY must be separate from the MCP service key and at least 32 characters.');
      }
      const payrollDigest = payrollKey && createHash('sha256').update(payrollKey).digest();
      const authorizeStream: express.RequestHandler = (req, res, next) => {
        const key = req.header('x-api-key');
        if (key && payrollDigest && timingSafeEqual(payrollDigest, createHash('sha256').update(key).digest())) {
          res.locals['compensationAccess'] = true;
          next();
          return;
        }
        if (key && innoOpsSigningKey && verifyInnoOpsCredential(key, innoOpsSigningKey)) {
          if (audit) res.locals['innoOpsKeyDigest'] = createHash('sha256').update(key).digest('hex');
          next();
          return;
        }
        authorize(req, res, next);
      };
      mountStreamableHttp(app, (tools, compensationAccess) => createServer(false, tools, compensationAccess), authorize, origins, () => apiClient.getCurrentUser(), authorizeStream, audit);

      // Health check endpoint
      app.get('/health', (_req, res) => {
        res.json({
          status: 'ok',
          timestamp: new Date().toISOString(),
        });
      });

      if (transportType === 'http') {
        const server = createServer(true);
        app.use('/mcp', cors(), authorize, express.json());
        // Store transports by session ID for bidirectional communication
        const transports = new Map<string, SSEServerTransport>();

        // MCP SSE endpoint
        app.get('/mcp', async (_req, res) => {
          const transport = new SSEServerTransport('/mcp', res);
          const sessionId = transport['sessionId'];
          transports.set(sessionId, transport);

          res.on('close', () => {
            transports.delete(sessionId);
          });

          await server.connect(transport);
        });

        // Handle POST messages for bidirectional MCP
        app.post('/mcp', async (req, res) => {
          const sessionId = req.query['sessionId'] as string | undefined;

          if (!sessionId) {
            res.status(400).json({ error: 'Missing sessionId parameter' });
            return;
          }

          const transport = transports.get(sessionId);
          if (!transport) {
            res.status(404).json({ error: 'Session not found' });
            return;
          }

          try {
            await transport.handlePostMessage(req, res, req.body);
          } catch (error) {
            console.error('Error handling POST message:', error);
            res.status(500).json({ error: 'Internal server error' });
          }
        });

        // Stateless HTTP endpoint for simple POST/response (no SSE required)
        // This allows clients like OpenCode to use simple HTTP requests without maintaining SSE connections
        app.post('/mcp/http', async (req, res) => {
          try {
            const { jsonrpc, id, method, params } = req.body;

            // Validate JSON-RPC request
            if (jsonrpc !== '2.0') {
              res.status(400).json({
                jsonrpc: '2.0',
                id: id || null,
                error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' },
              });
              return;
            }

            // Handle tools/list
            if (method === 'tools/list') {
              const tools = getRegisteredTools().map(handler => ({
                name: handler.name,
                description: handler.description,
                inputSchema: handler.inputSchema,
              }));
              res.json({ jsonrpc: '2.0', id, result: { tools } });
              return;
            }

            // Handle tools/call
            if (method === 'tools/call') {
              const { name, arguments: args } = params || {};
              if (!name) {
                res.status(400).json({
                  jsonrpc: '2.0',
                  id,
                  error: { code: -32602, message: 'Invalid params: tool name required' },
                });
                return;
              }

              try {
                // Call the tool directly using the registry
                const result = await callTool(name, args || {});
                res.json({ jsonrpc: '2.0', id, result });
              } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                res.json({
                  jsonrpc: '2.0',
                  id,
                  error: { code: -32603, message: `Tool execution error: ${errorMessage}` },
                });
              }
              return;
            }

            // Unknown method
            res.status(400).json({
              jsonrpc: '2.0',
              id,
              error: { code: -32601, message: `Method not found: ${method}` },
            });
          } catch (error) {
            console.error('Error handling HTTP request:', error);
            res.status(500).json({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32603, message: 'Internal server error' },
            });
          }
        });
      }

      // Start HTTP server
      const httpServer = app.listen(port, () => {
        if (transportType === 'streamable-http') {
          const stopClock = startInnoOpsClock(process.env['INNOOPS_SCHEDULER_TICK_SECRET']);
          httpServer.once('close', stopClock);
        }
        console.error(`Boond MCP listening on port ${port}`);
        console.error('Streamable HTTP: /mcp/stream');
        console.error('Health check: /health');
      });

      // Handle graceful shutdown
      process.on('SIGINT', () => {
        console.error('Received SIGINT, shutting down gracefully...');
        httpServer.close(() => {
          console.error('HTTP server closed');
          process.exit(0);
        });
      });

      process.on('SIGTERM', () => {
        console.error('Received SIGTERM, shutting down gracefully...');
        httpServer.close(() => {
          console.error('HTTP server closed');
          process.exit(0);
        });
      });
    } else {
      // Stdio Transport (default)
      const server = createServer();
      const transport = new StdioServerTransport();
      await server.connect(transport);

      // Log startup message to stderr only
      console.error('BoondManager MCP Server running on stdio');

      // Handle graceful shutdown
      process.on('SIGINT', () => {
        console.error('Received SIGINT, shutting down gracefully...');
        process.exit(0);
      });

      process.on('SIGTERM', () => {
        console.error('Received SIGTERM, shutting down gracefully...');
        process.exit(0);
      });
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`Fatal error: ${errorMessage}`);
    process.exit(1);
  }
}

// Run the server
main().catch(error => {
  const errorMessage = error instanceof Error ? error.message : String(error);
  console.error(`Uncaught error: ${errorMessage}`);
  process.exit(1);
});
