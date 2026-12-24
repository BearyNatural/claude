/**
 * Description cleaning. The original imported description is never changed; these
 * functions derive a readable description, a payee guess and a grouping key.
 */

const PREFIXES = [
  /^(visa|mastercard|eftpos|debit\s+card|card)\s+(purchase|debit|payment|transaction)\s*[-:]?\s*/i,
  /^(visa|mastercard|eftpos)\s+/i,
  /^pos\s+(authorisation|authorization|purchase)\s*/i,
  /^(direct\s+debit|direct\s+credit|dd|dc)\s+\d*\s*/i,
  /^(internet|online|mobile)\s+(banking\s+)?(transfer|payment|bpay)\s*[-:]?\s*/i,
  /^(osko|npp)\s+(payment|deposit|transfer)\s*/i,
  /^(depositmobile|deposit|withdrawal)\s*[-:]\s*/i,
  /^(sq|sp|lsp|zlr|pp|ls)\s*\*\s*/i, // Square, Shopify, Lightspeed, PayPal-style merchant prefixes
  /^paypal\s*\*\s*/i,
  // Bank wording around the name: "ePayment From:", "Auto Payment From:", "Card Purchase PAYW …"
  /^e?payment\s+(from|to)\s*:?\s*/i,
  /^auto\s+payment\s*/i,
  /^(from|to)\s*:\s*/i,
  /^payw(ave)?\s+/i,
  /^external\s+-\s+/i, // money arriving at a broker's cash account
];

const NOISE = [
  /\bcard\s*(no\.?|number)?\s*x+\d{2,4}\b/gi,
  /\bx{2,}\d{2,4}\b/gi,
  /\bvalue\s+date:?\s*\d{1,2}\/\d{1,2}(\/\d{2,4})?/gi,
  /\b(receipt|rcpt|ref|reference|trace)\s*(no\.?|number|#)?:?\s*\d+\b/gi,
  /\bauth(orisation)?\s*(no\.?|code)?:?\s*\d+\b/gi,
  /\b(aus|au|aud)\s*$/gi,
  /\s+-\s*$/g,
];

export function cleanDescription(original: string): string {
  let s = (original ?? '').replace(/\s+/g, ' ').trim();
  for (const p of PREFIXES) s = s.replace(p, '');
  for (const n of NOISE) s = s.replace(n, ' ');
  s = s.replace(/\s+/g, ' ').replace(/^[-:,\s]+|[-:,\s]+$/g, '').trim();
  return s || (original ?? '').trim();
}

const GENERIC = new Set(['THE', 'AND', 'OF', 'PTY', 'LTD', 'LIMITED', 'CO', 'INC', 'COM', 'WWW', 'AU', 'AUS', 'AUD', 'NSW', 'QLD', 'VIC', 'WA', 'SA', 'TAS', 'ACT', 'NT']);

/** A stable, uppercase grouping key such as "WOOLWORTHS" or "NETFLIX". */
export function merchantKey(description: string): string {
  const clean = cleanDescription(description)
    .toUpperCase()
    .replace(/\.COM(\.AU)?/g, ' ')
    .replace(/[^A-Z& ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = clean.split(' ').filter((w) => w.length > 1 && !GENERIC.has(w));
  if (words.length === 0) return clean || description.toUpperCase().trim();
  if (words[0].length >= 5 || words.length === 1) return words[0];
  return words.slice(0, 2).join(' ');
}

/**
 * The name at the start of a description as words ("BIGRIVER H G", "BIGRIVER MKTPLC"): letters only,
 * store numbers, dates and references dropped. Used to tell apart businesses that share a first
 * word, such as two different businesses that share a first word.
 */
export function nameTokens(description: string): string[] {
  return cleanDescription(description).toUpperCase().replace(/\.COM(\.AU)?/g, ' ').replace(/[^A-Z& ]+/g, ' ').split(' ').filter(Boolean);
}

/** Words that say nothing about which business it is ("PTY", "AU", state names…). */
export const isGenericWord = (w: string): boolean => GENERIC.has(w);

/** A narrower grouping key than merchantKey: the first three words of the name ("BIGRIVER H G"). */
export function fineMerchantKey(description: string): string {
  const words = nameTokens(description).filter((w) => !GENERIC.has(w));
  return words.slice(0, 3).join(' ') || merchantKey(description);
}

/** Description text for matching rules: upper case, punctuation and symbols as single spaces. */
export function matchText(description: string): string {
  return cleanDescription(description).toUpperCase().replace(/[^A-Z0-9&]+/g, ' ').trim();
}

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(Qld|Nsw|Vic|Act|Nt|Wa|Sa|Tas)\b/g, (m) => m.toUpperCase())
    .replace(/\bBp\b/, 'BP')
    .replace(/\bAgl\b/, 'AGL');
}

/** A readable payee guess: store numbers and locations removed ("Woolworths"). */
export function guessPayee(description: string): string {
  const clean = cleanDescription(description).replace(/\.com(\.au)?\b/gi, '');
  // Stop at the first store number, long digit run or reference code such as "P092324".
  const cut = clean.split(/\s+\d{2,}\b|\s+(?=[A-Za-z]*\d)[A-Za-z0-9]{5,}\b|\s{2,}/)[0] ?? clean;
  const words = cut.split(' ').slice(0, 4).join(' ');
  return titleCase(words.replace(/[*#]+/g, ' ').replace(/\s+/g, ' ').trim()) || titleCase(clean);
}
