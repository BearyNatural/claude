import { useMemo, useState } from 'react';
import { useApi } from '../lib/api';
import { Badge, Callout, Card, DataTable, DateField, DateText, Explain, Loading, Money, MoneyField, NumberField, SelectField, TextField } from '../components/ui';
import { todayLocal, useAccounts } from '../components/pickers';
import { CASH_TYPES } from '@domain/accounts';
import { addMonths, diffMonths, financialYearOf, previousFy } from '@domain/dates';
import { TdCompareInput, TdCompareRow, TdOffer, compareTermDeposits, offerEnd, offerProblem } from '@domain/planning/termDepositCompare';

/** Money that could go into a deposit: one that is about to mature, or an account's balance. */
interface Source {
  value: string;
  label: string;
  group: string;
  amountCents: number;
  startDate: string;
  elsewhere?: Elsewhere;
  /** The deposit's current terms, as a first offer to compare. */
  current?: Offer;
}
interface Elsewhere { kind: 'savings' | 'offset'; rate: number | null; from?: string }
interface Offer extends TdOffer { current?: boolean }

const PAID = [
  { value: 'at-maturity/paid-out', label: 'At the end' },
  { value: 'monthly/paid-out', label: 'Monthly, paid out' }, { value: 'monthly/compound', label: 'Monthly, added to the deposit' },
  { value: 'quarterly/paid-out', label: 'Quarterly, paid out' }, { value: 'quarterly/compound', label: 'Quarterly, added to the deposit' },
  { value: 'annually/paid-out', label: 'Yearly, paid out' }, { value: 'annually/compound', label: 'Yearly, added to the deposit' },
];

let made = 0;
const newOffer = (term: number | null): Offer => ({ id: `offer-${++made}`, name: '', annualRatePercent: null, term, termUnit: 'months', interestFrequency: 'at-maturity', interestHandling: 'paid-out' });
const percent = (n: number) => `${n.toFixed(2)}%`;

/** Gathers what Geranium already knows, so the form opens filled in. */
export function TermDepositCalc() {
  const today = todayLocal();
  const fy = financialYearOf(today);
  const { accounts, loading } = useAccounts();
  const deposits = useApi('termDeposits.list', undefined, []);
  const loans = useApi('loans.list', undefined, []);
  const settings = useApi('settings.get', undefined, []);
  const tax = useApi('tax.estimate', { fy }, [fy]);
  const lastTax = useApi('tax.estimate', { fy: previousFy(fy) }, [fy]);
  if (loading || [deposits, loans, settings, tax, lastTax].some((q) => !q.data && !q.error)) return <Loading />;

  const open = accounts.filter((a) => a.status === 'active');
  const best = open.filter((a) => (a.type === 'savings' || a.type === 'high-interest-savings') && a.interestRate).sort((a, b) => b.interestRate! - a.interestRate!)[0];
  const savings: Elsewhere = best ? { kind: 'savings', rate: best.interestRate, from: `The rate recorded for ${best.name}.` }
    : { kind: 'savings', rate: settings.data?.forecast.savingsInterestPercent ?? null, from: 'From your forecast assumptions. Use the rate your account really pays.' };

  const maturing = (deposits.data?.deposits ?? []).filter((d) => d.status === 'active').map((d): Source => {
    const months = diffMonths(d.startDate, d.maturityDate);
    const whole = months > 0 && addMonths(d.startDate, months) === d.maturityDate;
    return {
      value: `deposit:${d.id}`, label: `${d.institution}${d.name ? ` ${d.name}` : ''}`, group: 'When a term deposit matures',
      amountCents: d.schedule.maturityValueCents, startDate: d.maturityDate > today ? d.maturityDate : today, elsewhere: savings,
      current: { ...newOffer(whole ? months : d.schedule.termDays), termUnit: whole ? 'months' : 'days', name: d.institution, annualRatePercent: d.annualRatePercent, interestFrequency: d.interestFrequency, interestHandling: d.interestHandling, current: true },
    };
  }).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const held = open.filter((a) => CASH_TYPES.includes(a.type) && (a.balance?.balanceCents ?? 0) > 0).sort((a, b) => b.balance!.balanceCents - a.balance!.balanceCents).map((a): Source => {
    const loan = loans.data?.find((l) => l.offsetAccountId === a.id);
    return {
      value: `account:${a.id}`, label: a.name, group: 'From an account', amountCents: a.balance!.balanceCents, startDate: today,
      elsewhere: loan ? { kind: 'offset', rate: loan.ratePercent, from: `The rate on ${loan.name}.` } : a.interestRate !== null ? { kind: 'savings', rate: a.interestRate, from: `The rate recorded for ${a.name}.` } : savings,
    };
  });
  // Part of a year understates the rate, so last year's is used if it was higher.
  const taxRate = Math.max(0, ...[tax.data, lastTax.data].map((t) => (t && t.taxableIncomeCents > 0 ? t.marginalRatePercent : 0)));
  return <Compare sources={[...maturing, ...held]} start={maturing[0] ?? held[0]} savings={savings} taxRate={taxRate} />;
}

