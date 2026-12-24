import { z } from 'zod';
import { SCHEMA_VERSION } from './defaults';
import { normalizeDomainInput } from './rules/matcher';
import type { ConfigBundle } from './types';

export const InterruptionStyleSchema = z.enum([
  'ladder',
  'floating',
  'modal',
  'veil',
  'notification',
]);

export const CategoryPolaritySchema = z.enum([
  'productive',
  'neutral',
  'distracting',
]);

export const CategorySchema = z.object({
  id: z.string().trim().min(1, 'Category id is required'),
  name: z.string().trim().min(1, 'Category name is required'),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{3,8}$/, 'Category color must be a valid hex color'),
  polarity: CategoryPolaritySchema,
  isSystem: z.boolean(),
});

export const WebsiteRuleSchema = z.object({
  id: z.string().trim().min(1, 'Rule id is required'),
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
    .max(200, 'URL pattern max length is 200 characters')
    .optional()
    .transform((val) => {
      if (!val) return undefined;
      return val.startsWith('/') ? val : `/${val}`;
    }),
  categoryId: z.string().trim().min(1, 'Category is required'),
  intervalSec: z.number().int().min(5).max(86400),
  snoozeDurationSec: z.number().int().min(5).max(7200),
  maxSnoozes: z.number().int().min(0).max(20),
  interruptionStyle: InterruptionStyleSchema,
  enabled: z.boolean(),
  trackWhenAudible: z.boolean(),
  balancedBouncer: z.boolean().optional(),
  blockInFocus: z.boolean().optional(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});

export const FocusModeSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: z.string(),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{3,8}$/, 'Mode color must be a valid hex color'),
  globalIntervalMultiplier: z.number().positive().max(24),
  isDefault: z.boolean(),
  isSystem: z.boolean(),
});

export const ModeRuleOverrideSchema = z.object({
  id: z.string().trim().min(1),
  modeId: z.string().trim().min(1),
  ruleId: z.string().trim().min(1),
  intervalSec: z.number().int().min(5).max(86400).optional(),
  interruptionStyle: InterruptionStyleSchema.optional(),
  enabled: z.boolean().optional(),
});

export const ScheduleRuleSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  modeId: z.string().trim().min(1),
  daysOfWeek: z.array(z.number().int().min(0).max(6)),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'startTime must be HH:MM'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'endTime must be HH:MM'),
  enabled: z.boolean(),
  priority: z.number().int(),
});

export const TempExceptionSchema = z.object({
  id: z.string().trim().min(1),
  domain: z
    .string()
    .trim()
    .min(1)
    .transform((val) => normalizeDomainInput(val)),
  urlPattern: z.string().trim().optional(),
  reason: z.string().optional(),
  expiresAt: z.number().finite(),
  createdAt: z.number().finite(),
});

export const UserSettingsSchema = z.object({
  globalDefaultIntervalSec: z.number().int().min(15).max(86400),
  idleThresholdSec: z.number().int().min(15).max(600),
  defaultSnoozeDurationSec: z.number().int().min(15).max(3600),
  defaultMaxSnoozes: z.number().int().min(0).max(20),
  breathingDelaySec: z.number().int().min(0).max(15),
  trackUnlistedSites: z.boolean(),
  activeModeId: z.string().trim().min(1),
  manualModeOverrideUntil: z.number().finite().nullable(),
  focusAnchor: z.string().max(140).optional(),
  focusSprintEndsAt: z.number().finite().nullable().optional(),
  timerHudVisible: z.boolean().optional(),
  globalDistractionPoolEnabled: z.boolean().optional(),
  globalDistractionLimitSec: z.number().int().min(60).max(86400).optional(),
});

export const ConfigBundleSchema = z
  .object({
    schemaVersion: z
      .number()
      .int()
      .min(1)
      .max(SCHEMA_VERSION, `Unsupported schema version (max ${SCHEMA_VERSION})`),
    categories: z.array(CategorySchema).min(1, 'At least one category is required'),
    rules: z.array(WebsiteRuleSchema),
    modes: z.array(FocusModeSchema).min(1, 'At least one focus mode is required'),
    modeOverrides: z.array(ModeRuleOverrideSchema).default([]),
    schedules: z.array(ScheduleRuleSchema).default([]),
    tempExceptions: z.array(TempExceptionSchema).default([]),
    settings: UserSettingsSchema,
  })
  .superRefine((bundle, ctx) => {
    const modeIds = new Set(bundle.modes.map((m) => m.id));
    if (!modeIds.has(bundle.settings.activeModeId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['settings', 'activeModeId'],
        message: `Active mode "${bundle.settings.activeModeId}" does not exist in modes`,
      });
    }

    const categoryIds = new Set(bundle.categories.map((c) => c.id));
    bundle.rules.forEach((rule, index) => {
      if (!categoryIds.has(rule.categoryId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['rules', index, 'categoryId'],
          message: `Rule "${rule.domain}" references unknown category "${rule.categoryId}"`,
        });
      }
    });
  });

export type ParseConfigResult =
  | { ok: true; data: ConfigBundle }
  | { ok: false; error: string };

/**
 * Safely parses and validates an exported Offset config JSON string.
 */
export function parseConfigBundle(jsonText: string): ParseConfigResult {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      error: 'File is not valid JSON. Please choose an Offset config export.',
    };
  }

  const result = ConfigBundleSchema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    const pathLabel = first?.path.length ? `${first.path.join('.')}: ` : '';
    return {
      ok: false,
      error: `${pathLabel}${first?.message ?? 'Invalid configuration structure.'}`,
    };
  }

  return { ok: true, data: result.data as ConfigBundle };
}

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
    .max(200, 'URL pattern max length is 200 characters')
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
  balancedBouncer: z.boolean().optional(),
  blockInFocus: z.boolean().optional(),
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
  focusAnchor: z.string().max(140).optional(),
  focusSprintEndsAt: z.number().finite().nullable().optional(),
  timerHudVisible: z.boolean().optional(),
  globalDistractionPoolEnabled: z.boolean().optional(),
  globalDistractionLimitSec: z.number().int().min(60).max(86400).optional(),
});
