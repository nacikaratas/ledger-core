import { z } from 'zod';
import { ACCOUNT_TYPES } from '../../domain/account';

const decimal = z
  .string()
  .regex(/^\d{1,16}(\.\d{1,4})?$/, 'decimal with up to 4 places, e.g. "100.5000"');
const rate = z.string().regex(/^\d{1,12}(\.\d{1,8})?$/, 'decimal with up to 8 places');
const currency = z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code, e.g. "TRY"');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

export const uuidParam = z.string().uuid();

export const createAccountSchema = z.object({
  code: z.string().regex(/^[0-9A-Za-z.-]{1,32}$/),
  name: z.string().trim().min(1).max(200),
  type: z.enum(ACCOUNT_TYPES),
  currency,
  parentId: z.string().uuid().nullish(),
  noOverdraft: z.boolean().optional(),
});

export const updateAccountSchema = z
  .object({
    version: z.number().int().positive(),
    name: z.string().trim().min(1).max(200).optional(),
    isActive: z.boolean().optional(),
    noOverdraft: z.boolean().optional(),
  })
  .refine((v) => v.name !== undefined || v.isActive !== undefined || v.noOverdraft !== undefined, {
    message: 'Provide at least one field to change',
  });

export const postEntrySchema = z.object({
  description: z.string().trim().min(1).max(500),
  postedAt: z.coerce.date().optional(),
  lines: z
    .array(
      z.object({
        accountId: z.string().uuid(),
        direction: z.enum(['D', 'C']),
        amount: decimal,
        fxRate: rate.optional(),
      }),
    )
    .min(2)
    .max(200),
});

export const reverseEntrySchema = z.object({ reason: z.string().trim().max(500).optional() });

export const statementQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export const trialBalanceQuerySchema = z.object({
  live: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const setRateSchema = z.object({ currency, rateDate: date, rate });

export const idempotencyKeySchema = z.string().trim().min(1).max(255).optional();
