import { ReactNode, useEffect, useState } from 'react';
import { api, useApi, useAction } from '../lib/api';
import { useApp } from '../lib/app';
import { Badge, Callout, Card, Checkbox, DataTable, DateField, DateText, Dialog, Empty, ErrorText, Explain, Loading, Money, MoneyField, NumberField, Page, SelectField, Stat, TextField, useConfirm } from '../components/ui';
import { LineChart, Meter } from '../components/charts';
import { OutdatedBalances } from '../components/balances';
import { todayLocal, useAccounts } from '../components/pickers';
import { GOAL_TYPE_LABEL, GoalOneOff, GoalType, fillGoalFromAccounts, goalIncomeRate, goalRates, oneOffLabel, savingsAccountsWithoutGoal } from '@domain/planning/goals';
import { SAVINGS_TYPES, isLiability } from '@domain/accounts';
import { diffDays, formatDate } from '@domain/dates';
import { FREQUENCY_LABEL, Frequency, PER_LABEL } from '@domain/periods';
import type { ApiOutput } from '../../main/api';
import type { AccountDTO } from '../../shared/types';

type Goal = ApiOutput<'goals.list'>[number];

function GoalForm({ initial, account, goals, onClose }: { initial?: Goal; account?: AccountDTO; goals: Goal[]; onClose: () => void }) {
  const { accounts } = useAccounts();
  const { settings } = useApp();
  const forecast = settings?.forecast;
  const investmentReturn = forecast?.investmentReturnPercent ?? null;
  const [g, setG] = useState(() => fillGoalFromAccounts({
    id: initial?.id ?? '', name: initial?.name ?? '', type: (initial?.type ?? 'custom') as GoalType, targetCents: initial?.targetCents ?? 0, currentCents: initial?.accountIds.length ? 0 : initial?.currentCents ?? 0,
    targetDate: initial?.targetDate ?? null, contributionCents: initial?.contributionCents ?? 0, contributionFrequency: (initial?.contributionFrequency ?? 'monthly') as Frequency,
    annualRatePercent: initial?.annualRatePercent ?? 0, oneOffs: initial?.oneOffs ?? [], accountIds: initial?.accountIds ?? (account ? [account.id] : []),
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
  const NO_ONE_OFF = { out: true, label: '', date: null as string | null, amountCents: null as number | null, fromInvestments: false };
  const [oo, setOo] = useState(NO_ONE_OFF);
  const investmentsCovered = covered.filter((a) => a.type === 'brokerage').length;
  const started = !!(oo.label.trim() || oo.date || oo.amountCents);
  const entered = (): GoalOneOff => {
    if (!oo.date || !oo.amountCents) throw new Error(`Enter ${oo.date ? 'an amount' : oo.amountCents ? 'a date' : 'a date and an amount'} for the one-off amount, or clear it.`);
    if (oo.date < todayLocal()) throw new Error('That one-off date has passed. Choose a date from today on: the balance already includes earlier amounts.');
    return { date: oo.date, amountCents: (oo.out ? -1 : 1) * Math.abs(oo.amountCents), label: oo.label.trim() || undefined, fromInvestments: (oo.out && investmentsCovered > 0 && (oo.fromInvestments || investmentsCovered === covered.length)) || undefined };
  };
  const byDate = (list: GoalOneOff[]) => [...list].sort((a, b) => a.date.localeCompare(b.date));
  const addOneOff = useAction(async () => { setG({ ...g, oneOffs: byDate([...g.oneOffs, entered()]) }); setOo(NO_ONE_OFF); });
  const save = useAction(async () => {
    if (!g.name.trim()) throw new Error('Give the goal a name.');
    if (g.targetCents <= 0) throw new Error('Enter a target amount.');
    // A one-off amount still in the boxes counts, so it is not lost by choosing Save before Add.
    await api('goals.save', started ? { ...g, oneOffs: byDate([...g.oneOffs, entered()]) } : g);
    onClose();
  });
  return (
    <Dialog title={initial ? 'Edit goal' : 'New savings goal'} wide onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => save.run()}>Save</button></>}>
      <div className="stack">
        <div className="form-grid">
          <TextField label="Goal" value={g.name} onChange={(v) => setG({ ...g, name: v })} autoFocus />
          <SelectField label="Type" value={g.type} onChange={(v) => setG({ ...g, type: v })} options={Object.entries(GOAL_TYPE_LABEL).map(([value, label]) => ({ value: value as GoalType, label }))} />
          <MoneyField label="Target amount" cents={g.targetCents || null} onChange={(c) => setG({ ...g, targetCents: c ?? 0 })} />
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
        <div>
          <h3>One-off amounts</h3>
          <p className="small muted">Money you plan to take out, such as buying land, or to add once. Money taken out stops earning from that date, and is also taken out of your cash-flow forecast.</p>
        </div>
        {g.oneOffs.length > 0 && (
          <ul className="list-plain small">
            {g.oneOffs.map((o, i) => (
              <li key={i} className="row-between">
                <span>{oneOffLabel(o)} · <DateText date={o.date} /> · <Money cents={o.amountCents} signed />{o.fromInvestments && ' · from investments'}</span>
                <span className="row">
                  <button className="btn btn-ghost btn-sm" disabled={started} onClick={() => { setOo({ out: o.amountCents < 0, label: o.label ?? '', date: o.date, amountCents: Math.abs(o.amountCents), fromInvestments: !!o.fromInvestments }); setG({ ...g, oneOffs: g.oneOffs.filter((_, j) => j !== i) }); }}>Edit</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setG({ ...g, oneOffs: g.oneOffs.filter((_, j) => j !== i) })}>Remove</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="form-grid">
          <SelectField label="Money" value={oo.out ? 'out' : 'in'} onChange={(v) => setOo({ ...oo, out: v === 'out' })} options={[{ value: 'out', label: 'Taken out' }, { value: 'in', label: 'Added' }]} />
          <TextField label="What for" value={oo.label} maxLength={100} onChange={(v) => setOo({ ...oo, label: v })} placeholder={oo.out ? 'e.g. Block of land' : 'e.g. Bonus'} />
          <DateField label="Date" value={oo.date} onChange={(v) => setOo({ ...oo, date: v })} />
          <MoneyField label="Amount" cents={oo.amountCents} onChange={(c) => setOo({ ...oo, amountCents: c })} />
          {oo.out && investmentsCovered > 0 && investmentsCovered < covered.length && (
            <SelectField label="Taken from" value={oo.fromInvestments ? 'investments' : 'cash'} onChange={(v) => setOo({ ...oo, fromInvestments: v === 'investments' })} options={[{ value: 'cash', label: 'Cash and savings' }, { value: 'investments', label: 'Investments (sold)' }]} />
          )}
        </div>
        <div className="row"><button className="btn" disabled={!started} onClick={() => addOneOff.run()}>Add this amount</button>{started && <button className="btn btn-ghost" onClick={() => setOo(NO_ONE_OFF)}>Clear</button>}</div>
        <ErrorText error={addOneOff.error} />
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
    rows.push({ key: 't', label: `Balance on ${formatDate(g.targetDate)}`, cell: (c) => <Money cents={c.onTargetDate?.cents} whole /> });
    if (real) rows.push({ key: 'tt', label: 'in today’s dollars', minor: true, cell: (c) => <Money cents={c.onTargetDate?.todayCents} whole /> });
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
                  <Meter value={g.currentCents} max={g.targetCents} label={`${g.name} progress`} />
                  <div className="grid grid-3">
                    <Stat label="Saved" value={<Money cents={g.currentCents} whole />} note={g.currentSource} />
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
                  <CaseTable g={g} />
                  <WithdrawalImpact g={g} />
                  {p.requiredContributionCents !== null && g.targetDate && <p className="small">To reach it by <DateText date={g.targetDate} /> at the expected return: about <Money cents={p.requiredContributionCents} /> {PER_LABEL[g.contributionFrequency]}{!!g.contributionIncreasePercent && `, rising ${g.contributionIncreasePercent}% a year`}.</p>}
                  {(p.remainingCents > 0 || g.outlook.withdrawals.length > 0) && (
                    <Explain label="Show the projection as a chart">
                      <LineChart title={`${g.name} projection`} height={220}
                        series={[
                          ...(g.outlook.hasRange ? g.outlook.cases : g.outlook.cases.filter((c) => c.key === 'expected')).map((c) => ({ name: `${c.label} ${c.ratePercent}%`, points: c.points.map((x) => ({ date: x.date, value: x.balanceCents })) })),
                          ...(rising(g) ? [{ name: 'Target', points: g.outlook.targetPoints.map((x) => ({ date: x.date, value: x.balanceCents })) }] : []),
                        ]}
                        reference={rising(g) ? undefined : { value: g.targetCents, label: 'Target' }} summary={p.explanation} />
                    </Explain>
                  )}
                  <Explain><p>{p.explanation}</p><p>Contributions to target: <Money cents={p.contributionsToTargetCents} /> · assumed interest: <Money cents={p.interestToTargetCents} />. The projection assumes contributions continue as entered; it is not a guarantee.</p>{g.outlook.incomeRatePercent > 0 && <p>Yearly income is {g.outlook.incomeRatePercent}% of the target on the day it is reached, before tax. It does not say how long the money would last.</p>}{g.outlook.inflationPercent !== 0 && <p>Today’s dollars take {g.outlook.inflationPercent}% inflation a year off a future amount, to show what it would buy at today’s prices.</p>}</Explain>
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
      {confirm.node}
    </Page>
  );
}
