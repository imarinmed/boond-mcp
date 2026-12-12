import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { billingIndicators } from '../../src/api/invoice-data.js';

const clientKey = 'test-mcp-client-key';
const signingKey = 'innoops-test-signing-key-for-fixtures';
const compensationKey = 'private-test-payroll-client-key-only';
const origins = 'https://approved.example';
let fakeBoond: Server;
let processHandle: ChildProcess;
let origin: string;
let upstreamStatus = 200;
const calls: string[] = [];
const period = { startDate: '2026-04-01', endDate: '2026-04-30' };
const fixtureRows = {
  '/candidates': { id: '11', attributes: { first_name: 'Sample', last_name: 'Candidate' } },
  '/companies': { id: '22', attributes: { name: 'Sample Company' } },
  '/resources': { id: '42', attributes: { firstName: 'Sample', lastName: 'Manager' } },
  '/projects': { id: '33', attributes: { title: 'Sample Project' } },
  '/agencies': { id: '44', attributes: { name: 'Sample Agency' } },
  '/documents': { id: '55', attributes: { name: 'Sample Document' } },
  '/times-reports': { id: '66', attributes: { date: '2026-04-10', hours: 8 } },
  '/invoices': { id: '77', attributes: { reference: 'TEST-2026', date: '2026-04-10', turnoverInvoicedExcludingTax: 0 } },
  '/actions': { id: '88', attributes: { startDate: '2026-04-10', typeOf: 7 },
    relationships: { mainManager: { data: { id: '42', type: 'resource' } } } },
};
const dictionary = { action: { contact: [{ id: 7, value: 'Prospection Meeting (PM)' }] } };
let currentUserFixture: object | undefined;
let emptyCompanies = false;

