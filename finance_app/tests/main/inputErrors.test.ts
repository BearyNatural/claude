import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildRegistry, dispatch } from '@main/api';
import { inputErrorMessage } from '@main/inputErrors';
import { testCtx } from '../helpers/ctx';

type Deps = Parameters<typeof buildRegistry>[0];
const registry = (ctx: unknown = null) => buildRegistry({ state: { ctx } as Deps['state'], platform: {} as Deps['platform'] });

/** Every object an API call accepts, however deep it sits. */
function objectsIn(s: z.ZodTypeAny, seen = new Set<unknown>()): z.ZodObject[] {
  if (!s || seen.has(s)) return [];
  seen.add(s);
  if (s instanceof z.ZodObject) return [s, ...Object.values(s.shape).flatMap((c) => objectsIn(c as z.ZodTypeAny, seen))];
  if (s instanceof z.ZodArray) return objectsIn(s.element as z.ZodTypeAny, seen);
  if (s instanceof z.ZodOptional || s instanceof z.ZodNullable || s instanceof z.ZodDefault) return objectsIn(s.unwrap() as z.ZodTypeAny, seen);
  if (s instanceof z.ZodUnion || s instanceof z.ZodDiscriminatedUnion) return s.options.flatMap((o) => objectsIn(o as z.ZodTypeAny, seen));
  return [];
}

const BAD = [undefined, null, '', 'x', 'x'.repeat(5000), -1, 0, 1.5, 999, 1e300, NaN, true, [], Array(6000).fill('x'), {}];

describe('messages about what was entered', () => {
  it('are in plain words for every box on every screen', () => {
    const messages = new Map<string, string>();
    const unnamed = new Set<string>();
    for (const [method, entry] of Object.entries(registry())) {
      for (const o of objectsIn(entry.schema as z.ZodTypeAny)) {
        for (const [key, field] of Object.entries(o.shape)) {
          for (const bad of BAD) {
            const r = (field as z.ZodTypeAny).safeParse(bad);
            if (r.success) continue;
            const m = inputErrorMessage(r.error.issues.map((i) => ({ ...i, path: [key, ...i.path] })), { [key]: bad });
            messages.set(m, `${method}.${key}`);
            if ((bad ?? '') === '' && /nothing was changed/.test(m)) unnamed.add(key);
          }
        }
      }
    }
    if (process.env.SHOW_MESSAGES) console.log([...messages].map(([m, where]) => `${m}   [${where}]`).sort().join('\n'), '\nUNNAMED', [...unnamed].sort().join(' '));
    expect(messages.size).toBeGreaterThan(200);
    // Every amount, percentage and date is something a person enters, so each must have a name.
    expect([...unnamed].filter((k) => /Cents$|Percent$|Date$|^date$|^name$/.test(k))).toEqual([]);
    for (const [m, where] of messages) {
      expect(m, where).toMatch(/^[A-Z].*\.$/);
      expect(m, where).not.toMatch(/\bexpected\b|, received|invalid|too (small|big)|string|boolean|object|array|undefined|null|regex|[<>=[\]{}_]/i);
      expect(m, where).not.toMatch(/NaN|[a-z][A-Z]|\bids?\b|cents\b(?<!whole cents)/);
    }
  });

  it('say which box and what it needs', async () => {
    const ctx = await testCtx();
    const api = registry(ctx);
    const slip = { id: '', employer: 'Example Co', payDate: '2026-07-30', grossCents: 250000, allowancesCents: 0, salarySacrificeCents: 0, paygCents: 45000, employerSuperCents: 28750, deductionsCents: 0, netCents: 205000 };
    const error = async (input: object) => (await dispatch(api, { ctx } as Deps['state'], 'payslips.save', input)).error?.message;
    expect(await error({ ...slip, grossCents: 0 })).toBe('Enter the gross pay. It must be more than $0.');
    expect(await error({ ...slip, payDate: '', paygCents: -1 })).toBe('Enter the pay date. The tax withheld can’t be less than $0.');
    expect(await error({ ...slip, employer: 'x'.repeat(101) })).toBe('Shorten the employer’s name to 100 characters or fewer.');
    // Nothing the person typed: say so, rather than name an internal field.
    expect(await error({ ...slip, id: 5 })).toMatch(/nothing was changed/);
    expect(await error(undefined as never)).toMatch(/nothing was changed/);
  });
});
