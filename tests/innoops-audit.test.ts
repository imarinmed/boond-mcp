import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { expect, test, vi } from 'vitest';
import { observeBoondToolCall, type BoondAuditSink } from '../src/innoops-audit.js';

test('records the outcomes of batched calls without persisting MCP request or result contents', async () => {
  const send = vi.fn(async () => {});
  const transport = { send } as unknown as StreamableHTTPServerTransport;
  const deliver = vi.fn<BoondAuditSink>(async () => {});
  const requests = [
    { id: 1, method: 'tools/call', params: { name: 'boond_projects_get', arguments: { id: 'private-record' } } },
    { id: 2, method: 'tools/call', params: { name: 'boond_current_user_get' } },
    { id: 3, method: 'tools/call', params: { name: 'untrusted-text' } },
    { id: 4, method: 'tools/list' },
  ];
  const tools = new Map([['boond_projects_get', 'read'], ['boond_current_user_get', 'read']] as const);
  const finish = observeBoondToolCall(transport, requests, tools, 'fake-key-digest', deliver);
  await transport.send({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'private-business-data' }] } });
  await transport.send({ jsonrpc: '2.0', id: 2, result: { isError: true } });
  await transport.send({ jsonrpc: '2.0', id: 3, result: { isError: true } });
  await transport.send({ jsonrpc: '2.0', id: 4, result: { tools: [] } });
  await finish?.('rejected');
  expect(send).toHaveBeenCalledTimes(4);
  expect(deliver.mock.calls.map(([event]) => [event.tool, event.operation, event.outcome])).toEqual([
    ['boond_projects_get', 'read', 'success'],
    ['boond_current_user_get', 'read', 'error'],
    ['unknown_tool', 'other', 'rejected'],
  ]);
  const audit = JSON.stringify(deliver.mock.calls);
  expect(audit).not.toMatch(/private-record|private-business-data|untrusted-text/);
});