function Compare({ sources, start, savings, taxRate }: { sources: Source[]; start?: Source; savings: Elsewhere; taxRate: number }) {
  const [source, setSource] = useState(start?.value ?? 'own');
  const [amount, setAmount] = useState<number | null>(start?.amountCents ?? 10_000_00);
  const [date, setDate] = useState<string | null>(start?.startDate ?? todayLocal());
  const [elsewhere, setElsewhere] = useState<Elsewhere>(start?.elsewhere ?? savings);
  const [tax, setTax] = useState<number | null>(taxRate);
  const [whenItEnds, setWhenItEnds] = useState<TdCompareInput['whenItEnds']>('elsewhere');
  const [offers, setOffers] = useState<Offer[]>(() => [...(start?.current ? [start.current] : []), newOffer(6), newOffer(12)]);

  const choose = (value: string) => {
    setSource(value);
    const s = sources.find((x) => x.value === value);
    if (!s) return;
    setAmount(s.amountCents);
    setDate(s.startDate);
    setElsewhere(s.elsewhere ?? savings);
    // Offers typed in stay. The current deposit's own terms go with the deposit.
    setOffers((list) => [...(s.current ? [s.current] : []), ...list.filter((o) => !o.current)]);
  };
  const change = (id: string, next: Partial<Offer>) => setOffers((list) => list.map((o) => (o.id === id ? { ...o, ...next, current: false } : o)));

  const offset = elsewhere.kind === 'offset';
  const problem = !amount || amount <= 0 ? 'Enter the amount to deposit.' : !date ? 'Enter the start date.'
    : elsewhere.rate === null || elsewhere.rate < 0 || elsewhere.rate > 30 ? `Enter ${offset ? 'the home loan rate' : 'the savings rate'}, between 0% and 30%. Use 0 if it earns nothing.`
      : (tax ?? 0) < 0 || (tax ?? 0) > 70 ? 'Enter a tax rate between 0% and 70%.' : null;
  const result = useMemo(() => (problem ? null : compareTermDeposits({ amountCents: amount!, startDate: date!, offers, elsewhere: { kind: elsewhere.kind, annualRatePercent: elsewhere.rate! }, taxPercent: tax ?? 0, whenItEnds })), [problem, amount, date, offers, elsewhere, tax, whenItEnds]);

  return (
    <div className="stack-lg">
      <Card title="The money" sub="Filled in from your records where possible. Change anything that isn’t right.">
        <div className="form-grid">
          {sources.length > 0 && <SelectField label="Money from" value={source} onChange={choose} options={[...sources.map(({ value, label, group }) => ({ value, label, group })), { value: 'own', label: 'An amount I enter', group: 'Other' }]} />}
          <MoneyField label="Amount to deposit" cents={amount} onChange={setAmount} />
          <DateField label="Start date" value={date} onChange={setDate} />
          <SelectField label="Without a deposit, it would be in" value={elsewhere.kind} onChange={(kind) => setElsewhere(kind === 'savings' ? savings : { kind, rate: sources.find((s) => s.elsewhere?.kind === 'offset')?.elsewhere?.rate ?? null })} options={[{ value: 'savings', label: 'A savings account' }, { value: 'offset', label: 'A home loan offset account' }]} />
          <NumberField label={offset ? 'Home loan rate' : 'Savings rate'} suffix="% a year" value={elsewhere.rate} onChange={(rate) => setElsewhere({ kind: elsewhere.kind, rate })} hint={elsewhere.from ?? (offset ? 'Money in an offset account saves interest at this rate.' : 'Include bonus interest only if you will meet its conditions.')} />
          <NumberField label="Tax on interest" suffix="%" value={tax} onChange={setTax} hint={taxRate > 0 && tax === taxRate ? 'Your estimated rate from the Tax screen, with the Medicare levy. Use 0 to leave tax out.' : 'Your top tax rate plus the Medicare levy. Use 0 to leave tax out.'} />
          <SelectField label="If a deposit ends before the others" value={whenItEnds} onChange={setWhenItEnds} options={[{ value: 'elsewhere', label: offset ? 'The money goes to the offset account' : 'The money goes to savings' }, { value: 'again', label: 'Take the same deposit again' }]} />
        </div>
      </Card>

      <Card title="Term deposit offers" sub="Enter the rate and term from each bank’s offer. Geranium doesn’t look rates up.">
        <div className="stack">
          {offers.map((o, n) => {
            const wrong = offerProblem(o);
            return (
              <fieldset key={o.id} className="offer">
                <legend>Offer {n + 1}</legend>
                <div className="form-grid">
                  <TextField label="Bank (optional)" value={o.name} maxLength={60} onChange={(name) => change(o.id, { name })} />
                  <NumberField label="Interest rate" suffix="% a year" value={o.annualRatePercent} onChange={(annualRatePercent) => change(o.id, { annualRatePercent })} hint={o.current ? 'The rate you have now. Check what the bank is offering for a new deposit.' : undefined} />
                  <NumberField label="Term" step="1" value={o.term} onChange={(term) => change(o.id, { term })} hint={date && !wrong ? <>Ends <DateText date={offerEnd(o, date)} /></> : undefined} />
                  <SelectField label="Term is in" value={o.termUnit} onChange={(termUnit) => change(o.id, { termUnit })} options={[{ value: 'months', label: 'Months' }, { value: 'days', label: 'Days' }]} />
                  <SelectField label="Interest is paid" value={`${o.interestFrequency}/${o.interestHandling}`} options={PAID}
                    onChange={(v) => { const [interestFrequency, interestHandling] = v.split('/') as [Offer['interestFrequency'], Offer['interestHandling']]; change(o.id, { interestFrequency, interestHandling }); }} />
                </div>
                {wrong && wrong !== 'blank' && <div className="field"><div className="error">{wrong}</div></div>}
                {offers.length > 1 && <button className="btn btn-ghost btn-sm" onClick={() => setOffers(offers.filter((x) => x.id !== o.id))}>Remove offer {n + 1}</button>}
              </fieldset>
            );
          })}
          <div><button className="btn" disabled={offers.length >= 10} onClick={() => setOffers([...offers, newOffer(null)])}>Add another offer</button></div>
        </div>
      </Card>

      {problem ? <Callout kind="neutral">{problem}</Callout> : !result ? <Callout kind="neutral">Enter the rate and term of at least one offer to see how it compares.</Callout> : (
        <Card title={<>What each option earns by <DateText date={result.endDate} /></>} sub="Every option is measured to the day the longest offer ends, highest first.">
          <div className="stack">
            <Summary rows={result.rows} offset={offset} taxed={!!tax} />
            <DataTable rows={result.rows} rowKey={(r) => r.id} columns={[
              { key: 'o', header: 'Option', render: (r) => <div style={{ minWidth: 190 }}><strong>{r.label}</strong> {r.highest && <Badge kind="ok">Highest</Badge>}<Note row={r} end={result.endDate} offset={offset} /></div> },
              { key: 'i', header: 'Interest', num: true, render: (r) => <Money cents={r.interestCents} /> },
              ...(tax ? [{ key: 't', header: 'After tax', num: true, render: (r: TdCompareRow) => <Money cents={r.afterTaxCents} /> }] : []),
              { key: 'r', header: 'Return a year', num: true, render: (r) => <>{percent(r.returnPercent)}{!!tax && <div className="muted small">{percent(r.afterTaxReturnPercent)} after tax</div>}</> },
              { key: 'a', header: offset ? 'Against the offset' : 'Against savings', num: true, render: (r) => (r.kind === 'elsewhere' ? '—' : <Money cents={r.aheadCents} signed />) },
            ]} />
            <Explain><ul>{result.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></Explain>
            <Callout kind="neutral">A term deposit locks the money away. Taking it out early usually means giving notice and losing some of the interest. This compares only the figures entered here; it isn’t a recommendation.</Callout>
          </div>
        </Card>
      )}
    </div>
  );
}

function Summary({ rows, offset, taxed }: { rows: TdCompareRow[]; offset: boolean; taxed: boolean }) {
  const top = rows.filter((r) => r.highest);
  const next = rows.find((r) => !r.highest);
  const where = offset ? 'the offset account' : 'savings';
  const after = taxed ? ' after tax' : '';
  const that = taxed ? 'After tax, that is' : 'That is';
  if (top.length > 1) return <p>{top.map((r) => r.label).join(' and ')} earn the same{after}{next ? ', more than the rest' : ''}.</p>;
  if (top[0].kind === 'elsewhere') return <p>None of these offers earns more than keeping the money in {where}. The closest is {next!.label}, which earns <Money cents={-next!.aheadCents} /> less{after}.</p>;
  return <p><strong>{top[0].label}</strong> earns the most. {that} <Money cents={top[0].aheadCents} /> more than keeping the money in {where}{next && next.kind !== 'elsewhere' ? <>, and <Money cents={top[0].afterTaxCents - next.afterTaxCents} /> more than {next.label}</> : ''}.</p>;
}

/** What happens to an option along the way, and the rate that would change where it comes. */
function Note({ row: r, end, offset }: { row: TdCompareRow; end: string; offset: boolean }) {
  const early = r.endsOn !== null && r.endsOn < end;
  const rate = r.breakEvenPercent === null ? null : percent(r.breakEvenPercent);
  const its = offset ? 'the home loan rate' : 'the savings rate';
  return (
    <div className="muted small">
      {early && (r.terms > 1 ? <>Taken {r.terms} times in a row, first ending <DateText date={r.endsOn} />. The rate may be different each time. </> : <>Ends <DateText date={r.endsOn} />. </>)}
      {r.kind === 'elsewhere' && 'This rate can change at any time. '}
      {rate && r.kind === 'offer' && (r.highest ? `Stays highest if ${its} is at least ${rate} after that.` : `Would be highest if ${its} were at least ${rate} after that.`)}
      {rate && r.kind === 'elsewhere' && (r.highest ? `Stays highest if it averages at least ${rate}.` : `It would be highest if it averaged at least ${rate}.`)}
    </div>
  );
}
