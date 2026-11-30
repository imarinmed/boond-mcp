import { createHmac, timingSafeEqual } from 'node:crypto';

const lifetimeSeconds = 7 * 24 * 60 * 60;
const keyPattern = /^(innoops_bm1\.(\d{10})\.[A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{43})$/;

export function verifyInnoOpsCredential(key: string, signingKey: string, now = Date.now()): boolean {
  const match = keyPattern.exec(key);
  if (!match || signingKey.trim().length < 32) return false;
  const expiry = Number(match[2]);
  const seconds = Math.floor(now / 1000);
  if (expiry <= seconds || expiry > seconds + lifetimeSeconds + 60) return false;
  const expected = createHmac('sha256', signingKey).update(match[1]!).digest('base64url');
  return timingSafeEqual(Buffer.from(match[3]!), Buffer.from(expected));
}
