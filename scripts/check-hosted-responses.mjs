import { createManagementReader, managementQuestions, reportingPeriods } from './management-questions.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const key = process.env.BOOND_MCP_API_KEY;
const knownQuery = process.env.BOOND_MCP_KNOWN_RESOURCE_QUERY?.trim();
const knownId = process.env.BOOND_MCP_KNOWN_RESOURCE_ID?.trim();
const endpoint = URL.canParse(process.env.BOOND_MCP_ENDPOINT ?? '')
  ? new URL(process.env.BOOND_MCP_ENDPOINT)
  : process.env.BOOND_MCP_ENDPOINT ? null
    : new URL('https://innoit-boond-mcp.onrender.com/mcp/stream');
const local = endpoint?.protocol === 'http:' && endpoint.hostname === '127.0.0.1';
if (!key || !endpoint || !(local || endpoint.protocol === 'https:') ||
    endpoint.pathname !== '/mcp/stream' || endpoint.username || endpoint.password ||
    endpoint.search || endpoint.hash) {
  console.error('Set BOOND_MCP_API_KEY and use an HTTPS /mcp/stream endpoint (HTTP is supported for localhost fixtures).');
  process.exit(2);
}

if (Boolean(knownQuery) !== Boolean(knownId)) {
  console.error('For a known resource check, set both BOOND_MCP_KNOWN_RESOURCE_QUERY and BOOND_MCP_KNOWN_RESOURCE_ID.');
  process.exit(2);
}

const calendarMonth = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit',
}).format();
const [year, month] = calendarMonth.split('-').map(Number);
const startDate = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10);
const endDate = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);

const pass = 'PASS';
const empty = 'EMPTY (no usable records observed)';
const invalid = 'FAIL (unexpected response content)';
const integer = value => Number.isSafeInteger(value) && value >= 0;
const record = value => typeof value === 'string' && value.trim().length > 0;
const hasId = /\bID:\s+(?!undefined\b|null\b)\S+/i;
const explicitEmpty = /^No (candidates|resources|companies|projects|agencies|documents|time reports) found\.$/;
const page = { page: 1, limit: 1 };

const businessChecks = process.argv.includes('--business');
const managementChecks = process.argv.includes('--management');
const contractIdPattern = /^\s*📋 Contract ID: (\S+)/gm;
const resourceIdPattern = /\(ID: (\S+)\)/g;
const salaryPattern = /^(?:Gross annual salary|Annual base salary|Annual salary):[ \t]*(?:[€$£][ \t]*)?\d/im;
const officePattern = /^(?:Office|City|Agency):\s*Madrid\s*$/im;

const checks = [
  ['boond_current_user_get', {}, text =>
    hasId.test(text) && /Current User: (?!undefined|null)\S+/.test(text) ? pass : invalid],
  ...['candidates', 'resources', 'companies', 'projects', 'agencies', 'documents', 'timereports']
    .map(entity => [`boond_${entity}_search`, page, text =>
      hasId.test(text) && !/\bundefined\b/.test(text) ? pass : explicitEmpty.test(text) ? empty : invalid]),
  ['boond_settings_search', {}, text => /^Setting groups: \S/.test(text) ? pass : invalid],
  ['boond_dictionary_get', {}, (text, data) =>
    /^Dictionary categories: \S/.test(text) && Array.isArray(data?.categories) &&
    data.categories.length > 0 && data.categories.every(record) ? pass : invalid],
  ['boond_actions_search', { countOnly: true, startDate, endDate }, (text, data) =>
    integer(data?.total) && text.includes(`reports ${data.total} matching action`) ? pass : invalid],
  ['boond_invoices_search', page, (text, data) => {
    const total = data?.pagination?.total;
    if (!integer(total) || data.pagination.page !== 1 || data.pagination.limit !== 1 ||
        !Array.isArray(data.invoices) || data.invoices.length !== Math.min(total, 1) ||
        !text.startsWith(`${total} matching invoices`)) return invalid;
    if (total === 0) return empty;
    const invoice = data.invoices[0];
    return record(invoice?.id) && record(invoice.issuedAt) && Number.isFinite(invoice.totalExcludingTax)
      ? pass : invalid;
  }],
  ['boond_billing_report', { startDate, endDate }, (text, data) => {
    const { invoicedTurnover, grossContributiveMargin } = data?.overall ?? {};
    if (data?.basis !== 'invoiceDate' || data.startDate !== startDate || data.endDate !== endDate ||
        !text.includes(startDate) || !text.includes(endDate) ||
        ![invoicedTurnover, grossContributiveMargin].every(value => value === null || Number.isFinite(value))) {
      return invalid;
    }
    return invoicedTurnover === null || grossContributiveMargin === null ? empty : pass;
  }],
];

