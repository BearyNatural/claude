import { ISODate, addDays, addMonths, diffDays, eachMonthStart, formatDate, maxDate } from '../dates';
import { Cents, formatMoney, roundCents } from '../money';
import { TdInterestFrequency, tdSchedule } from './termDeposits';

/**
 * Compares term deposit offers with each other and with leaving the money where it is. Offers of
 * different lengths are measured to the same day (when the longest one ends), so what the money does
 * after a shorter one matures is part of the answer. Arithmetic only: no deposit is suggested.
 */

export interface TdOffer {
  id: string;
  name: string;
  annualRatePercent: number | null;
  term: number | null;
  termUnit: 'months' | 'days';
  interestFrequency: TdInterestFrequency;
  interestHandling: 'compound' | 'paid-out';
}

/** Where the money sits without a deposit, and where interest and matured deposits go. */
export interface TdElsewhere {
  /** Money in an offset account saves home loan interest, which isn't taxed. */
  kind: 'savings' | 'offset';
  annualRatePercent: number;
}

export interface TdCompareInput {
  amountCents: Cents;
  startDate: ISODate;
  offers: TdOffer[];
  elsewhere: TdElsewhere;
  /** Tax on each dollar of interest, including any Medicare levy. 0 leaves tax out. */
  taxPercent: number;
  /** When a deposit ends before the others: move the money elsewhere, or take the same deposit again. */
  whenItEnds: 'elsewhere' | 'again';
}

export interface TdCompareRow {
  id: string;
  label: string;
  kind: 'offer' | 'elsewhere';
  /** End of the first term. Null for the money left where it is. */
  endsOn: ISODate | null;
  /** How many times in a row the deposit is taken. */
  terms: number;
  interestCents: Cents;
  afterTaxCents: Cents;
  /** The yearly return over the whole comparison, as if interest were added once a year. */
  returnPercent: number;
  afterTaxReturnPercent: number;
  /** After tax, against leaving the money where it is. */
  aheadCents: Cents;
  highest: boolean;
  /**
   * The lowest rate elsewhere (once this deposit ends, or throughout for money left where it is) at which
   * this option earns at least as much as every other. Null when no such rate decides it.
   */
  breakEvenPercent: number | null;
}

export interface TdComparison {
  endDate: ISODate;
  days: number;
  /** Most after-tax interest first. */
  rows: TdCompareRow[];
  assumptions: string[];
}

export const MAX_TD_RATE = 30;
const MAX_TERM = { months: 120, days: 3660 };

/** What is wrong with an offer, or null if it can be compared. Blank offers are simply not ready yet. */
export function offerProblem(o: TdOffer): 'blank' | string | null {
  if (o.annualRatePercent === null || o.term === null) return 'blank';
  if (o.annualRatePercent < 0 || o.annualRatePercent > MAX_TD_RATE) return `Enter a rate between 0% and ${MAX_TD_RATE}%.`;
  if (!Number.isInteger(o.term) || o.term < 1) return `Enter the term as a whole number of ${o.termUnit}.`;
  return o.term > MAX_TERM[o.termUnit] ? 'Enter a term of 10 years or less.' : null;
}

export const offerEnd = (o: Pick<TdOffer, 'term' | 'termUnit'>, start: ISODate, times = 1): ISODate =>
  (o.termUnit === 'months' ? addMonths(start, o.term! * times) : addDays(start, o.term! * times));

export const offerLabel = (o: TdOffer): string =>
  [o.name.trim(), `${o.term} ${o.term === 1 ? o.termUnit.slice(0, -1) : o.termUnit} at ${o.annualRatePercent}%`].filter(Boolean).join(' · ');

interface Flow { date: ISODate; cents: Cents }
/** The rate elsewhere, and a different one it might change to from a date. */
interface RatePath { now: number; from?: ISODate; then?: number }

/** Interest on money arriving on different days: worked out daily, added on the first of each month and on the last day. */
function interestOn(flows: Flow[], end: ISODate, rate: RatePath): Cents {
  const arriving = flows.filter((f) => f.date < end).sort((a, b) => a.date.localeCompare(b.date));
  if (!arriving.length) return 0;
  const start = arriving[0].date;
  const credits = new Set(eachMonthStart(start, end).concat(end));
  const dates = new Set([...arriving.map((f) => f.date), ...credits, ...(rate.from && rate.from < end ? [rate.from] : [])]);
  let prev = start, balance = 0, accrued = 0, total = 0;
  for (const d of [...dates].filter((x) => x >= start).sort()) {
    const percent = rate.from && prev >= rate.from ? rate.then! : rate.now;
    accrued += (balance * percent * diffDays(prev, d)) / 36500;
    if (credits.has(d)) {
      const added = roundCents(accrued);
      balance += added;
      total += added;
      accrued = 0;
    }
    balance += arriving.filter((f) => f.date === d).reduce((a, f) => a + f.cents, 0);
    prev = d;
  }
  return total;
}

