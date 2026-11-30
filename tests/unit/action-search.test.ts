import { afterEach, expect, it, vi } from 'vitest';
import { BoondAPIClient } from '../../src/api/client.js';
import { searchActionsSchema } from '../../src/types/schemas.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerActionTools } from '../../src/tools/projects/actions.js';
import { registerDictionaryTools } from '../../src/tools/system/dictionary.js';

const scope = { managerId: '42', startDate: '2026-11-23', endDate: '2026-11-29' };
const row = (id: string, managerId = '42', typeOf = 7, startDate = '2026-11-29T22:00:00+0100') => ({
  id, attributes: { startDate, typeOf }, relationships: { mainManager: { data: { id: managerId, type: 'resource' } } },
});
const json = (value: unknown) => Response.json(value);
const page = (rows: number, data: ReturnType<typeof row>[]) => json({ meta: { totals: { rows } }, data });
const dictionary = { action: { contact: [{ id: 7, value: 'Prospection Meeting (PM)' }] }, state: {} };

afterEach(() => vi.unstubAllGlobals());

it('resolves a live-style action type and counts all matching records with native filters', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ meta: {}, data: { setting: dictionary } }))
    .mockResolvedValueOnce(page(6, [row('one')]));
  vi.stubGlobal('fetch', fetch);
  const client = new BoondAPIClient('test');
  const result = await client.searchActions(searchActionsSchema.parse({
    ...scope, actionTypeName: 'Prospection Meeting', countOnly: true,
  }));
  expect(result).toEqual({ data: [], pagination: { total: 6, page: 1, limit: 1 } });
  const first = new URL(fetch.mock.calls[0]![0]);
  expect(first.pathname).toBe('/api/application/dictionary');
  expect(first.searchParams.get('language')).toBe('en');
  const second = new URL(fetch.mock.calls[1]![0]);
  expect(Object.fromEntries(second.searchParams)).toEqual({
    page: '1', maxResults: '1', 'perimeterManagers[]': '42',
    period: 'started', startDate: '2026-11-23', endDate: '2026-11-29 23:59:59', 'actionTypes[]': '7',
  });
});

it('keeps the requested second page and distinguishes a true zero from inconsistent responses', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(page(4, [row('three'), row('four', '42', 9)]))
    .mockResolvedValueOnce(page(0, []))
    .mockResolvedValueOnce(page(6, [row('foreign', '43')]))
    .mockResolvedValueOnce(page(6, [row('wrong-date', '42', 7, '2026-11-30T00:00:00+0100')]))
    .mockResolvedValueOnce(page(6, [row('wrong-type', '42', 8)]))
    .mockResolvedValueOnce(json({ meta: {}, data: [] }));
  vi.stubGlobal('fetch', fetch);
  const client = new BoondAPIClient('test');
  const second = await client.searchActions(searchActionsSchema.parse({ ...scope, page: 2, limit: 2, actionTypes: [7, 9] }));
  expect(second.pagination).toEqual({ total: 4, page: 2, limit: 2 });
  expect(second.data.map(action => action.id)).toEqual(['three', 'four']);
  expect(new URL(fetch.mock.calls[0]![0]).searchParams.getAll('actionTypes[]')).toEqual(['7', '9']);
  const counted = searchActionsSchema.parse({ ...scope, actionTypes: [7], countOnly: true });
  expect((await client.searchActions(counted)).pagination.total).toBe(0);
  for (let i = 0; i < 3; i++) await expect(client.searchActions(counted)).rejects.toThrow(/filters and page/);
  await expect(client.searchActions(counted)).rejects.toThrow(/no reliable action total/);
  await expect(client.searchActions(searchActionsSchema.parse({ startDate: scope.startDate }))).rejects.toThrow(/endDate/);
});

it('exposes strict filters and dictionary values over the MCP tool contract', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ meta: {}, data: { setting: dictionary } }))
    .mockResolvedValueOnce(page(6, [row('one')]));
  vi.stubGlobal('fetch', fetch);
  const api = new BoondAPIClient('test');
  const server = new McpServer({ name: 'test', version: '1.0.0' });
  registerActionTools(server, api);
  registerDictionaryTools(server, api);
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b);
    await client.connect(a);
    const { tools } = await client.listTools();
    const search = tools.find(tool => tool.name === 'boond_actions_search')!;
    expect(search.inputSchema.properties).toHaveProperty('countOnly');
    expect(search.inputSchema.properties).toHaveProperty('managerId');
    expect((await client.callTool({ name: search.name, arguments: { resourceId: '42' } })).isError).toBe(true);
    expect((await client.callTool({ name: 'boond_dictionary_get', arguments: { category: 'action' } })).structuredContent)
      .toEqual({ category: 'action', values: dictionary.action });
    expect((await client.callTool({ name: search.name, arguments: { ...scope, actionTypes: [7], countOnly: true } })).structuredContent)
      .toEqual({ total: 6 });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    await client.close();
    await server.close();
  }
});

it('lists settings without configuration values and reads a requested group', async () => {
  const fetch = vi.fn().mockImplementation(async () => json({ meta: {}, data: { setting: { timezone: 'UTC' } } }));
  vi.stubGlobal('fetch', fetch);
  const client = new BoondAPIClient('test');
  expect((await client.searchSettings()).data).toEqual([{ id: 'timezone', key: 'timezone', category: 'timezone', value: undefined }]);
  expect((await client.getSetting('timezone')).value).toBe('UTC');
  await expect(client.getSetting('missing')).rejects.toThrow(/not found/i);
});

it('finds a responsible manager by name with Boond resource keywords', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({
    meta: { totals: { rows: 3 } },
    data: [{ id: '42', attributes: { firstName: 'Casey', lastName: 'Manager' } }],
  }));
  vi.stubGlobal('fetch', fetch);
  const client = new BoondAPIClient('test');
  const result = await client.searchResources({ query: 'Casey Manager', page: 2, limit: 2 });
  const request = new URL(fetch.mock.calls[0]![0]);
  expect(request.pathname).toBe('/api/resources');
  expect(Object.fromEntries(request.searchParams)).toEqual({ keywords: 'Casey Manager', page: '2', maxResults: '2' });
  expect(result.data[0]?.id).toBe('42');
  expect(result.pagination).toEqual({ page: 2, limit: 2, total: 3 });
});