function respondToReadFixture(requestUrl: string, response: ServerResponse) {
  const { pathname, searchParams } = new URL(requestUrl, 'http://fixture.test');
  function send(body: unknown, status = 200) {
    response.writeHead(status, { 'content-type': 'application/vnd.api+json' }).end(JSON.stringify(body));
    return true;
  }
  if (pathname === '/resources/42/administrative') return send({
    data: { id: '42', relationships: { contracts: { data: [
      { id: '81', type: 'contract' }, { id: '82', type: 'contract' },
    ] } } },
    included: [
      { id: '81', type: 'contract', attributes: { monthlySalary: 2300, startDate: '2026-03-01', iban: 'fixture-private' } },
      { id: '82', type: 'contract', attributes: { monthlySalary: 0 } },
      { id: 'other', type: 'contract', attributes: { monthlySalary: 9000 } },
    ],
  });
  if (pathname === '/documents/viewer') {
    return send({ data: [fixtureRows['/documents']] });
  }
  if (pathname === '/resources' && searchParams.has('perimeterAgencies[]')) return send({
    meta: { totals: { rows: 1 } }, data: [{ ...fixtureRows['/resources'],
      relationships: { agency: { data: { id: '44', type: 'agency' } } } }],
  });
  if (pathname === '/banking-accounts') return send({ data: [
    { id: '90', attributes: { amount: '12345', currency: 'Operating account', accountNumber: 'private-test-number' } },
    { id: '91', attributes: { name: 'Euro account', currency: 'EUR', balance: 0, balanceDate: '2026-04-30' } },
  ] });
  if (pathname === '/banking-transactions') return send({
    meta: { totals: { rows: 1 } }, data: [{
      id: '92', attributes: { date: '2026-04-30T12:00:00+0200', amount: 125, currency: 0, totalAmountToReconcile: 0 },
      relationships: { account: { data: { id: '91', type: 'bankingaccount' } } },
    }],
  });
  if (pathname === '/resources/42/absences-accounts') return send({ data: [{
    id: '93', attributes: { year: 2026, period: 'JanuaryToDecember',
      workUnitType: { name: 'Holiday' }, amountAcquired: 22, amountAcquiredUsed: 20,
      deltaAcquiredUsed: 2, deltaAcquiredAsked: 0, isQuotaExists: true, comments: 'private-fixture' },
  }] });
  if (pathname === '/times-reports' && searchParams.get('startMonth') === '2026-04') return send({
    meta: { totals: { rows: 1 } }, data: [{ id: '67', attributes: { term: '2026-04' } }],
  });
  if (pathname === '/times-reports/67') return send({ data: { id: '67',
    attributes: { term: '2026-04', regularTimes: [{ startDate: '2026-04-10', duration: .5 }, { duration: .25 }] },
  } });
  if (pathname === '/application/dictionary') return send({ data: { setting: dictionary } });
  if (pathname === '/application/settings') return send({ data: { setting: { timezone: 'UTC' } } });
  if (pathname === '/reporting-synthesis') {
    const dates = { startDate: searchParams.get('startDate'), endDate: searchParams.get('endDate') };
    return send({
      meta: { dates },
      data: Object.values(billingIndicators).map((reference, idx) => ({
        attributes: { ...dates, value: idx === 0 ? 1250 : 0, scorecard: { reference, category: 'globalSynthesis' } },
      })),
    });
  }
  const row = fixtureRows[pathname as keyof typeof fixtureRows];
  if (!row) return false;
  const query = searchParams.get('keywords') ?? searchParams.get('query');
  if (query === 'blocked' || (query === 'mixed' && pathname === '/candidates')) {
    return send({ errors: [{ detail: 'fixture provider detail' }] }, 403);
  }
  if (query === 'malformed') return send({ data: null, meta: { totals: { rows: 4 } } });
  if (query === 'malformed-json') {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{');
    return true;
  }
  if (query === 'missing-id') return send({ data: [{ attributes: row.attributes }] });
  if (query === 'missing' || (pathname === '/companies' && emptyCompanies)) {
    return send({ meta: { totals: { rows: 0 } }, data: [] });
  }
  if (query === 'inconsistent') return send({ meta: { totals: { rows: 4 } }, data: [] });
  if (pathname === '/documents') return send({ data: [row] });
  if (pathname === '/actions') {
    return send({ meta: { totals: { rows: 6 } }, data: [{
      ...fixtureRows['/actions'],
      attributes: { ...fixtureRows['/actions'].attributes,
        startDate: searchParams.get('startDate') ?? '2026-04-10' },
    }] });
  }
  const rows = Number(searchParams.get('page')) === 2 ? 3 : 1;
  return send({ meta: { totals: { rows } }, data: [row] });
}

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
        .end(JSON.stringify(currentUserFixture ?? { data: { id: '7', attributes: { firstName: 'Test', lastName: 'Account' } } }));
      return;
    }
    if (route === 'POST /candidates') {
      request.resume();
      response.writeHead(201, { 'content-type': 'application/json' })
        .end(JSON.stringify({ data: { id: '123', attributes: { firstName: 'Test', lastName: 'Candidate' } } }));
      return;
    }
    if (request.method === 'GET' && request.url && respondToReadFixture(request.url, response)) return;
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
      PATH: process.env.PATH, TRANSPORT_TYPE: 'streamable-http', PORT: String(port), BOOND_API_CACHE_READS: 'false', MCP_RATE_LIMIT_ENABLED: 'false',
      MCP_API_KEY: clientKey, BOOND_MCP_COMPENSATION_KEY: compensationKey, MCP_ALLOWED_ORIGINS: origins, MCP_INNOOPS_SIGNING_KEY: signingKey,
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
    expect(calls.slice(-3)).toEqual([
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
  upstreamStatus = 200;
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

async function withIssuedClient(run: (client: Client) => Promise<void>, key = fixtureKey()) {
  const client = new Client({ name: 'response-contract', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(origin + '/mcp/stream'), {
    requestInit: { headers: { 'x-api-key': key } },
  });
  try {
    await client.connect(transport);
    await run(client);
  } finally {
    await client.close();
  }
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>) {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n');
}

test.each([
  ['boond_candidates_search', 'Sample Candidate', 'ID: 11'],
  ['boond_companies_search', 'Sample Company', 'ID: 22'],
  ['boond_resources_search', 'Sample Manager', 'ID: 42'],
  ['boond_projects_search', 'Sample Project', 'ID: 33'],
  ['boond_agencies_search', 'Sample Agency', 'ID: 44'],
  ['boond_documents_search', 'Sample Document', 'ID: 55'],
  ['boond_timereports_search', 'Hours: 8', 'ID: 66'],
  ['boond_invoices_search', 'TEST-2026', 'Invoiced excluding tax: 0'],
  ['boond_settings_search', 'Setting groups', 'timezone'],
])('%s returns useful records over hosted MCP', async (name, first, second) => {
  await withIssuedClient(async client => {
    const result = await client.callTool({ name,
      arguments: name === 'boond_settings_search' ? {} : { page: 1, limit: 1 } });
    expect(result.isError).not.toBe(true);
    expect(textOf(result)).toContain(first);
    expect(textOf(result)).toContain(second);
    expect(textOf(result)).not.toMatch(/\bundefined\b/);
  });
});

test('actions return a verified total, and billing preserves zero and nonzero amounts', async () => {
  await withIssuedClient(async client => {
    const count = await client.callTool({ name: 'boond_actions_search', arguments: {
      ...period, managerId: '42', actionTypeName: 'Prospection Meeting', countOnly: true,
    } });
    expect(count.isError).not.toBe(true);
    expect(count.structuredContent).toEqual({ total: 6 });
    expect(textOf(count)).toContain('6 matching action');
    const actions = await client.callTool({ name: 'boond_actions_search', arguments: { page: 1, limit: 1 } });
    expect(actions.structuredContent).toMatchObject({
      total: 6, hasMore: true, actions: [{ id: '88', managerId: '42', actionTypeId: 7 }],
    });
    const report = await client.callTool({ name: 'boond_billing_report', arguments: period });
    expect(report.isError).not.toBe(true);
    expect(report.structuredContent).toMatchObject({ ...period, basis: 'invoiceDate',
      overall: { invoicedTurnover: 1250, grossContributiveMargin: 0 } });
    expect(textOf(report)).toContain('invoiced margin 0');
  });
});

test('reports the requested page with the original page size on a short final page', async () => {
  await withIssuedClient(async client => {
    const result = await client.callTool({ name: 'boond_companies_search', arguments: { page: 2, limit: 2 } });
    expect(result.isError).not.toBe(true);
    expect(textOf(result)).toContain('Page 2/2 of 3 total');
  });
});

test.each([
  ['missing', false, /No companies found/],
  ['blocked', true, /insufficient permissions/],
  ['malformed', true, /invalid resource document/],
  ['malformed-json', true, /invalid JSON/],
  ['missing-id', true, /list record without an ID/],
  ['inconsistent', true, /inconsistent list pagination/],
])('distinguishes a %s provider response from usable records', async (query, isError, message) => {
  await withIssuedClient(async client => {
    const result = await client.callTool({ name: 'boond_companies_search', arguments: { query, limit: 1 } });
    expect(result.isError === true).toBe(isError);
    expect(textOf(result)).toMatch(message);
  });
});

test('current-user output accepts login-only profiles, while an empty profile fails MCP and health', async () => {
  try {
    await withIssuedClient(async client => {
      currentUserFixture = { data: { id: '7', attributes: { login: 'sample@example.test' } } };
      const profile = await client.callTool({ name: 'boond_current_user_get', arguments: {} });
      expect(profile.isError).not.toBe(true);
      expect(textOf(profile)).toContain('Current User: sample@example.test');
      expect(textOf(profile)).not.toContain('undefined');

      currentUserFixture = { data: null };
      const invalid = await client.callTool({ name: 'boond_current_user_get', arguments: {} });
      expect(invalid.isError).toBe(true);
      const health = await fetch(origin + '/health/boond', { headers: { 'x-api-key': clientKey } });
      expect(health.status).toBe(503);
      expect(await health.json()).toEqual({ status: 'unavailable' });
    });
  } finally {
    currentUserFixture = undefined;
  }
});

test.each([
  ['blocked', true, /Search failed for candidates, companies/],
  ['missing', false, /No results found/],
  ['mixed', false, /Sample Company[\s\S]*Search failed for candidates/],
])('full-text reports %s searches accurately', async (query, isError, message) => {
  await withIssuedClient(async client => {
    const result = await client.callTool({ name: 'boond_fulltext_search',
      arguments: { query, entities: ['candidates', 'companies'], page: 2, limit: 2 } });
    expect(result.isError === true).toBe(isError);
    expect(textOf(result)).toMatch(message);
    expect(textOf(result)).not.toContain('fixture provider detail');
    if (query === 'mixed') {
      expect(result.structuredContent).toMatchObject({
        page: 2,
        groups: [{ entity: 'companies', items: [{ id: '22', name: 'Sample Company' }] }],
        failures: [{ entity: 'candidates', reason: 'permission_denied' }],
      });
      expect(calls.at(-1)).toContain('page=2&limit=2');
    }
  });
});

function fixtureKey() {
  const payload = `innoops_bm1.${Math.floor(Date.now() / 1000) + 300}.${'a'.repeat(32)}`;
  return `${payload}.${createHmac('sha256', signingKey).update(payload).digest('base64url')}`;
}

test('hosted checker validates both response channels and keeps results and credentials out of its report', async () => {
  const run = promisify(execFile);
  const env = { PATH: process.env.PATH, BOOND_MCP_ENDPOINT: origin + '/mcp/stream',
    BOOND_MCP_API_KEY: fixtureKey(), BOOND_MCP_KNOWN_RESOURCE_QUERY: 'Sample Manager',
    BOOND_MCP_KNOWN_RESOURCE_ID: '42' };
  const args = ['scripts/check-hosted-responses.mjs'];
  const { stdout, stderr } = await run(process.execPath, args, { env }).catch(error => {
    throw new Error(String(error.stdout) + String(error.stderr));
  });
  expect(stdout).toContain('boond_billing_report  PASS');
  expect(stdout).toContain('boond_fulltext_search  PASS');
  expect(stdout).toContain('0 failed, 0 inconclusive');
  expect(stdout).not.toMatch(/Sample Company|Test Account|TEST-2026|innoops_bm1/);
  expect(stderr).toBe('');
  await expect(run(process.execPath, args, {
    env: { ...env, BOOND_MCP_API_KEY: 'rejected-fixture-key' },
  })).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('MCP key rejected') });
});

test('hosted checker leaves an empty dataset inconclusive while a wrong known result fails', async () => {
  const run = promisify(execFile);
  const env = { PATH: process.env.PATH, BOOND_MCP_ENDPOINT: origin + '/mcp/stream',
    BOOND_MCP_API_KEY: fixtureKey() };
  const args = ['scripts/check-hosted-responses.mjs'];
  try {
    emptyCompanies = true;
    await expect(run(process.execPath, args, { env }))
      .rejects.toMatchObject({ code: 2, stdout: expect.stringContaining('boond_companies_search  EMPTY') });
    await expect(run(process.execPath, args, {
      env: { ...env, BOOND_MCP_KNOWN_RESOURCE_QUERY: 'Sample Manager', BOOND_MCP_KNOWN_RESOURCE_ID: '99' },
    })).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('boond_fulltext_search  FAIL') });
  } finally {
    emptyCompanies = false;
  }
});