if (businessChecks) {
  checks.push(['boond_contracts_search', page, text => {
    const ids = [...text.matchAll(contractIdPattern)];
    if (ids.length > page.limit) return 'FAIL (Boond ignored the requested page size)';
    return ids.length === 1 ? pass : /^No contracts found\.$/.test(text) ? empty : invalid;
  }]);
}

function toolError(text) {
  if (/authenticat|invalid api credentials/i.test(text)) return 'FAIL (upstream authentication)';
  if (/cloudflare|upstream block/i.test(text)) return 'FAIL (upstream access blocked)';
  if (/forbidden|insufficient permissions/i.test(text)) return 'FAIL (upstream permissions)';
  if (/no compatible documents search endpoint|document search validation failed/i.test(text)) {
    return 'FAIL (Boond document search endpoint unavailable)';
  }
  if (/validation|invalid arguments/i.test(text)) return 'FAIL (tool validation)';
  return 'FAIL (tool error)';
}

if (knownQuery && knownId) {
  checks.push(['boond_fulltext_search', { query: knownQuery, entities: ['resources'], limit: 5 },
    (text, data) => {
      const group = Array.isArray(data?.groups) && data.groups.find(row => row?.entity === 'resources');
      return Array.isArray(data?.failures) && data.failures.length === 0 &&
        Array.isArray(group?.items) && group.items.some(row => row?.id === knownId) &&
        text.includes(`(ID: ${knownId})`) ? pass : invalid;
    }]);
}

const timeout = 20_000;
const transport = new StreamableHTTPClientTransport(endpoint, {
  requestInit: { headers: { 'x-api-key': key } },
  fetch: (input, init) => fetch(input, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(init?.signal ? [init.signal] : [])]),
  }),
});
const client = new Client({ name: 'boond-response-checks', version: '1.0.0' });
let failed = 0;
let inconclusive = 0;
function report(name, status) {
  if (status.startsWith('FAIL')) failed++;
  if (status === empty) inconclusive++;
  console.log(`${name}  ${status}`);
}

