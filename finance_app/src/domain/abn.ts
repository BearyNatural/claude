/**
 * Australian Business Numbers, and reading the answer from the Australian Business Register's
 * official lookup service (ABN Lookup web services, JSON). The service answers `callback({...})`;
 * the wrapper is removed and the rest is parsed as data — it is never run as code.
 */

export const ABN_LOOKUP_HOST = 'abr.business.gov.au';
/** Where a person asks the Australian Business Register for their own free key. */
export const ABN_KEY_PAGE = `https://${ABN_LOOKUP_HOST}/Tools/WebServices`;

const WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];

/** The 11 digits of an ABN that passes the register's check-digit rule, or null. */
export function cleanAbn(input: string): string | null {
  const d = input.replace(/\s/g, '');
  if (!/^\d{11}$/.test(d)) return null;
  const sum = [...d].reduce((a, c, i) => a + (Number(c) - (i === 0 ? 1 : 0)) * WEIGHTS[i], 0);
  return sum % 89 === 0 ? d : null;
}

/** The register's public page for one ABN, for the person to open themselves. */
export const abnPage = (abn: string) => `https://${ABN_LOOKUP_HOST}/ABN/View?abn=${encodeURIComponent(abn.replace(/\s/g, ''))}`;

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A lookup key (a GUID) as emailed by the register, tidied, or null if it isn't one. */
export function cleanLookupKey(input: string): string | null {
  const k = input.trim().replace(/^\{|\}$/g, '');
  return KEY.test(k) ? k.toLowerCase() : null;
}

const SMALL_WORDS = new Set(['of', 'and', 'the', 'for', 'in', 'on', 'at', 'to', 'by']);

/** "EXAMPLE SERVICES AUSTRALIA PTY LTD" → "Example Services Australia Pty Ltd". Mixed-case names are left alone. */
export function readableEntityName(name: string): string {
  const s = name.replace(/\s+/g, ' ').trim();
  if (s !== s.toUpperCase()) return s;
  return s.split(' ').map((w, i) => {
    if (/^(PTY|LTD)\.?$/.test(w)) return w[0] + w.slice(1).toLowerCase();
    // Initials such as "BHP" or "NSW" have no vowels; "3M" and "H&R" are kept as they are too.
    if (/[\d&]/.test(w) || (/^[B-DF-HJ-NP-TV-XZ]{3,4}$/.test(w) && !/^(MRS|STH|NTH)$/.test(w))) return w;
    const low = w.toLowerCase();
    return i > 0 && SMALL_WORDS.has(low) ? low : low.replace(/(^|[-/(.]|['’](?!s\b))([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
  }).join(' ');
}

export type AbnAnswer =
  | { kind: 'found'; abn: string; name: string }
  | { kind: 'not-found' }
  | { kind: 'bad-key' }
  | { kind: 'unreadable' };

/** Read the service's answer. Only an answer about the ABN that was asked for is accepted. */
export function readAbnAnswer(body: string, askedAbn: string): AbnAnswer {
  const m = body.length > 100_000 ? null : body.trim().match(/^[\w.]+\(([\s\S]*)\);?$/);
  let o: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(m ? m[1] : body);
    if (!parsed || typeof parsed !== 'object') return { kind: 'unreadable' };
    o = parsed as Record<string, unknown>;
  } catch {
    return { kind: 'unreadable' };
  }
  const text = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '');
  if (/\bGUID\b/i.test(text('Message'))) return { kind: 'bad-key' };
  const abn = text('Abn').replace(/\s/g, '');
  const name = text('EntityName').replace(/[\u0000-\u001f\u007f]/g, '');
  if (!abn || !name) return 'Abn' in o ? { kind: 'not-found' } : { kind: 'unreadable' };
  if (abn !== askedAbn) return { kind: 'unreadable' };
  return { kind: 'found', abn, name: readableEntityName(name).slice(0, 100) };
}
