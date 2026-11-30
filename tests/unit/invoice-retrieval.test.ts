import { afterEach, expect, it, vi } from 'vitest';
import { BoondAPIClient } from '../../src/api/client.js';
import { billingIndicators } from '../../src/api/invoice-data.js';
import { searchInvoicesSchema } from '../../src/types/schemas.js';

afterEach(() => vi.unstubAllGlobals());

const link = (type: string, id: string) => ({ data: { type, id } });
const rows = [
  { type: 'order', id: '17', relationships: { project: link('project', '42') } },
  { type: 'project', id: '42', relationships: { company: link('company', '3'), agency: link('agency', '3') } },
  { type: 'company', id: '3', attributes: { name: 'Customer' } },
  { type: 'agency', id: '3', attributes: { name: 'Issuer' } },
];
const invoice = (id: string, date: string) => ({
  id, type: 'invoice', attributes: { date, currency: 0, turnoverInvoicedExcludingTax: 0 },
  relationships: { order: link('order', '17') },
});

it('resolves related invoice entities and discards unrelated information fields', async () => {
  const document = { data: {
    ...invoice('1', '2026-03-16'),
    attributes: { ...invoice('1', '2026-03-16').attributes, bankDetailIban: 'discard', billingDetailName: 'Invoice customer' },
  }, included: rows };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(document));
  vi.stubGlobal('fetch', fetch);
  const result = await new BoondAPIClient('test').getInvoice('1');
  expect(new URL(fetch.mock.calls[0]![0]).pathname).toBe('/api/invoices/1/information');
  expect(result).toMatchObject({
    issuedAt: '2026-03-16', totalExcludingTax: 0, currencyId: 0, companyName: 'Customer',
    billToName: 'Invoice customer', agencyName: 'Issuer', agencyId: '3',
  });
  expect(result).not.toHaveProperty('bankDetailIban');
});

it('returns exact issue-date pagination across upstream page boundaries', async () => {
  const invoices = Array.from({ length: 205 }, (_, i) =>
    invoice(String(i), i < 98 ? '2026-03-31' : i < 203 ? '2026-04-30' : '2026-05-01'));
  const fetch = vi.fn(async (value: string) => {
    const url = new URL(value);
    expect(url.searchParams.get('sort')).toBe('date');
    expect(url.searchParams.has('period')).toBe(false);
    const page = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('maxResults'));
    return Response.json({ data: invoices.slice((page - 1) * size, page * size),
      meta: { totals: { rows: invoices.length } }, included: rows });
  });
  vi.stubGlobal('fetch', fetch);
  const result = await new BoondAPIClient('test').searchInvoices(searchInvoicesSchema.parse({
    startDate: '2026-04-01', endDate: '2026-04-30', limit: 4,
  }));
  expect(result.pagination.total).toBe(105);
  expect(result.data.map(row => row.id)).toEqual(['98', '99', '100', '101']);
});

it('rejects unknown agencies and absent report indicators without borrowing an overall value', async () => {
  const query = { startDate: '2026-04-01', endDate: '2026-04-30' };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: { id: '2', attributes: { name: 'Different agency' } } }))
    .mockResolvedValueOnce(Response.json({ meta: { dates: query }, data: [{
      attributes: { ...query, value: '7.25', scorecard: { reference: billingIndicators.invoicedTurnover, category: 'globalSynthesis' } },
    }] }));
  vi.stubGlobal('fetch', fetch);
  const api = new BoondAPIClient('test');
  await expect(api.getBillingReport({ ...query, agencyIds: ['3'] })).rejects.toThrow(/confirm the requested agency/);
  await expect(api.getBillingReport(query)).rejects.toThrow(/both billing indicators/);
});
