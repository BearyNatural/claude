import { Ctx, UserError, getSecretValue, setSecretValue } from './core';
import { guardedFetch } from '../net';
import { ABN_LOOKUP_HOST, AbnAnswer, cleanAbn, cleanLookupKey, readAbnAnswer } from '../../domain/abn';

/**
 * Finding an employer's registered name from the ABN on a payslip, with the Australian Business
 * Register's official lookup service. Off until the person saves their own free key; the key is
 * kept in the encrypted database. Only the ABN and that key are sent.
 */

const KEY = 'abnLookupKey';
const TIMEOUT_MS = 10_000;
/** The Australian Taxation Office's own ABN: a public number to try a new key with. */
const TEST_ABN = '51824753556';

async function ask(abn: string, key: string): Promise<AbnAnswer> {
  let body: string;
  try {
    const res = await guardedFetch(`https://${ABN_LOOKUP_HOST}/json/AbnDetails.aspx?abn=${abn}&callback=callback&guid=${key}`, {
      purpose: 'Look up an employer’s ABN', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    body = await res.text();
  } catch {
    throw new UserError('ABN Lookup could not be reached. Check your internet connection and try again, or type the name in.');
  }
  return readAbnAnswer(body, abn);
}

export function abnLookupStatus(ctx: Ctx): { hasKey: boolean } {
  return { hasKey: !!getSecretValue<string>(ctx, KEY) };
}

/** Save a key once the register accepts it, or remove it with null. */
export async function setAbnLookupKey(ctx: Ctx, input: string | null): Promise<{ hasKey: boolean }> {
  if (input === null) {
    setSecretValue(ctx, KEY, null);
    return { hasKey: false };
  }
  const key = cleanLookupKey(input);
  if (!key) throw new UserError('That doesn’t look like an ABN Lookup key. It is 32 letters and numbers in five groups, like 01234567-89ab-cdef-0123-456789abcdef.');
  const r = await ask(TEST_ABN, key);
  if (r.kind === 'bad-key') throw new UserError('The Australian Business Register did not recognise that key. Check it against the email it came in.');
  if (r.kind !== 'found') throw new UserError('ABN Lookup gave an unexpected answer, so the key was not saved. Try again later.');
  setSecretValue(ctx, KEY, key);
  return { hasKey: true };
}

/** The registered name for an ABN. */
export async function lookupEmployer(ctx: Ctx, input: string): Promise<{ abn: string; name: string }> {
  const abn = cleanAbn(input);
  if (!abn) throw new UserError('That ABN is not valid, so it may have been misread. Check it against the payslip.');
  const key = getSecretValue<string>(ctx, KEY);
  if (!key) throw new UserError('Add an ABN Lookup key in Settings › Imports & learning first.');
  const r = await ask(abn, key);
  if (r.kind === 'found') return { abn: r.abn, name: r.name };
  if (r.kind === 'bad-key') throw new UserError('Your ABN Lookup key is no longer accepted. Check it in Settings › Imports & learning.');
  if (r.kind === 'not-found') throw new UserError('No business was found for that ABN. Type the name in.');
  throw new UserError('ABN Lookup gave an answer Geranium could not read. Type the name in.');
}
