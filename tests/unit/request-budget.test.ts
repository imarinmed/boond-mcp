import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { BoondAPIClient } from '../../src/api/client.js';
import { RequestBudget } from '../../src/api/request-budget.js';

test('durable reservation honors the monthly limit across concurrent clients and resets in the next UTC month', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'boond-budget-'));
  let now = new Date('2026-12-31T23:59:59Z');
  try {
    const budget = new RequestBudget({ directory, monthlyLimit: 2 }, () => now);
    const peer = new RequestBudget({ directory, monthlyLimit: 2 }, () => now);
    const results = await Promise.all([budget.reserve(), peer.reserve(), budget.reserve(), peer.reserve()]);
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(await peer.status()).toEqual({ month: '2026-12', used: 2, limit: 2, remaining: 0 });
    now = new Date('2027-01-01T00:00:00Z');
    expect(await peer.reserve()).toBe(true);
    expect((await budget.status()).remaining).toBe(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('duplicate reads share one upstream call and failures still count toward the upstream limit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'boond-budget-'));
  const upstream = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: { setting: { action: {} } } }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', upstream);
  try {
    const api = new BoondAPIClient('fixture', undefined, undefined, { directory, monthlyLimit: 2 }, true);
    await Promise.all([api.getDictionary(), api.getDictionary()]);
    await api.getDictionary();
    await expect(api.getDictionary({ language: 'en' })).rejects.toThrow('HTTP 503');
    await expect(api.getDictionary({ language: 'fr' })).rejects.toThrow('budget is exhausted');
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(await api.getRequestUsage()).toMatchObject({
      monthlyBudget: { used: 2, remaining: 0 }, upstreamAttempts: 2, cacheHits: 1, coalescedReads: 1,
    });
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});
