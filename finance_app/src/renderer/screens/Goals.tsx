import { ReactNode, useEffect, useState } from 'react';
import { api, useApi, useAction } from '../lib/api';
import { useApp } from '../lib/app';
import { Badge, Callout, Card, Checkbox, DataTable, DateField, DateText, Dialog, Empty, ErrorText, Explain, Loading, Money, MoneyField, NumberField, Page, SelectField, Stat, TextField, useConfirm } from '../components/ui';
import { LineChart, Meter } from '../components/charts';
import { OutdatedBalances } from '../components/balances';
import { todayLocal, useAccounts } from '../components/pickers';
import { GOAL_TYPE_LABEL, GoalOneOff, GoalPart, GoalType, fillGoalFromAccounts, goalIncomeRate, goalRates, oneOffLabel, partsAhead, partsTotal, savingsAccountsWithoutGoal } from '@domain/planning/goals';
import { SAVINGS_TYPES, isLiability } from '@domain/accounts';
import { diffDays, formatDate } from '@domain/dates';
import { formatMoney } from '@domain/money';
import { FREQUENCY_LABEL, Frequency, PER_LABEL } from '@domain/periods';
import type { ApiOutput } from '../../main/api';
import type { AccountDTO } from '../../shared/types';

type Goal = ApiOutput<'goals.list'>[number];

interface Entry {
  out: boolean; payBack: boolean; label: string; date: string | null; amountCents: number | null; fromInvestments: boolean;
  id?: string; paidOn?: string | null;
  /** What is being edited, to put back if the change is cancelled. */
  was?: { part?: GoalPart; at?: number; oneOff?: GoalOneOff };
}

