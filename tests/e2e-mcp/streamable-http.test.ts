import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, expect, test } from 'vitest';

const clientKey = 'test-mcp-client-key';
const signingKey = 'innoops-test-signing-key-for-fixtures';
const origins = 'https://approved.example';
let fakeBoond: Server;
let processHandle: ChildProcess;
let origin: string;
let upstreamStatus = 200;
const calls: string[] = [];

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

beforeAll(async () => {
  fakeBoond = createServer((request, response) => {
    const route = request.method + ' ' + request.url;
    calls.push(route);
    if (route === 'DELETE /candidates/123') {
      response.writeHead(204).end();
      return;
    }
    if (route === 'GET /application/current-user') {
      response.writeHead(upstreamStatus, { 'content-type': 'application/json' })
        .end(JSON.stringify({ data: { id: '7', attributes: { firstName: 'Test', lastName: 'Account' } } }));
      return;
    }
    if (route === 'POST /candidates') {
      request.resume();
      response.writeHead(201, { 'content-type': 'application/json' })
        .end(JSON.stringify({ data: { id: '123', attributes: { firstName: 'Test', lastName: 'Candidate' } } }));
      return;
    }
    response.writeHead(404).end();
  });
  const boondPort = await listen(fakeBoond);
  const socket = createServer();
  const port = await listen(socket);
  await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  origin = 'http://127.0.0.1:' + port;
  const runtime = process.env.BOOND_MCP_TEST_EXECUTABLE ?? process.execPath;
  processHandle = spawn(runtime, ['build/index.js'], {
    env: {
      ...process.env, TRANSPORT_TYPE: 'streamable-http', PORT: String(port),
      MCP_API_KEY: clientKey, MCP_ALLOWED_ORIGINS: origins, MCP_INNOOPS_SIGNING_KEY: signingKey,
      BOOND_API_TOKEN: 'fake-boond-token', BOOND_API_URL: 'http://127.0.0.1:' + boondPort,
      BOOND_CLIENT_TOKEN: '', BOOND_CLIENT_KEY: '', BOOND_USER_TOKEN: '',
    },
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 80; attempt++) {
    if (processHandle.exitCode !== null) throw new Error('Boond MCP stopped during startup');
    const response = await fetch(origin + '/health').catch(() => null);
    if (response?.ok) return;
    await delay(50);
  }
  throw new Error('MCP process did not start');
});

afterAll(async () => {
  if (processHandle && processHandle.exitCode === null && processHandle.signalCode === null) {
    const ended = once(processHandle, 'exit');
    processHandle.kill('SIGTERM');
    await ended;
  }
  if (fakeBoond) await new Promise<void>(resolve => fakeBoond.close(() => resolve()));
});

test('approved MCP clients can initialize, list the repository tools and call Boond', async () => {
  const client = new Client({ name: 'team-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(origin + '/mcp/stream'), {
    requestInit: { headers: { 'x-api-key': clientKey, origin: origins } },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThanOrEqual(121);
    expect(new Set(tools.map(tool => tool.name)).size).toBe(tools.length);
    expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'boond_current_user_get', 'boond_candidates_create', 'boond_candidates_delete',
    ]));
    for (const [name, args] of [
      ['boond_current_user_get', {}],
      ['boond_candidates_create', { firstName: 'Test', lastName: 'Candidate', email: 'test@example.test', dryRun: false }],
      ['boond_candidates_delete', { id: '123', dryRun: false }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
    }
    expect(calls).toEqual([
      'GET /application/current-user', 'POST /candidates', 'DELETE /candidates/123',
    ]);
  } finally {
    await client.close();
  }
});

test('checks authenticate, reject unapproved origins, and redact upstream data', async () => {
  expect((await fetch(origin + '/mcp/stream')).status).toBe(401);
  expect((await fetch(origin + '/mcp/stream', {
    headers: { 'x-api-key': clientKey, origin: 'https://other.example' },
  })).status).toBe(403);
  expect((await fetch(origin + '/health/boond')).status).toBe(401);
  const headers = { 'x-api-key': clientKey };
  const connected = await fetch(origin + '/health/boond', { headers });
  expect(await connected.json()).toEqual({ status: 'connected' });
  upstreamStatus = 401;
  const failed = await fetch(origin + '/health/boond', { headers });
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ status: 'unavailable' });
  expect((await fetch(origin + '/mcp/http', { method: 'POST', headers })).status).toBe(404);
});

test('issued InnoOps keys open Streamable HTTP and expire or fail on tampering', async () => {
  const sign = (expires: number) => {
    const payload = `innoops_bm1.${expires}.${'a'.repeat(32)}`;
    return `${payload}.${createHmac('sha256', signingKey).update(payload).digest('base64url')}`;
  };
  const now = Math.floor(Date.now() / 1000);
  const key = sign(now + 300);
  const client = new Client({ name: 'innoops-key-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(origin + '/mcp/stream'), {
    requestInit: { headers: { 'x-api-key': key } },
  });
  try {
    await client.connect(transport);
    expect((await client.listTools()).tools.length).toBeGreaterThanOrEqual(121);
  } finally {
    await client.close();
  }
  const tampered = (key[0] === 'i' ? 'x' : 'i') + key.slice(1);
  const invalidSignature = key.slice(0, -2) + (key.at(-2) === 'a' ? 'b' : 'a') + key.at(-1);
  for (const invalid of [tampered, invalidSignature, sign(now - 1), sign(now + 8 * 86400)]) {
    expect((await fetch(origin + '/mcp/stream', { headers: { 'x-api-key': invalid } })).status).toBe(401);
  }
  expect((await fetch(origin + '/health/boond', { headers: { 'x-api-key': key } })).status).toBe(401);
});
