import { createHmac, randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isJSONRPCError, isJSONRPCResponse } from '@modelcontextprotocol/sdk/types.js';

type Operation = 'read' | 'write' | 'other';
type Outcome = 'success' | 'error' | 'rejected';
type AuditEvent = {
  id: string;
  at: number;
  keyDigest: string | null;
  tool: string;
  operation: Operation;
  outcome: Outcome;
  durationMs: number;
};

export type BoondAuditSink = (event: AuditEvent) => Promise<void>;

export function createBoondAuditSink(address?: string, secret?: string): BoondAuditSink | undefined {
  if (!address || !secret || secret.length < 32) return undefined;
  const endpoint = new URL(address);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw new Error('Invalid InnoOps audit endpoint.');
  return async event => {
    const body = JSON.stringify(event);
    const signature = createHmac('sha256', secret).update('innoops:boond-audit:v1\n' + body).digest('hex');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(1500),
          headers: { 'content-type': 'application/json', 'x-innoops-audit-signature': signature },
          body,
        });
        if (response.status === 204) return;
        await response.body?.cancel();
        if (response.status < 500 && response.status !== 429) break;
      } catch {
        // Retry delivery only. The MCP operation has already completed.
      }
    }
    console.error('InnoOps audit delivery failed.');
  };
}

export function collectBoondAuditTools(server: McpServer, tools: Map<string, Operation>) {
  const register = server.registerTool.bind(server);
  server.registerTool = ((name, config, callback) => {
    if (/^boond_[a-z0-9_]{1,73}$/.test(name)) {
      const readOnly = config.annotations?.readOnlyHint;
      tools.set(name, readOnly === true ? 'read' : readOnly === false ? 'write' : 'other');
    }
    return register(name, config, callback);
  }) as McpServer['registerTool'];
}

export type BoondAuditTools = Map<string, Operation>;

export function observeBoondToolCall(
  transport: StreamableHTTPServerTransport, body: unknown, tools: BoondAuditTools,
  keyDigest: string | null, deliver: BoondAuditSink,
) {
  const calls = new Map<string | number, { tool: string; operation?: Operation }>();
  for (const entry of Array.isArray(body) ? body as unknown[] : [body]) {
    if (!entry || typeof entry !== 'object') continue;
    const { method, id, params } = entry as { method?: unknown; id?: unknown; params?: { name?: unknown } };
    if (method !== 'tools/call' || (typeof id !== 'number' && typeof id !== 'string')) continue;
    const requested = typeof params?.name === 'string' ? params.name : '';
    const operation = tools.get(requested);
    calls.set(id, operation ? { tool: requested, operation } : { tool: 'unknown_tool' });
  }
  if (!calls.size) return;
  const started = performance.now();
  const record = async (id: string | number, outcome: Outcome) => {
    const call = calls.get(id);
    if (!call) return;
    calls.delete(id);
    await deliver({
      id: randomUUID(), at: Date.now(), keyDigest, tool: call.tool, operation: call.operation ?? 'other',
      outcome: call.operation ? outcome : 'rejected',
      durationMs: Math.min(600_000, Math.max(0, Math.round(performance.now() - started))),
    }).catch(() => console.error('InnoOps audit delivery failed.'));
  };
  const send = transport.send.bind(transport);
  transport.send = async (message, options) => {
    if (isJSONRPCResponse(message)) {
      const result = message.result as { isError?: boolean };
      await record(message.id, result.isError ? 'error' : 'success');
    } else if (isJSONRPCError(message) && message.id != null) {
      await record(message.id, message.error.code === -32602 ? 'rejected' : 'error');
    }
    await send(message, options);
  };
  return (outcome: Outcome) => Promise.all([...calls.keys()].map(id => record(id, outcome)));
}