export function compareTermDeposits(input: TdCompareInput): TdComparison | null {
  const { amountCents, startDate, elsewhere, taxPercent } = input;
  const offers = input.offers.filter((o) => offerProblem(o) === null);
  if (!offers.length || amountCents <= 0) return null;
  const endDate = maxDate(...offers.map((o) => offerEnd(o, startDate)));
  const days = diffDays(startDate, endDate);
  const kept = 1 - taxPercent / 100;
  const elsewhereKept = elsewhere.kind === 'offset' ? 1 : kept;

  /** Interest from the deposits themselves is fixed; `flows` is what they pay out, and when. */
  const options = offers.map((o) => {
    const flows: Flow[] = [];
    let principal = amountCents, interest = 0, from = startDate, terms = 0;
    do {
      const to = offerEnd(o, startDate, ++terms);
      const s = tdSchedule({ id: o.id, institution: '', principalCents: principal, startDate: from, maturityDate: to, annualRatePercent: o.annualRatePercent!, interestFrequency: o.interestFrequency, interestHandling: o.interestHandling });
      for (const p of s.payments) if (p.paidOut) flows.push({ date: p.date, cents: p.interestCents });
      interest += s.totalInterestCents;
      principal = s.maturityValueCents;
      from = to;
    } while (input.whenItEnds === 'again' && offerEnd(o, startDate, terms + 1) <= endDate);
    return { id: o.id, label: offerLabel(o), kind: 'offer' as TdCompareRow['kind'], endsOn: offerEnd(o, startDate) as ISODate | null, terms, interest, flows: [...flows, { date: from, cents: principal }] };
  });
  options.push({
    id: 'elsewhere', label: `Keep it in ${elsewhere.kind === 'offset' ? 'the offset account' : 'savings'} at ${elsewhere.annualRatePercent}%`, kind: 'elsewhere',
    endsOn: null, terms: 0, interest: 0, flows: [{ date: startDate, cents: amountCents }],
  });
  const afterTax = (o: (typeof options)[number], rate: RatePath) => roundCents(o.interest * kept + interestOn(o.flows, endDate, rate) * elsewhereKept);

  /**
   * The lowest rate elsewhere from `from` on, to two decimals, at which an option earns at least as much
   * as every other. The rate changes for all of them, because any of them could have money there by then.
   */
  const breakEven = (o: (typeof options)[number], from: ISODate): number | null => {
    const leads = (then: number) => {
      const rate = { now: elsewhere.annualRatePercent, from, then };
      const mine = afterTax(o, rate);
      return options.every((x) => x === o || afterTax(x, rate) <= mine);
    };
    if (leads(0) || !leads(MAX_TD_RATE)) return null;
    let low = 0, high = MAX_TD_RATE * 100;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (leads(mid / 100)) high = mid; else low = mid;
    }
    return high / 100;
  };

  const all = options.map((o) => {
    const rate = { now: elsewhere.annualRatePercent };
    // Taking the deposit again fixes what the money does next, so there is no rate to look for.
    const changes = o.kind === 'elsewhere' ? startDate : o.terms === 1 && o.endsOn! < endDate ? o.endsOn : null;
    return { id: o.id, label: o.label, kind: o.kind, endsOn: o.endsOn, terms: o.terms, interestCents: o.interest + interestOn(o.flows, endDate, rate), afterTaxCents: afterTax(o, rate), breakEvenPercent: changes ? breakEven(o, changes) : null };
  }).sort((a, b) => b.afterTaxCents - a.afterTaxCents);
  const stay = all.find((o) => o.kind === 'elsewhere')!;
  const yearly = (interest: Cents) => (Math.pow(1 + interest / amountCents, 365 / days) - 1) * 100;

  return {
    endDate, days,
    rows: all.map((o) => ({
      ...o,
      returnPercent: yearly(o.interestCents), afterTaxReturnPercent: yearly(o.afterTaxCents),
      aheadCents: o.afterTaxCents - stay.afterTaxCents,
      highest: o.afterTaxCents === all[0].afterTaxCents,
    })),
    assumptions: [
      `${formatMoney(amountCents)} from ${formatDate(startDate)}, compared on ${formatDate(endDate)}, when the longest offer ends (${days} days).`,
      'Term deposit interest = balance × rate × days ÷ 365 for each interest period.',
      `Interest that is paid out, and money from a deposit that has ended, ${elsewhere.kind === 'offset' ? `goes to the offset account and saves home loan interest at ${elsewhere.annualRatePercent}% a year` : `goes to savings at ${elsewhere.annualRatePercent}% a year`}, worked out daily and added monthly. That rate is assumed not to change.`,
      ...(input.whenItEnds === 'again' ? ['A shorter deposit is taken again at the same rate and length for as long as a full term fits. The bank’s rate then may be different.'] : []),
      'Return a year is the yearly rate that gives the same interest over the whole comparison, with interest added once a year.',
      ...(taxPercent > 0 ? [`Tax is ${taxPercent}% of the interest and is assumed to be paid from other money.${elsewhere.kind === 'offset' ? ' Home loan interest saved by an offset account is not taxed.' : ''}`] : ['Tax is left out.']),
    ],
  };
}
