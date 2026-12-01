import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startInnoOpsClock } from '../src/innoops-scheduler';

const secret = 'fixture-maintenance-only-credential';
const endpoint = 'https://innoops.i-m-arin.chatgpt.site/api/internal/schedules/tick';

describe('the InnoOps service clock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts on boot, wakes every minute, and stops on shutdown', async () => {
    const http = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null));
    const stop = startInnoOpsClock(secret, http);
    expect(http).toHaveBeenCalledTimes(1);
    const [url, options] = http.mock.calls[0];
    expect(url).toBe(endpoint);
    expect(options).toEqual({
      method: 'POST', headers: { Authorization: 'Bearer ' + secret },
      redirect: 'error', signal: expect.any(AbortSignal),
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(http).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(http).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(http).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('remains inactive when the dedicated secret is missing or invalid', async () => {
    const http = vi.fn<typeof fetch>();
    for (const invalid of [undefined, 'short', ' '.repeat(32), secret + '\nspoof']) {
      const stop = startInnoOpsClock(invalid, http);
      stop();
    }
    await vi.advanceTimersByTimeAsync(120_000);
    expect(http).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out a stalled request, suppresses overlap and retries on a later minute', async () => {
    let finish!: (value: Response) => void;
    const http = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue(new Response(null));
    const stop = startInnoOpsClock(secret, http);
    const signal = http.mock.calls[0][1]!.signal!;
    await vi.advanceTimersByTimeAsync(14_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(http).toHaveBeenCalledTimes(1);
    finish(new Response(null));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(http).toHaveBeenCalledTimes(2);
    stop();
  });

  it('keeps failures out of personal MCP output and aborts in-flight work on close', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const http = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error(secret))
      .mockResolvedValueOnce(new Response(secret, { status: 503 }))
      .mockResolvedValueOnce(new Response(secret, { status: 503 }))
      .mockImplementation(() => new Promise(() => {}));
    const stop = startInnoOpsClock(secret, http);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(error.mock.calls).toEqual([
      ['InnoOps scheduler wake:', 'request failed'], ['InnoOps scheduler wake:', 'HTTP 503'],
    ]);
    const active = http.mock.calls[3][1]!.signal!;
    stop();
    expect(active.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(http).toHaveBeenCalledTimes(4);
  });
});
