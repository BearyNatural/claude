import { describe, expect, it } from 'vitest';
import { TdCompareInput, TdOffer, compareTermDeposits, offerProblem } from '@domain/planning/termDepositCompare';

const offer = (id: string, term: number | null, rate: number | null, over: Partial<TdOffer> = {}): TdOffer =>
  ({ id, name: '', annualRatePercent: rate, term, termUnit: 'months', interestFrequency: 'at-maturity', interestHandling: 'paid-out', ...over });
const input = (over: Partial<TdCompareInput> = {}): TdCompareInput =>
  ({ amountCents: 100_000_00, startDate: '2027-01-01', offers: [], elsewhere: { kind: 'savings', annualRatePercent: 4 }, taxPercent: 0, whenItEnds: 'elsewhere', ...over });
const row = (i: TdCompareInput, id: string) => compareTermDeposits(i)!.rows.find((r) => r.id === id)!;

/** Savings by hand: whole months at rate × days ÷ 365, from the first of the month. */
const months = (cents: number, rate: number, days: number[]) => days.reduce((b, d) => b + Math.round((b * rate * d) / 36500), cents) - cents;
const YEAR = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

describe('comparing term deposits', () => {
  it('measures every option to the day the longest one ends', () => {
    const c = compareTermDeposits(input({ offers: [offer('six', 6, 4.6), offer('year', 12, 4.5, { name: ' Bank B ' })] }))!;
    expect(c).toMatchObject({ endDate: '2028-01-01', days: 365 });
    expect(c.rows.map((r) => r.id)).toEqual(['year', 'six', 'elsewhere']);
    const [year, six, stay] = c.rows;
    expect(year).toMatchObject({ label: 'Bank B · 12 months at 4.5%', interestCents: 4_500_00, highest: true, breakEvenPercent: null });
    expect(year.returnPercent).toBeCloseTo(4.5, 8);
    // Six months in the deposit (181 days), then the deposit and its interest in savings.
    const first = Math.round((100_000_00 * 4.6 * 181) / 36500);
    expect(six.interestCents).toBe(first + months(100_000_00 + first, 4, YEAR.slice(6)));
    expect(six).toMatchObject({ endsOn: '2027-07-01', terms: 1, highest: false });
    expect(stay.interestCents).toBe(months(100_000_00, 4, YEAR));
    expect(year.aheadCents).toBe(4_500_00 - stay.interestCents);
    expect(stay.aheadCents).toBe(0);
  });

  it('gives the savings rate that would change the order, for every option at once', () => {
    const base = input({ offers: [offer('six', 6, 4.6), offer('year', 12, 4.5)] });
    const need = row(base, 'six').breakEvenPercent!;
    expect(need).toBeGreaterThan(4.2);
    expect(need).toBeLessThan(4.4);
    // At 4.6% nothing is paid out early, so a rate that applies all year gives the same answer as one that starts in July.
    const at = (r: number) => compareTermDeposits({ ...base, elsewhere: { kind: 'savings', annualRatePercent: r } })!.rows.find((r2) => r2.id === 'six')!;
    expect(at(need).highest).toBe(true);
    expect(at(need - 0.01).highest).toBe(false);
    // Savings overtakes only by beating the six-month deposit too, whose money also moves to the higher rate.
    const save = row(base, 'elsewhere').breakEvenPercent!;
    const rate = (r: number) => compareTermDeposits({ ...base, elsewhere: { kind: 'savings', annualRatePercent: r } })!.rows.find((r2) => r2.id === 'elsewhere')!;
    expect(rate(save).highest).toBe(true);
    expect(rate(save - 0.01).highest).toBe(false);
    expect(save).toBeCloseTo(4.56, 1);
    // One deposit alone: savings credited monthly needs a little less than 4.5% to match it.
    expect(row(input({ offers: [offer('year', 12, 4.5)] }), 'elsewhere').breakEvenPercent).toBe(4.41);
  });

  it('says nothing about a rate that would not decide it', () => {
    // Both end on the same day, so the savings rate after that can't put the lower one ahead.
    const same = input({ offers: [offer('low', 6, 4.35), offer('high', 6, 4.7), offer('year', 12, 4.5)] });
    expect(row(same, 'low').breakEvenPercent).toBeNull();
    // The highest one could be overtaken by the longer deposit, but not by savings, which would fall as well.
    const lead = row({ ...same, elsewhere: { kind: 'savings', annualRatePercent: 4.4 } }, 'high');
    expect(lead.highest).toBe(true);
    expect(lead.breakEvenPercent).toBeGreaterThan(4.1);
    expect(lead.breakEvenPercent).toBeLessThan(4.3);
    expect(row(input({ offers: [offer('six', 6, 9), offer('year', 12, 4)] }), 'six').breakEvenPercent).toBeNull(); // ahead even at 0%
    expect(row(input({ offers: [offer('long', 365, 9, { termUnit: 'days' }), offer('short', 364, 1, { termUnit: 'days' })] }), 'short').breakEvenPercent).toBeNull();
    expect(row(input({ whenItEnds: 'again', offers: [offer('six', 6, 4.6), offer('year', 12, 4.5)] }), 'six')).toMatchObject({ terms: 2, breakEvenPercent: null });
  });

  it('can take a shorter deposit again while a full term still fits', () => {
    const base = input({ whenItEnds: 'again', offers: [offer('five', 5, 4.6), offer('year', 12, 4.5)] });
    const five = row(base, 'five');
    expect(five).toMatchObject({ terms: 2, endsOn: '2027-06-01' });
    const first = Math.round((100_000_00 * 4.6 * 151) / 36500);
    const second = Math.round(((100_000_00 + first) * 4.6 * 153) / 36500);
    expect(five.interestCents).toBe(first + second + months(100_000_00 + first + second, 4, [30, 31]));
    // A deposit started on the 31st keeps to month ends instead of drifting.
    expect(row(input({ whenItEnds: 'again', startDate: '2027-01-31', offers: [offer('one', 1, 4), offer('three', 3, 4)] }), 'one').terms).toBe(3);
  });

  it('counts interest paid out along the way as going into savings', () => {
    const rows = (elsewhere: number) => compareTermDeposits(input({ elsewhere: { kind: 'savings', annualRatePercent: elsewhere }, offers: [
      offer('out', 12, 4.5, { interestFrequency: 'monthly' }), offer('added', 12, 4.5, { interestFrequency: 'monthly', interestHandling: 'compound' }), offer('end', 12, 4.5)] }))!.rows;
    const by = (rs: ReturnType<typeof rows>, id: string) => rs.find((r) => r.id === id)!.interestCents;
    expect(by(rows(0), 'out')).toBe(YEAR.reduce((a, d) => a + Math.round((100_000_00 * 4.5 * d) / 36500), 0));
    expect(Math.abs(by(rows(4.5), 'out') - by(rows(4.5), 'added'))).toBeLessThan(10);
    expect(rows(4).map((r) => r.id)).toEqual(['added', 'out', 'end', 'elsewhere']);
  });

  it('takes tax off interest but not off home loan interest saved by an offset account', () => {
    const base = input({ taxPercent: 32, offers: [offer('year', 12, 5)] });
    const year = row(base, 'year');
    expect(year).toMatchObject({ interestCents: 5_000_00, afterTaxCents: 3_400_00, highest: true });
    expect(year.afterTaxReturnPercent).toBeCloseTo(3.4, 8);
    expect(row(base, 'elsewhere').afterTaxCents).toBe(Math.round(months(100_000_00, 4, YEAR) * 0.68));
    // The offset's rate is lower than the deposit's, yet it leaves more after tax.
    const offset = { ...base, elsewhere: { kind: 'offset' as const, annualRatePercent: 4 } };
    expect(row(offset, 'elsewhere')).toMatchObject({ highest: true, label: 'Keep it in the offset account at 4%', afterTaxCents: months(100_000_00, 4, YEAR) });
    expect(row(offset, 'year').aheadCents).toBeLessThan(0);
    expect(row(offset, 'elsewhere').breakEvenPercent).toBeCloseTo(3.36, 1);
  });

  it('marks equal options as equally high', () => {
    const c = compareTermDeposits(input({ offers: [offer('a', 12, 4.5), offer('b', 12, 4.5)] }))!;
    expect(c.rows.map((r) => r.highest)).toEqual([true, true, false]);
  });

  it('handles leaving it all in savings coming out highest, and rates of nothing', () => {
    expect(compareTermDeposits(input({ offers: [offer('a', 12, 3.5)] }))!.rows[0]).toMatchObject({ id: 'elsewhere', highest: true, aheadCents: 0 });
    const none = compareTermDeposits(input({ elsewhere: { kind: 'savings', annualRatePercent: 0 }, offers: [offer('a', 12, 0)] }))!;
    expect(none.rows.map((r) => [r.interestCents, r.returnPercent, r.highest])).toEqual([[0, 0, true], [0, 0, true]]);
  });

  it('waits for complete offers and says what is wrong with the others', () => {
    expect(compareTermDeposits(input({ offers: [offer('a', 6, null), offer('b', null, 4)] }))).toBeNull();
    expect(compareTermDeposits(input({ amountCents: 0, offers: [offer('a', 6, 4)] }))).toBeNull();
    expect(offerProblem(offer('a', 6, null))).toBe('blank');
    expect(offerProblem(offer('a', 6, 45))).toMatch(/between 0% and 30%/);
    expect(offerProblem(offer('a', 6.5, 4))).toMatch(/whole number of months/);
    expect(offerProblem(offer('a', 121, 4))).toMatch(/10 years/);
    expect(offerProblem(offer('a', 90, 4, { termUnit: 'days' }))).toBeNull();
  });
});
