/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { z } from 'zod/v4';

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = z.string().regex(uuidPattern).toLowerCase();
const amount = z.string().regex(/^(0|[1-9][0-9]{0,10}|100000000000)$/);
const amounts = z.record(z.string().regex(uuidPattern), amount);
const splitSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('equal'),
    roundingUnit: z.union([z.literal(1), z.literal(1000), z.literal(10000)]),
    pinnedAmountsVnd: amounts.optional(),
  }),
  z.strictObject({ mode: z.literal('fixed'), fixedPerPersonVnd: amount }),
  z.strictObject({ mode: z.literal('custom'), amountsVnd: amounts }),
]);
export const categorySchema = z.enum(['Ăn uống', 'Cà phê', 'Bia', 'Sinh nhật', 'Khác']);
const editable = z.strictObject({
  payerId: uuid,
  title: z
    .string()
    .min(1)
    .max(160)
    .refine((s) => s.trim().length > 0),
  detail: z.string().max(2000).default(''),
  occurredAt: z.iso.datetime({ offset: true }).refine((v) => Number.isFinite(Date.parse(v))),
  category: categorySchema,
  totalVnd: amount.refine((v) => v !== '0'),
  participantIds: z
    .array(uuid)
    .min(1)
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length),
  split: splitSchema,
});
const createInput = editable.extend({ id: uuid });
export type ExpenseInput = z.infer<typeof editable>;

export class ExpenseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly field?: string,
  ) {
    super(code);
  }
}
export function parseExpense(body: unknown, creating: boolean) {
  const parsed = (creating ? createInput : editable).safeParse(body);
  if (!parsed.success) throw new ExpenseError(422, 'INVALID_EXPENSE', parsed.error.issues[0]?.path.join('.'));
  return parsed.data;
}

export function splitExpense(input: ExpenseInput) {
  const { split, totalVnd, participantIds } = input;
  const total = BigInt(totalVnd);
  const specified = split.mode === 'custom' ? split.amountsVnd : split.mode === 'equal' ? split.pinnedAmountsVnd : {};
  const values = new Map<string, bigint>();
  for (const [raw, value] of Object.entries(specified || {})) {
    const id = raw.toLowerCase();
    if (!participantIds.includes(id) || values.has(id)) throw new ExpenseError(422, 'INVALID_SPLIT', 'split');
    values.set(id, BigInt(value));
  }
  if (split.mode === 'fixed') {
    for (const id of participantIds) values.set(id, BigInt(split.fixedPerPersonVnd));
  }
  const allocated = [...values.values()].reduce((sum, v) => sum + v, 0n);
  const unassigned = participantIds.filter((id) => !values.has(id));
  const remainder = total - allocated;
  if (
    remainder < 0n ||
    (unassigned.length === 0 && remainder !== 0n) ||
    (split.mode !== 'equal' && unassigned.length)
  ) {
    throw new ExpenseError(422, 'INVALID_SPLIT', 'split');
  }
  const pins = split.mode === 'equal' ? new Map(values) : new Map<string, bigint>();
  if (split.mode === 'equal' && unassigned.length) {
    const unit = BigInt(split.roundingUnit);
    const count = BigInt(unassigned.length);
    const units = remainder / unit;
    const baseShare = (units / count) * unit;
    const extraUnits = Number(units % count);
    unassigned.forEach((id, index) => {
      const extraUnit = index < extraUnits ? unit : 0n;
      const looseChange = index === 0 ? remainder % unit : 0n;
      values.set(id, baseShare + extraUnit + looseChange);
    });
  }
  return participantIds.map((userId, i) => ({
    userId,
    position: i + 1,
    amountVnd: String(values.get(userId)),
    pinnedVnd: pins.get(userId)?.toString() ?? null,
  }));
}