test('issued keys cannot read compensation or leave balances and the dedicated key exposes only those tools', async () => {
  await withIssuedClient(async client => {
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    expect(tools).not.toContain('boond_resource_compensation_get');
    expect(tools).not.toContain('boond_absence_balances_get');
    const before = calls.length;
    const usage = await client.callTool({ name: 'boond_api_usage_get', arguments: {} });
    expect(usage.isError, textOf(usage)).not.toBe(true);
    expect(usage.structuredContent).toMatchObject({ monthlyBudget: null });
    expect(calls).toHaveLength(before);
    const docs = await client.callTool({ name: 'boond_documents_viewer_get', arguments: { ids: ['55', '56', '55'] } });
    expect(docs.isError).not.toBe(true);
    expect(docs.structuredContent).toMatchObject({ documents: [{ id: '55' }], missingIds: ['56'] });
    expect(calls.at(-1)).toContain('documents%5B%5D=55&documents%5B%5D=56');
  });

  const client = new Client({ name: 'payroll-test', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp/stream'), {
      requestInit: { headers: { 'x-api-key': compensationKey } },
    }));
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual([
      'boond_resource_compensation_get', 'boond_absence_balances_get',
    ]);
    const result = await client.callTool({ name: 'boond_resource_compensation_get', arguments: { resourceId: '42' } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ resourceId: '42', contracts: [
      { id: '81', startDate: '2026-03-01', endDate: null, monthlySalary: 2300 },
      { id: '82', startDate: null, endDate: null, monthlySalary: 0 },
    ] });
    expect(JSON.stringify(result)).not.toContain('fixture-private');
  } finally {
    await client.close();
  }
});


