const tickUrl = 'https://innoops.i-m-arin.chatgpt.site/api/internal/schedules/tick';

// Frequency, eligibility and exclusivity of jobs belong to the InnoOps database.
export function startInnoOpsClock(secret: string | undefined, http = globalThis.fetch): () => void {
  if (!secret || secret.trim().length < 32 || /[\r\n]/.test(secret)) return () => {};

  let active: AbortController | undefined;
  let previousFailure: string | undefined;
  let stopped = false;

  async function wake(): Promise<void> {
    if (stopped || active) return;
    const controller = new AbortController();
    active = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    timeout.unref();
    let failure: string | undefined;
    try {
      const response = await http(tickUrl, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + secret },
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) failure = 'HTTP ' + response.status;
      await response.body?.cancel();
    } catch {
      failure = controller.signal.aborted ? 'request timed out' : 'request failed';
    } finally {
      clearTimeout(timeout);
      active = undefined;
    }
    if (stopped) return;
    if (failure && failure !== previousFailure) console.error('InnoOps scheduler wake:', failure);
    previousFailure = failure;
  }

  const interval = setInterval(() => void wake(), 60_000);
  interval.unref();
  void wake();
  return () => {
    stopped = true;
    clearInterval(interval);
    active?.abort();
  };
}
