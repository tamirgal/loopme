import { z } from 'zod';

import { FALLBACK_RATES } from '../../shared/practice';

export const speedSchema = z.number().refine(rate => FALLBACK_RATES.includes(rate));

export const ruleSchema = z.union([
  z.object({ mode: z.literal(['once', 'manual']) }).strict(),
  z.object({ mode: z.literal(['passes', 'minutes']), count: z.int().min(1).max(999) }).strict(),
]);
export const routineItemSchema = z
  .object({
    key: z.string().min(1),
    skipped: z.literal(true).optional(),
    name: z.string(),
    speed: speedSchema.optional(),
    rule: ruleSchema.optional(),
    source: z
      .object({
        videoId: z.string().regex(/^[\w-]{11}$/),
        videoTitle: z.string(),
        startMs: z.int().nonnegative(),
        endMs: z.int().positive(),
      })
      .strict()
      .refine((p) => p.endMs > p.startMs)
      .optional(),
  })
  .strict();
export const routineItemsSchema = z
  .array(routineItemSchema)
  .refine(
    (items) => new Set(items.map((item) => item.key)).size === items.length,
    'Duplicate practice-list entry.',
  );
export const routineSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().trim().min(1).max(80),
    speed: speedSchema.optional(),
    rule: ruleSchema,
    items: routineItemsSchema,
  })
  .strict();
export type Routine = z.infer<typeof routineSchema>;
export type Rule = z.infer<typeof ruleSchema>;