test('bank reads preserve dated zero balances and reject a misleading account label', async () => {
  await withIssuedClient(async client => {
    const accounts = await client.callTool({ name: 'boond_banking_accounts_search', arguments: {} });
    expect(accounts.isError).not.toBe(true);
    expect(accounts.structuredContent).toEqual({ accounts: [
      { id: '90', name: '12345', reportedBalance: null, currency: null, balanceAsOf: null },
      { id: '91', name: 'Euro account', reportedBalance: 0, currency: 'EUR', balanceAsOf: '2026-04-30' },
    ] });
    expect(JSON.stringify(accounts)).not.toContain('private-test-number');
    const transactions = await client.callTool({ name: 'boond_banking_transactions_search',
      arguments: { accountId: '91', page: 1, limit: 1 } });
    expect(transactions.structuredContent).toMatchObject({
      transactions: [{ id: '92', accountId: '91', date: '2026-04-30T12:00:00+0200', amountToReconcile: 0 }],
      pagination: { page: 1, limit: 1, total: 1 },
    });
    expect(calls.at(-1)).toContain('/banking-transactions?bankingAccounts%5B%5D=91');
    const wrong = await client.callTool({ name: 'boond_banking_transactions_search', arguments: { accountId: '90', limit: 1 } });
    expect(wrong.isError).toBe(true);
  });
});

