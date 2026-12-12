import { mkdir, open, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export interface RequestBudgetConfig {
  directory: string;
  monthlyLimit: number;
}

export function budgetConfig(env: NodeJS.ProcessEnv): RequestBudgetConfig | undefined {
  const directory = env['BOOND_API_BUDGET_DIR'];
  const configured = env['BOOND_API_MONTHLY_LIMIT'];
  if (!directory && !configured) return undefined;
  const monthlyLimit = Number(configured);
  if (!directory || !isAbsolute(directory) || !Number.isSafeInteger(monthlyLimit) ||
      monthlyLimit < 1 || monthlyLimit > 10000) {
    throw new Error('Set BOOND_API_BUDGET_DIR to an absolute persistent directory and BOOND_API_MONTHLY_LIMIT to 1–10000.');
  }
  return { directory, monthlyLimit };
}

export class RequestBudget {
  constructor(private readonly config: RequestBudgetConfig, private readonly now = () => new Date()) {}

  private period() {
    const month = this.now().toISOString().slice(0, 7);
    return { month, path: join(this.config.directory, month) };
  }

  async status() {
    const { month, path } = this.period();
    const entries = await readdir(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const used = entries.filter(entry => /^\d+$/.test(entry)).length;
    return { month, used, limit: this.config.monthlyLimit, remaining: Math.max(0, this.config.monthlyLimit - used) };
  }

  async reserve(): Promise<boolean> {
    const { path } = this.period();
    await mkdir(path, { recursive: true, mode: 0o700 });
    const entries = new Set(await readdir(path));
    // Reserve before making the request. An interrupted or failed attempt still owns its slot.
    for (let slot = 0; slot < this.config.monthlyLimit; slot++) {
      if (entries.has(String(slot))) continue;
      const handle = await open(join(path, String(slot)), 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') return null;
        throw error;
      });
      if (handle) {
        await handle.close();
        return true;
      }
    }
    return false;
  }
}
