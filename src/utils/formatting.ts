import type { z } from 'zod';

export function formatZodErrors(errors: z.ZodError['issues']): string {
  return errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ');
}