test('leave and timesheets preserve provider units, scope and zero', async () => {
  await withIssuedClient(async client => {
    const balances = await client.callTool({ name: 'boond_absence_balances_get', arguments: { resourceId: '42' } });
    expect(balances.structuredContent).toMatchObject({ resourceId: '42', balances: [
      { id: '93', type: 'Holiday', period: 'JanuaryToDecember', remainingAfterUsed: 2, remainingAfterAsked: 0, quotaExists: true },
    ] });
    expect(JSON.stringify(balances)).not.toContain('private-fixture');
  }, compensationKey);
  await withIssuedClient(async client => {
    const result = await client.callTool({ name: 'boond_timereports_search', arguments: {
      startMonth: '2026-04', endMonth: '2026-04', limit: 1,
    } });
    expect(result.structuredContent).toMatchObject({ reports: [{ term: '2026-04', regularDays: .75 }] });
    expect(textOf(result)).toContain('Regular days: 0.75');
    expect(textOf(result)).not.toContain('Hours: 0.75');
  });
});


test('a Madrid agency query only returns a complete page with explicit matching agency relationships', async () => {
  await withIssuedClient(async client => {
    const roster = await client.callTool({ name: 'boond_resources_search', arguments: { agencyId: '44', limit: 1 } });
    expect(roster.structuredContent).toMatchObject({
      resources: [{ id: '42', agencyId: '44' }], pagination: { page: 1, limit: 1, total: 1 },
    });
    const wrong = await client.callTool({ name: 'boond_resources_search', arguments: { agencyId: '45', limit: 1 } });
    expect(wrong.isError).toBe(true);
    expect(textOf(wrong)).toContain('did not confirm the requested resource agency');
  });
});