const newPartId = () => `part-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function GoalForm({ initial, account, goals, onClose }: { initial?: Goal; account?: AccountDTO; goals: Goal[]; onClose: () => void }) {
  const { accounts } = useAccounts();
  const { settings } = useApp();
  const forecast = settings?.forecast;
  const investmentReturn = forecast?.investmentReturnPercent ?? null;
  const [g, setG] = useState(() => fillGoalFromAccounts({
    id: initial?.id ?? '', name: initial?.name ?? '', type: (initial?.type ?? 'custom') as GoalType, targetCents: initial?.targetCents ?? 0, currentCents: initial?.accountIds.length ? 0 : initial?.currentCents ?? 0,
    targetDate: initial?.targetDate ?? null, contributionCents: initial?.contributionCents ?? 0, contributionFrequency: (initial?.contributionFrequency ?? 'monthly') as Frequency,
    annualRatePercent: initial?.annualRatePercent ?? 0, oneOffs: initial?.oneOffs ?? [], parts: initial?.parts ?? ([] as GoalPart[]), accountIds: initial?.accountIds ?? (account ? [account.id] : []),
    // Left blank, these follow the expected return and the type of goal.
    lowRatePercent: initial?.lowRatePercent ?? null, highRatePercent: initial?.highRatePercent ?? null, incomeRatePercent: initial?.incomeRatePercent ?? null,
    // A new goal starts with your forecast's wage growth, or 2.5% a year if that is not set.
    contributionIncreasePercent: initial ? initial.contributionIncreasePercent ?? 0 : forecast?.wageGrowthPercent || 2.5, targetInTodaysDollars: initial?.targetInTodaysDollars ?? false,
  }, account ? [account] : [], [], investmentReturn));
  // Fields being typed in stay as typed, even when cleared, instead of jumping back to the suggested figure.
  const [typed, setTyped] = useState<Partial<Record<'lowRatePercent' | 'highRatePercent' | 'incomeRatePercent', boolean>>>({});
  const rates = goalRates(g);
  const suggested = (key: 'lowRatePercent' | 'highRatePercent' | 'incomeRatePercent', label: string, suffix: string, auto: number, hint: string) => (
    <NumberField label={label} suffix={suffix} value={typed[key] ? g[key] : g[key] ?? auto} hint={hint}
      onChange={(v) => { setTyped({ ...typed, [key]: true }); setG({ ...g, [key]: v }); }} />
  );
  const pick = (ids: string[]) => accounts.filter((a) => ids.includes(a.id));
  const covered = pick(g.accountIds);
  const toggle = (id: string, on: boolean) => {
    const accountIds = on ? [...g.accountIds, id] : g.accountIds.filter((x) => x !== id);
    // Changing the accounts of a goal that already exists leaves its name and interest alone.
    setG({ ...(initial ? g : fillGoalFromAccounts(g, pick(accountIds), covered, investmentReturn)), accountIds });
  };
  // Savings, term deposits and investments first, then everyday accounts. Debts and property are left out.
  const choices = accounts
    .filter((a) => g.accountIds.includes(a.id) || (a.status === 'active' && !isLiability(a.type) && !['property', 'vehicle', 'other-asset'].includes(a.type)))
    .sort((a, b) => Number(SAVINGS_TYPES.includes(b.type)) - Number(SAVINGS_TYPES.includes(a.type)));
  const alsoIn = (id: string) => goals.filter((x) => x.id !== g.id && x.accountIds.includes(id)).map((x) => `“${x.name}”`).join(' and ');
  const investmentsCovered = covered.filter((a) => a.type === 'brokerage').length;
  // One set of boxes for everything that goes in or out along the way. Money out is a part of the target,
  // unless it is to be paid back: an emergency fund is usually topped up again, other goals pay for things.
  const [entry, setEntry] = useState<Entry | null>(null);
  const oo = entry ?? { out: true, payBack: g.type === 'emergency-fund', label: '', date: null, amountCents: null, fromInvestments: false };
  const setOo = (patch: Partial<Entry>) => setEntry({ ...oo, ...patch });
  const isPart = oo.out && !oo.payBack;
  const started = !!(oo.label.trim() || oo.date || oo.amountCents);
  const { restCents, partsCents, overCents } = partsTotal(g);
  type Draft = typeof g;
  const withParts = (x: Draft, parts: GoalPart[]): Draft => {
    // With no target typed in, the target is the total of the parts.
    const follows = x.targetCents === 0 || followsParts;
    setFollowsParts(follows);
    return { ...x, parts: partsAhead({ parts }).concat(parts.filter((p) => p.paidOn)), targetCents: follows ? partsTotal({ parts, targetCents: 0 }).partsCents : x.targetCents };
  };
  const [followsParts, setFollowsParts] = useState(false);
  const byDate = (list: GoalOneOff[]) => [...list].sort((a, b) => a.date.localeCompare(b.date));
  // An edited part keeps its place: parts without a date are paid for in the order listed.
  const putBack = (parts: GoalPart[], part: GoalPart) => { const at = oo.was?.at ?? parts.length; return [...parts.slice(0, at), part, ...parts.slice(at)]; };
  const withEntry = (x: Draft): Draft => {
    const missing = [isPart && !oo.label.trim() && '“What for”', !isPart && !oo.date && '“Date”', !oo.amountCents && '“Amount”'].filter(Boolean);
    if (missing.length) throw new Error(`Fill in ${missing.join(' and ')} for the amount you are adding, or clear it.`);
    if (oo.date && oo.date < todayLocal() && !oo.paidOn) throw new Error(isPart ? 'That date has passed. Choose a date from today on, or leave it blank.' : 'That one-off date has passed. Choose a date from today on: the balance already includes earlier amounts.');
    const fromInvestments = (oo.out && investmentsCovered > 0 && (oo.fromInvestments || investmentsCovered === covered.length)) || undefined;
    const amountCents = Math.abs(oo.amountCents!);
    if (isPart) return withParts(x, putBack(x.parts, { id: oo.id ?? newPartId(), name: oo.label.trim(), amountCents, date: oo.date, fromInvestments, paidOn: oo.paidOn }));
    return { ...x, oneOffs: byDate([...x.oneOffs, { date: oo.date!, amountCents: (oo.out ? -1 : 1) * amountCents, label: oo.label.trim() || undefined, fromInvestments }]) };
  };
  const addOneOff = useAction(async () => { setG(withEntry(g)); setEntry(null); });
  const editPart = (p: GoalPart) => { setEntry({ out: true, payBack: false, label: p.name, date: p.date ?? null, amountCents: p.amountCents, fromInvestments: !!p.fromInvestments, id: p.id, paidOn: p.paidOn, was: { part: p, at: g.parts.indexOf(p) } }); setG({ ...g, parts: g.parts.filter((x) => x.id !== p.id) }); };
  const editOneOff = (o: GoalOneOff, i: number, payBack = true) => { setEntry({ out: o.amountCents < 0, payBack, label: o.label ?? '', date: o.date, amountCents: Math.abs(o.amountCents), fromInvestments: !!o.fromInvestments, was: { oneOff: o } }); setG({ ...g, oneOffs: g.oneOffs.filter((_, j) => j !== i) }); };
  const clear = () => {
    const { part, oneOff } = oo.was ?? {};
    if (part) setG(withParts(g, putBack(g.parts, part)));
    if (oneOff) setG({ ...g, oneOffs: byDate([...g.oneOffs, oneOff]) });
    setEntry(null);
  };
  // Another goal for the same savings is often a step towards this one, so it can be brought in.
  const steps = goals.filter((x) => x.id !== g.id && x.type !== 'emergency-fund' && !x.parts.length && x.accountIds.some((a) => g.accountIds.includes(a)) && (g.targetCents === 0 || x.targetCents < g.targetCents) && !g.parts.some((p) => p.name === x.name));
  const save = useAction(async () => {
    if (!g.name.trim()) throw new Error('Give the goal a name.');
    // An amount still in the boxes counts, so it is not lost by choosing Save before Add.
    const final = started ? withEntry(g) : g;
    if (final.targetCents <= 0) throw new Error('Enter a target amount.');
    if (partsTotal(final).overCents) { setG(final); setEntry(null); throw new Error('The parts don’t fit in the target yet. Raise the target, or lower a part.'); }
    await api('goals.save', final);
    onClose();
  });
  return (
    <Dialog title={initial ? 'Edit goal' : 'New savings goal'} wide onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => save.run()}>Save</button></>}>
      <div className="stack">
        <div className="form-grid">
          <TextField label="Goal" value={g.name} onChange={(v) => setG({ ...g, name: v })} autoFocus />
          <SelectField label="Type" value={g.type} onChange={(v) => setG({ ...g, type: v })} options={Object.entries(GOAL_TYPE_LABEL).map(([value, label]) => ({ value: value as GoalType, label }))} />
          <MoneyField label="Target amount" cents={g.targetCents || null} onChange={(c) => { setFollowsParts(false); setG({ ...g, targetCents: c ?? 0 }); }} hint={followsParts ? 'The total of the parts below. Change it if you need more.' : undefined} />
          {g.accountIds.length > 0
            ? <Stat label="Saved so far" value={<Money cents={covered.reduce((sum, a) => sum + (a.balance?.balanceCents ?? 0), 0)} />} note={g.accountIds.length === 1 ? 'The balance of the account ticked below' : `The balances of the ${g.accountIds.length} accounts ticked below`} />
            : <MoneyField label="Saved so far" cents={g.currentCents} onChange={(c) => setG({ ...g, currentCents: c ?? 0 })} />}
          <DateField label="Target date (optional)" value={g.targetDate} onChange={(v) => setG({ ...g, targetDate: v })} />
          <MoneyField label="Regular contribution" cents={g.contributionCents} onChange={(c) => setG({ ...g, contributionCents: c ?? 0 })} />
          <SelectField label="How often" value={g.contributionFrequency} onChange={(v) => setG({ ...g, contributionFrequency: v })} options={(['weekly', 'fortnightly', 'monthly', 'quarterly', 'annually'] as Frequency[]).map((f) => ({ value: f, label: FREQUENCY_LABEL[f] }))} />
          <NumberField label="Contribution rises by" suffix="% a year" value={g.contributionIncreasePercent} onChange={(v) => setG({ ...g, contributionIncreasePercent: v ?? 0 })} hint="For expected pay rises, for example 2–3%. Use 0 to keep it the same." />
        </div>
        <Checkbox label="The target is in today’s dollars" checked={g.targetInTodaysDollars} onChange={(v) => setG({ ...g, targetInTodaysDollars: v })}
          hint={`The amount you need then rises with inflation${forecast ? ` (${forecast.inflationPercent}% a year)` : ''}, so it buys the same as the target would today.`} />
        <div>
          <h3>What it will pay for, and one-off amounts</h3>
          <p className="small muted">Break the target into parts, such as a block of land, then the plans, then the build, and see when you could afford each one. You can also add money once, such as a bonus. Money taken out stops earning from that date, and is also taken out of your cash-flow forecast.</p>
        </div>
        {(g.parts.length > 0 || g.oneOffs.length > 0) && (
          <ul className="list-plain small">
            {g.parts.map((p) => (
              <li key={p.id} className="row-between">
                <span>{p.name} · {p.paidOn ? <>paid for on <DateText date={p.paidOn} /></> : p.date ? <>by <DateText date={p.date} /></> : 'no date'} · <Money cents={p.amountCents} />{p.fromInvestments && ' · from investments'} <span className="muted">· counts towards the target</span></span>
                <span className="row">
                  <button className="btn btn-ghost btn-sm" disabled={started} onClick={() => editPart(p)}>Edit</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setG(withParts(g, g.parts.filter((x) => x.id !== p.id)))}>Remove</button>
                </span>
              </li>
            ))}
            {g.oneOffs.map((o, i) => (
              <li key={i} className="row-between">
                <span>{oneOffLabel(o)} · <DateText date={o.date} /> · <Money cents={o.amountCents} signed />{o.fromInvestments && ' · from investments'}{o.amountCents < 0 && <span className="muted"> · paid back, on top of the target</span>}</span>
                <span className="row">
                  {o.amountCents < 0 && <button className="btn btn-ghost btn-sm" disabled={started} onClick={() => editOneOff(o, i, false)}>Count towards the target</button>}
                  <button className="btn btn-ghost btn-sm" disabled={started} onClick={() => editOneOff(o, i)}>Edit</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setG({ ...g, oneOffs: g.oneOffs.filter((_, j) => j !== i) })}>Remove</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {g.parts.length > 0 && !overCents && restCents > 0 && <p className="small">The parts add up to <Money cents={partsCents} whole />. The other <Money cents={restCents} whole /> of the target is not in a part.</p>}
        {overCents > 0 && (
          <Callout kind="warn">
            The parts add up to <Money cents={partsCents} whole />, which is <Money cents={overCents} whole /> more than the target.{' '}
            <button className="btn btn-sm" onClick={() => setG({ ...g, targetCents: partsCents })}>Make the target <Money cents={partsCents} whole /></button>
          </Callout>
        )}
        {steps.map((x) => (
          <p key={x.id} className="small">
            Your goal “{x.name}” (<Money cents={x.targetCents} whole />{x.targetDate && <> by <DateText date={x.targetDate} /></>}) uses the same savings.{' '}
            <button className="btn btn-sm" onClick={() => setG(withParts(g, [...g.parts, { id: newPartId(), name: x.name, amountCents: x.targetCents, date: x.targetDate && x.targetDate >= todayLocal() ? x.targetDate : null }]))}>Make it a part of this goal</button>{' '}
            <span className="muted">You can delete the separate goal afterwards.</span>
          </p>
        ))}
        <div className="form-grid">
          <SelectField label="Money" value={oo.out ? 'out' : 'in'} onChange={(v) => setOo({ out: v === 'out' })} options={[{ value: 'out', label: 'Taken out' }, { value: 'in', label: 'Added' }]} />
          {oo.out && <SelectField label="Will you pay it back?" value={oo.payBack ? 'yes' : 'no'} onChange={(v) => setOo({ payBack: v === 'yes' })} options={[{ value: 'no', label: 'No, it is part of the target' }, { value: 'yes', label: 'Yes, on top of the target' }]}
            hint={oo.payBack ? 'You will save this amount again, so the full target is still there.' : 'It counts towards the target, even after you have paid for it.'} />}
          <TextField label="What for" value={oo.label} maxLength={100} onChange={(v) => setOo({ label: v })} placeholder={!oo.out ? 'e.g. Bonus' : oo.payBack ? 'e.g. Car repairs' : 'e.g. Block of land'} />
          <MoneyField label="Amount" cents={oo.amountCents} onChange={(c) => setOo({ amountCents: c })} />
          <DateField label={isPart ? 'Needed by (optional)' : 'Date'} value={oo.date} onChange={(v) => setOo({ date: v })} hint={isPart ? 'Leave blank to see when you could afford it. The money then stays in savings.' : undefined} />
          {oo.out && investmentsCovered > 0 && investmentsCovered < covered.length && (
            <SelectField label="Taken from" value={oo.fromInvestments ? 'investments' : 'cash'} onChange={(v) => setOo({ fromInvestments: v === 'investments' })} options={[{ value: 'cash', label: 'Cash and savings' }, { value: 'investments', label: 'Investments (sold)' }]} />
          )}
        </div>
        <div className="row"><button className="btn" disabled={!started} onClick={() => addOneOff.run()}>{oo.was ? 'Update this amount' : 'Add this amount'}</button>{started && <button className="btn btn-ghost" onClick={clear}>{oo.was ? 'Cancel this change' : 'Clear'}</button>}</div>
        <ErrorText error={addOneOff.error} />
        <h3>Return you expect</h3>
        <div className="form-grid">
          {suggested('lowRatePercent', 'Conservative', '% a year', rates.conservative, 'If things go worse than expected.')}
          <NumberField label="Expected" suffix="% a year" value={g.annualRatePercent} onChange={(v) => setG({ ...g, annualRatePercent: v ?? 0 })} hint="Interest or growth. An assumption, not a promise. Use 0 if unsure." />
          {suggested('highRatePercent', 'Optimistic', '% a year', rates.optimistic, 'If things go better than expected.')}
          {suggested('incomeRatePercent', 'Yearly income', '% of the balance', goalIncomeRate(g), 'What you would live on each year once it is reached, e.g. 4%. Use 0 to leave it out.')}
        </div>
        {choices.length > 0 && (
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ padding: 0 }}><h3>Accounts that count towards this goal</h3></legend>
            <p className="small muted">Tick one or more and their balances are added together. Leave them all unticked to enter the amount yourself.</p>
            <div className="form-grid" style={{ marginTop: 8 }}>
              {choices.map((a) => (
                <Checkbox key={a.id} label={a.name} checked={g.accountIds.includes(a.id)} onChange={(on) => toggle(a.id, on)}
                  hint={<>{a.balance ? <><Money cents={a.balance.balanceCents} /> at {formatDate(a.balance.date)}</> : 'No balance yet'}{alsoIn(a.id) && <> · also counted in {alsoIn(a.id)}</>}</>} />
              ))}
            </div>
          </fieldset>
        )}
        <ErrorText error={save.error} />
      </div>
    </Dialog>
  );
}

/** Inflation is shared by every goal and the forecast. */
function InflationAssumption() {
  const { settings, setSettings, toast } = useApp();
  const current = settings?.forecast.inflationPercent ?? null;
  const [value, setValue] = useState(current);
  useEffect(() => setValue(current), [current]);
  const save = useAction(async () => {
    if (value === null || value < -20 || value > 50) throw new Error('Enter inflation between -20% and 50%.');
    setSettings(await api('settings.update', { forecast: { ...settings!.forecast, inflationPercent: value } }));
    toast('Inflation saved for your goals and forecast.', 'success');
  });
  if (current === null) return null;
  return (
    <Card title="Inflation" sub="Used to show amounts in today’s dollars, for every goal and your forecast.">
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <NumberField label="Prices rise by" suffix="% a year" value={value} onChange={setValue} />
        <button className="btn" disabled={value === current || save.pending} onClick={() => save.run()}>Save</button>
      </div>
      <ErrorText error={save.error} />
    </Card>
  );
}

/** The amount needed goes up with inflation. */
const rising = (g: Goal) => !!g.targetInTodaysDollars && g.outlook.inflationPercent !== 0;

/** What each of the three returns leads to, side by side. */
function CaseTable({ g }: { g: Goal }) {
  const o = g.outlook;
  const cases = o.hasRange ? o.cases : o.cases.filter((c) => c.key === 'expected');
  // Purchasing power matters over years, not months.
  const last = [g.targetDate, ...cases.map((c) => c.projectedDate)].filter((d): d is string => !!d).sort().pop();
  const real = o.inflationPercent !== 0 && !!last && diffDays(todayLocal(), last) > 730;
  const income = o.incomeRatePercent > 0 && cases.some((c) => c.yearlyIncome);
  if (!o.hasRange && !real && !income) return null;
  const reached = g.projection.remainingCents === 0;
  type Case = (typeof cases)[number];
  const rows: { key: string; label: string; cell: (c: Case) => ReactNode; minor?: boolean }[] = [];
  if (!reached) rows.push({ key: 'r', label: 'Target reached', cell: (c) => (c.projectedDate ? <DateText date={c.projectedDate} /> : 'Not within 100 years') });
  if (cases.some((c) => c.onTargetDate)) {
    const paying = cases.some((c) => c.leftOnTargetDate !== c.onTargetDate?.cents);
    rows.push({ key: 't', label: paying ? `Saved by ${formatDate(g.targetDate)}, with the parts paid for` : `Balance on ${formatDate(g.targetDate)}`, cell: (c) => <Money cents={c.onTargetDate?.cents} whole /> });
    if (real) rows.push({ key: 'tt', label: 'in today’s dollars', minor: true, cell: (c) => <Money cents={c.onTargetDate?.todayCents} whole /> });
    if (paying) rows.push({ key: 'tl', label: 'still in your savings then', minor: true, cell: (c) => <Money cents={c.leftOnTargetDate} whole /> });
  }
  if (real && !reached && !g.targetInTodaysDollars) rows.push({ key: 'p', label: 'What the target buys, in today’s dollars', cell: (c) => <Money cents={c.target?.todayCents} whole /> });
  if (real && !reached && g.targetInTodaysDollars) rows.push({ key: 'p', label: 'Target by then, after inflation', cell: (c) => <Money cents={c.target?.cents} whole /> });
  if (income) {
    // Lead with today's dollars when the target is set in them; otherwise with the amount on the day.
    const today = real && !reached;
    const first = today && g.targetInTodaysDollars ? 'todayCents' : 'cents';
    rows.push({ key: 'i', label: `Yearly income once reached, at ${o.incomeRatePercent}%${first === 'todayCents' ? ', in today’s dollars' : ''}`, cell: (c) => <Money cents={c.yearlyIncome?.[first]} whole /> });
    if (today) rows.push({ key: 'ii', label: first === 'todayCents' ? 'in the dollars of that year' : 'in today’s dollars', minor: true, cell: (c) => <Money cents={c.yearlyIncome?.[first === 'todayCents' ? 'cents' : 'todayCents']} whole /> });
  }
  if (!rows.length) return null;
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="sr-only">Projections for {g.name}</caption>
        <thead><tr><th>If the return is</th>{cases.map((c) => <th key={c.key} className="num">{c.label}<div className="muted small">{c.ratePercent}% a year</div></th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.key}><td className={r.minor ? 'muted small' : undefined}>{r.label}</td>{cases.map((c) => <td key={c.key} className={`num ${r.minor ? 'muted small' : ''}`}>{r.cell(c)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** Dates for the three returns, written once when they are the same. */
const span = (dates: (string | null)[]) => {
  const known = dates.filter((d): d is string => !!d).sort();
  if (known.length < dates.length || known[0] === known[known.length - 1]) return null;
  return `${formatDate(known[0])} to ${formatDate(known[known.length - 1])}`;
};

/** What the target is made of, and when each part could be paid for. */
function Parts({ g, onPaid }: { g: Goal; onPaid: (p: GoalPart) => void }) {
  const o = g.outlook;
  if (!o.parts.length) return null;
  const today = todayLocal();
  return (
    <section className="stack" aria-label={`Parts of ${g.name}`}>
      <h3>What it will pay for</h3>
      <ul className="list-plain goal-parts">
        {o.parts.map((p) => {
          const t = p.timing?.expected;
          const range = p.timing && o.hasRange ? span([p.timing.conservative.affordableFrom, t!.affordableFrom, p.timing.optimistic.affordableFrom]) : null;
          const overdue = !p.paidOn && !!p.date && p.date < today;
          const late = !!t && !!p.date && (t.affordableFrom === null || t.affordableFrom > (overdue ? today : p.date));
          return (
            <li key={p.id} className="stack" style={{ gap: 2 }}>
              <div className="row-between"><strong>{p.name}</strong><strong><Money cents={p.amountCents} whole /></strong></div>
              <div className="row-between">
                <span className="small">
                  {p.paidOn ? <>On <DateText date={p.paidOn} /></> : (
                    <>{p.date && <>Needed by <DateText date={p.date} />. </>}{!t!.affordableFrom ? 'Not affordable within 100 years.' : t!.affordableFrom <= today ? 'You could afford it now.' : <>Affordable around <DateText date={t!.affordableFrom} />.</>}</>
                  )}
                </span>
                {p.paidOn ? <Badge kind="ok">Paid for</Badge> : overdue ? <Badge kind="warn">Date has passed</Badge> : p.date && (late ? <Badge kind="warn">After its date</Badge> : <Badge kind="ok">On time</Badge>)}
              </div>
              {range && <div className="muted small">{range}, depending on the return</div>}
              {late && !overdue && t!.shortByCents > 0 && <div className="small">About <Money cents={t!.shortByCents} whole /> short on <DateText date={p.date} />.</div>}
              {g.targetInTodaysDollars && p.date && t && t.costCents > p.amountCents && <div className="muted small">About <Money cents={t.costCents} whole /> by then, after inflation</div>}
              <div>
                {overdue && <span className="small">If you have paid for it, mark it so it still counts. If not, change its date. </span>}
                <button className="btn btn-ghost btn-sm" onClick={() => onPaid(p)}>{p.paidOn ? 'Change' : 'Mark as paid for'}</button>
              </div>
            </li>
          );
        })}
        {o.restCents > 0 && (
          <li className="stack" style={{ gap: 2 }}>
            <div className="row-between"><strong>Everything else</strong><strong><Money cents={o.restCents} whole /></strong></div>
            <span className="small">{g.projection.remainingCents === 0 ? 'Saved' : g.projection.projectedDate ? <>When the whole goal is reached, around <DateText date={g.projection.projectedDate} /></> : 'Not reached at current contributions'}</span>
          </li>
        )}
      </ul>
      {g.awaitingBalance.length > 0 && <Callout kind="warn">Your savings balance is from before {g.awaitingBalance.join(' and ')} {g.awaitingBalance.length === 1 ? 'was' : 'were'} paid for, so that money is counted twice for now. Import your latest transactions, or update the balance.</Callout>}
      {o.partsGrowthLost && o.partsGrowthLost.cents > 0 && <p className="small muted">Paying for things along the way means about <Money cents={o.partsGrowthLost.cents} whole /> less interest by <DateText date={o.partsGrowthLost.date} />. The projection already allows for it.</p>}
    </section>
  );
}

/** What a part cost and when, so it keeps counting towards the goal once the money has left. */
function PaidForm({ g, part, onClose }: { g: Goal; part: GoalPart; onClose: () => void }) {
  const { toast } = useApp();
  const [paidOn, setPaidOn] = useState<string | null>(part.paidOn ?? todayLocal());
  const [cents, setCents] = useState<number | null>(part.amountCents);
  const over = partsTotal({ targetCents: g.targetCents, parts: g.parts.map((p) => (p.id === part.id ? { ...p, amountCents: cents ?? 0 } : p)) }).overCents;
  const send = async (on: string | null) => {
    if (!cents) throw new Error(`Enter what “${part.name}” cost.`);
    const r = await api('goals.payPart', { goalId: g.id, partId: part.id, paidOn: on, amountCents: cents });
    toast(`${part.name} ${on ? 'is marked as paid for, and still counts towards the goal.' : 'is no longer marked as paid for.'}${r.targetRaisedCents ? ` The target is now ${formatMoney(r.targetCents, { wholeDollars: true })}.` : ''}`, 'success');
    onClose();
  };
  const save = useAction(async () => { if (!paidOn) throw new Error('Enter the day it was paid for.'); await send(paidOn); });
  const undo = useAction(() => send(null));
  return (
    <Dialog title={`${part.name}: paid for`} onClose={onClose} footer={<>{part.paidOn && <button className="btn" onClick={() => undo.run()}>Not paid for yet</button>}<button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => save.run()}>Save</button></>}>
      <div className="stack">
        <div className="form-grid">
          <MoneyField label="What it cost" cents={cents} onChange={setCents} />
          <DateField label="Paid for on" value={paidOn} onChange={setPaidOn} />
        </div>
        <p className="small muted">{g.accountIds.length ? 'It keeps counting towards the goal. The money left in your savings follows your account balances.' : 'It keeps counting towards the goal, and the amount is taken off what you have saved.'}</p>
        {over > 0 && <Callout kind="neutral">That is <Money cents={over} whole /> more than the target has room for, so the target goes up to <Money cents={g.targetCents + over} whole />.</Callout>}
        <ErrorText error={save.error ?? undo.error} />
      </div>
    </Dialog>
  );
}

/** What the planned withdrawals cost the goal, beyond the money itself. */
function WithdrawalImpact({ g }: { g: Goal }) {
  const { effect: e, withdrawals } = g.outlook;
  const p = g.projection;
  if (!withdrawals.length) return null;
  const drop = p.dropsBelow;
  return (
    <>
      {e && e.withdrawnCents > 0 && (
        <Callout kind="neutral" title={withdrawals.length === 1 ? withdrawals[0].label : 'Planned withdrawals'}>
          {withdrawals.map((w, i) => <span key={i}>{i > 0 && ', '}{withdrawals.length > 1 && `${w.label} `}<Money cents={w.amountCents} whole /> on <DateText date={w.date} /></span>)}.
          {e.growthLostCents > 0 && <> By <DateText date={e.date} /> that money would have earned another <Money cents={e.growthLostCents} whole />.</>}
          {' '}The balance then is <Money cents={e.withCents} whole /> instead of <Money cents={e.withoutCents} whole />.
          {e.reachedWithout !== p.projectedDate && e.reachedWithout && <> {p.projectedDate ? <>The target is reached around <DateText date={p.projectedDate} /></> : 'The target is not reached within 100 years'} instead of <DateText date={e.reachedWithout} />.</>}
          {drop && <> It takes the balance back below the target on <DateText date={drop.date} />{drop.backOn ? <>, until around <DateText date={drop.backOn} /></> : ', and it does not recover within 100 years'}.</>}
        </Callout>
      )}
      {p.shortfalls.map((s, i) => <Callout key={i} kind="warn">{s.label} on <DateText date={s.date} /> is <Money cents={s.shortByCents} whole /> more than the balance expected by then.</Callout>)}
    </>
  );
}

export function Goals() {
  const q = useApi('goals.list', undefined, []);
  const { params } = useApp();
  const { accounts, loading } = useAccounts();
  const [edit, setEdit] = useState<{ goal?: Goal; account?: AccountDTO } | null>(null);
  const [paying, setPaying] = useState<{ goal: Goal; part: GoalPart } | null>(null);
  const [arrived, setArrived] = useState(false);
  const confirm = useConfirm();
  // Opened from an account: go straight to its goal, or to adding one.
  useEffect(() => {
    if (!q.data || loading || arrived) return;
    setArrived(true);
    if (!params.accountId) return;
    const goal = q.data.find((g) => g.accountIds.includes(params.accountId));
    const account = goal ? undefined : accounts.find((a) => a.id === params.accountId);
    if (goal || account) setEdit({ goal, account });
  }, [q.data, loading, arrived, accounts, params.accountId]);
  if (!q.data) return <Loading />;
  const waiting = savingsAccountsWithoutGoal(accounts, q.data);
  return (
    <Page title="Savings goals" intro="Progress towards what you are saving for, and when you might get there under the contributions and interest you enter." actions={<button className="btn btn-primary" onClick={() => setEdit({})}>New goal</button>}>
      {!q.data.length ? !waiting.length && <Card><Empty title="No goals yet" action={<button className="btn btn-primary" onClick={() => setEdit({})}>Add a goal</button>}>For example an emergency fund, a holiday, a car or a renovation.</Empty></Card> : (
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          {q.data.map((g) => {
            const p = g.projection;
            return (
              <Card key={g.id} title={g.name} sub={GOAL_TYPE_LABEL[g.type]} actions={<><button className="btn btn-sm" onClick={() => setEdit({ goal: g })}>Edit</button><button className="btn btn-ghost btn-sm" onClick={async () => { if (await confirm.ask('Delete goal?', <p>Delete “{g.name}”?</p>, 'Delete', true)) await api('goals.delete', { id: g.id }); }}>Delete</button></>}>
                <div className="stack">
                  <Meter value={p.savedCents} max={g.targetCents} label={`${g.name} progress`} />
                  <div className="grid grid-3">
                    <Stat label="Saved" value={<Money cents={p.savedCents} whole />} note={<>{p.paidCents > 0 && <><Money cents={p.paidCents} whole /> paid for, <Money cents={g.currentCents} whole /> in savings · </>}{g.currentSource}</>} />
                    <Stat label="Target" value={<Money cents={g.targetCents} whole />} note={<>{g.targetInTodaysDollars && 'in today’s dollars, '}{g.targetDate ? <>by <DateText date={g.targetDate} /></> : 'no date set'}</>} />
                    <Stat label="Remaining" value={<Money cents={p.remainingCents} whole />} note={`${Math.round(p.progress * 100)}% there`} />
                  </div>
                  {g.accounts.length > 1 && (
                    <ul className="list-plain small">
                      {g.accounts.map((a) => <li key={a.id} className="row-between"><span>{a.name}</span><span>{a.balanceCents === null ? 'No balance yet' : <><Money cents={a.balanceCents} /> <span className="muted">at <DateText date={a.balanceDate} /></span></>}</span></li>)}
                    </ul>
                  )}
                  <div className="row">
                    {p.remainingCents === 0 ? <Badge kind="ok">Target reached</Badge> : p.projectedDate ? <Badge kind="info">Projected around <DateText date={p.projectedDate} /></Badge> : <Badge kind="warn">Not reached at current contributions</Badge>}
                    {p.reachesTargetByDate === false && <Badge kind="warn">After the target date</Badge>}
                    {p.reachesTargetByDate === true && <Badge kind="ok">By the target date</Badge>}
                  </div>
                  <OutdatedBalances accountIds={g.accountIds} />
                  <Parts g={g} onPaid={(part) => setPaying({ goal: g, part })} />
                  <CaseTable g={g} />
                  <WithdrawalImpact g={g} />
                  {p.requiredContributionCents !== null && (g.targetDate || p.requiredForPart) && <p className="small">{p.requiredForPart ? 'To have every part on time' : <>To reach it by <DateText date={g.targetDate} /></>} at the expected return: about <Money cents={p.requiredContributionCents} /> {PER_LABEL[g.contributionFrequency]}{!!g.contributionIncreasePercent && `, rising ${g.contributionIncreasePercent}% a year`}.{p.requiredForPart && <> {p.requiredForPart.name}, by <DateText date={p.requiredForPart.date} />, needs the most.</>}</p>}
                  {(p.remainingCents > 0 || g.outlook.withdrawals.length > 0) && (
                    <Explain label="Show the projection as a chart">
                      <LineChart title={`${g.name} projection`} height={220}
                        series={[
                          ...(g.outlook.hasRange ? g.outlook.cases : g.outlook.cases.filter((c) => c.key === 'expected')).map((c) => ({ name: `${c.label} ${c.ratePercent}%`, points: c.points.map((x) => ({ date: x.date, value: x.balanceCents })) })),
                          ...(g.outlook.leftPoints && !rising(g) ? [{ name: 'Left in savings', points: g.outlook.leftPoints.map((x) => ({ date: x.date, value: x.balanceCents })) }] : []),
                          ...(rising(g) ? [{ name: 'Target', points: g.outlook.targetPoints.map((x) => ({ date: x.date, value: x.balanceCents })) }] : []),
                        ]}
                        reference={rising(g) ? undefined : { value: g.targetCents, label: 'Target' }} summary={p.explanation} />
                      {g.outlook.leftPoints && <p className="small muted">The lines show your savings plus the parts paid for by then.{!rising(g) && ' “Left in savings” is what stays in your accounts, at the expected return.'}</p>}
                    </Explain>
                  )}
                  <Explain><p>{p.explanation}</p><p>Contributions to target: <Money cents={p.contributionsToTargetCents} /> · assumed interest: <Money cents={p.interestToTargetCents} />. The projection assumes contributions continue as entered; it is not a guarantee.</p>{g.outlook.incomeRatePercent > 0 && <p>Yearly income is {g.outlook.incomeRatePercent}% of the target on the day it is reached{g.outlook.leftPoints && ', less the parts paid for by then'}, before tax. It does not say how long the money would last.</p>}{g.outlook.inflationPercent !== 0 && <p>Today’s dollars take {g.outlook.inflationPercent}% inflation a year off a future amount, to show what it would buy at today’s prices.</p>}</Explain>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {waiting.length > 0 && (
        <Card title="Your savings accounts" sub="No goal covers these yet. Give one a target and its balance keeps the goal up to date. A goal can cover several accounts.">
          <DataTable rows={waiting} rowKey={(a) => a.id} onRowClick={(a) => setEdit({ account: a })} columns={[
            { key: 'n', header: 'Account', render: (a) => <span>{a.name}<div className="muted small">{[a.institution, a.numberMasked].filter(Boolean).join(' · ')}</div></span> },
            { key: 'b', header: 'Balance', num: true, render: (a) => a.balance ? <span><Money cents={a.balance.balanceCents} /><div className="muted small">at <DateText date={a.balance.date} /></div></span> : '—' },
            { key: 'x', header: '', render: (a) => <button className="btn btn-primary btn-sm" onClick={(e) => { e.stopPropagation(); setEdit({ account: a }); }}>Set a goal</button> },
          ]} />
          {q.data.length > 0 && <p className="small muted">To add one to a goal you already have, choose Edit on the goal and tick the account.</p>}
        </Card>
      )}
      {q.data.length > 0 && <InflationAssumption />}
      <Callout kind="neutral">Goal projections are arithmetic based on what you enter. They are not advice about how much to save or where to keep savings.</Callout>
      {edit && <GoalForm initial={edit.goal} account={edit.account} goals={q.data} onClose={() => setEdit(null)} />}
      {paying && <PaidForm g={paying.goal} part={paying.part} onClose={() => setPaying(null)} />}
      {confirm.node}
    </Page>
  );
}