let stage = 'initialize';
try {
  await client.connect(transport, { timeout });
  report(stage, pass);
  stage = 'tools/list';
  const catalog = new Map();
  const cursors = new Set();
  let cursor;
  do {
    const result = await client.listTools(cursor ? { cursor } : undefined, { timeout });
    for (const tool of result.tools) {
      if (catalog.has(tool.name)) throw new Error('Duplicate tool name');
      catalog.set(tool.name, tool);
    }
    cursor = result.nextCursor;
    if (cursors.has(cursor) || cursors.size >= 20) throw new Error('Unexpected catalog pagination');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  report(stage, pass);

  if (managementChecks) {
    const ids = value => {
      const trimmed = value?.trim();
      if (trimmed && !/^[1-9]\d*$/.test(trimmed)) throw new Error('Invalid management fixture ID');
      return trimmed;
    };
    const documents = [...new Set((process.env.BOOND_MCP_DOCUMENT_IDS ?? '').split(',').map(ids).filter(Boolean))];
    if (documents.length > 25) throw new Error('Invalid document fixture count');
    const limit = Number(process.env.BOOND_MCP_MAX_TOOL_CALLS ?? 14);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) throw new Error('Invalid management tool-call limit');
    let calls = 0;
    const reader = createManagementReader(async (name, args) => {
      const tool = catalog.get(name);
      if (tool?.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true)
        return { status: 'BLOCKED', detail: 'Read tool absent from this deployment or credential' };
      if (calls >= limit) return { status: 'BLOCKED', detail: 'Management tool-call ceiling reached' };
      calls++;
      try {
        return { result: await client.callTool({ name, arguments: args }, undefined, { timeout }) };
      } catch {
        return { status: 'FAIL', detail: 'MCP request or response protocol' };
      }
    });
    const period = reportingPeriods();
    console.log(`Management period ${period.latest.startDate} through ${period.latest.endDate}`);
    const statusCounts = new Map();
    const requested = process.argv.find(arg => arg.startsWith('--questions='))?.split('=')[1];
    const selected = requested === undefined ? null : new Set(requested.split(',').map(Number));
    if (selected && [...selected].some(id => !Number.isSafeInteger(id) || id < 1 || id > 20))
      throw new Error('Invalid management question selection');
    const questions = managementQuestions(reader, period, {
      agency: ids(process.env.BOOND_MCP_AGENCY_ID), madridAgency: ids(process.env.BOOND_MCP_MADRID_AGENCY_ID),
      account: ids(process.env.BOOND_MCP_BANK_ACCOUNT_ID), invoice: ids(process.env.BOOND_MCP_INVOICE_ID),
      manager: ids(process.env.BOOND_MCP_MANAGER_ID), leaveResource: ids(process.env.BOOND_MCP_LEAVE_RESOURCE_ID),
      payrollResource: ids(process.env.BOOND_MCP_PAYROLL_RESOURCE_ID), documents,
    });
    for (const question of questions.filter(question => !selected || selected.has(question.id))) {
      const { status, detail } = await question.run();
      statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);
      console.log(`${question.id}. ${question.role} — ${question.question}  ${status} (${detail})`);
    }
    console.log(`Management tool calls: ${calls}/${limit}. ${[...statusCounts].map(([status, total]) => `${status} ${total}`).join(', ')}.`);
    failed += statusCounts.get('FAIL') ?? 0;
    for (const status of ['GAP', 'EMPTY', 'BLOCKED']) inconclusive += statusCounts.get(status) ?? 0;
  }
  for (const [name, args, check] of managementChecks ? [] : checks) {

    const tool = catalog.get(name);
    if (!tool || tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true) {
      report(name, 'FAIL (missing tool or read-only annotation)');
      continue;
    }
    try {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout });
      const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim();
      report(name, result.isError ? toolError(text) : text ? check(text, result.structuredContent) : invalid);
    } catch {
      report(name, 'FAIL (MCP request or response protocol)');
    }
  }
  if (businessChecks && !managementChecks) {
    const readOnly = name => catalog.get(name)?.annotations?.readOnlyHint === true &&
      catalog.get(name)?.annotations?.destructiveHint !== true;
    const search = 'boond_resources_search';
    const detail = 'boond_resources_get';
    if (!readOnly(search) || !readOnly(detail)) {
      report('Madrid salary coverage', 'FAIL (resource tools unavailable)');
    } else {
      try {
        const searchFields = catalog.get(search).inputSchema.properties ?? {};
        const officeField = ['office', 'city'].find(field => searchFields[field]?.type === 'string');
        const filter = officeField ? { [officeField]: 'Madrid' } : { query: 'Madrid' };
        const sample = await client.callTool({ name: search, arguments: { ...filter, page: 1, limit: 25 } },
          undefined, { timeout });
        const text = sample.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
        const ids = [...new Set([...text.matchAll(resourceIdPattern)].map(match => match[1]))];
        if (sample.isError || ids.length === 0 || ids.length > 25) {
          report('Madrid salary coverage', 'FAIL (no bounded Madrid candidate sample)');
        } else {
          let readable = 0;
          let verifiedOffice = 0;
          let verifiedSalary = 0;
          for (const id of ids) {
            const profile = await client.callTool({ name: detail, arguments: { id } }, undefined, { timeout });
            const fields = profile.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
            if (profile.isError) continue;
            readable++;
            if (officePattern.test(fields)) verifiedOffice++;
            if (salaryPattern.test(fields)) verifiedSalary++;
          }
          const total = Number(text.match(/of (\d+) total\)/i)?.[1]);
          console.log(`Madrid sample  ${readable}/${ids.length} profiles readable, ${verifiedOffice} office fields, ${verifiedSalary} salary fields`);
          const status = !officeField ? 'FAIL (keyword search cannot verify a complete office roster)'
            : total !== ids.length ? 'FAIL (office roster exceeds or omits verified result count)'
            : verifiedOffice !== total ? 'FAIL (missing office confirmation)'
            : verifiedSalary !== total ? 'FAIL (missing annual salary fields)' : pass;
          report('Madrid salary coverage', status);
        }
      } catch {
        report('Madrid salary coverage', 'FAIL (MCP request or response protocol)');
      }
    }
  }
} catch (error) {
  report(stage, error?.code === 401 ? 'FAIL (MCP key rejected)' : 'FAIL (MCP request or response protocol)');
} finally {
  await client.close().catch(() => {});
}

console.log(`${failed} failed, ${inconclusive} inconclusive`);
process.exitCode = failed ? 1 : inconclusive ? 2 : 0;
