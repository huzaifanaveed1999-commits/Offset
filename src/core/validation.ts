import { z } from 'zod';
import { normalizeDomainInput } from './rules/matcher';

export const InterruptionStyleSchema = z.enum([
  'ladder',
  'floating',
  'modal',
  'veil',
  'notification',
]);

export const WebsiteRuleInputSchema = z.object({
  id: z.string().min(1).optional(),
  domain: z
    .string()
    .trim()
    .min(1, 'Domain is required')
    .transform((val) => normalizeDomainInput(val))
    .refine(
      (val) =>
        val.length > 0 &&
        /^[a-z0-9.-]+$/.test(val) &&
        (val.includes('.') || val === 'localhost'),
      'Enter a valid domain such as youtube.com or 127.0.0.1'
    ),
  urlPattern: z
    .string()
    .trim()
    .optional()
    .transform((val) => {
      if (!val) return undefined;
      return val.startsWith('/') ? val : `/${val}`;
    }),
  categoryId: z.string().min(1, 'Category is required'),
  intervalSec: z.number().int().min(5, 'Minimum interval is 5 seconds').max(86400),
  snoozeDurationSec: z
    .number()
    .int()
    .min(5, 'Minimum snooze is 5 seconds')
    .max(7200),
  maxSnoozes: z.number().int().min(0).max(20),
  interruptionStyle: InterruptionStyleSchema,
  enabled: z.boolean().default(true),
  trackWhenAudible: z.boolean().default(false),
});

export type WebsiteRuleInput = z.input<typeof WebsiteRuleInputSchema>;
export type ValidatedWebsiteRuleInput = z.output<typeof WebsiteRuleInputSchema>;

export const UserSettingsUpdateSchema = z.object({
  globalDefaultIntervalSec: z.number().int().min(15).max(86400).optional(),
  idleThresholdSec: z.number().int().min(15).max(600).optional(),
  defaultSnoozeDurationSec: z.number().int().min(15).max(3600).optional(),
  defaultMaxSnoozes: z.number().int().min(0).max(20).optional(),
  breathingDelaySec: z.number().int().min(0).max(15).optional(),
  trackUnlistedSites: z.boolean().optional(),
  activeModeId: z.string().min(1).optional(),
  manualModeOverrideUntil: z.number().nullable().optional(),
});
