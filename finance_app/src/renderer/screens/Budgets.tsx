import { useState } from 'react';
import { api, useApi, useAction } from '../lib/api';
import { Badge, Callout, Card, DataTable, Dialog, Empty, ErrorText, Explain, Loading, Money, MoneyField, NumberField, Page, Segmented, SelectField, TextField, useConfirm } from '../components/ui';
import { ColumnChart } from '../components/charts';
import { CategorySelect, RangePicker, RangePreset, presetRange, todayLocal, useCategories } from '../components/pickers';
import { suggestBudgetAmount, yearToPeriod } from '@domain/budget';
import { FREQUENCY_DAYS, FREQUENCY_LABEL, Frequency, PER_LABEL, PeriodKind, PERIOD_KIND_LABEL, convertFrequency } from '@domain/periods';
import { addDays, addMonths, formatDate } from '@domain/dates';
import type { ApiOutput } from '../../main/api';

type Budget = ApiOutput<'budgets.list'>[number];

const ROUNDING = [{ value: '100', label: 'the next $1' }, { value: '1000', label: 'the next $10' }, { value: '10000', label: 'the next $100' }];

const BUDGET_PERIODS: Frequency[] = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'annually'];

interface EditorRow {
  categoryId: string;
  historicalCents: number | null;
  amountCents: number;
  /** The amount was typed in, so it no longer follows the CPI and rounding choices. */
  edited: boolean;
  payments: number | null;
  oneOffCents: number;
}

/**
 * Every category money went to, with what was actually spent beside an amount you can change.
 * Amounts follow the CPI increase and rounding until they are typed over.
 */
function BudgetEditor({ initial, inflationPercent, onClose }: { initial?: Budget; inflationPercent: number; onClose: () => void }) {
  const today = todayLocal();
  const { cats, byId } = useCategories();
  const [name, setName] = useState(initial?.name ?? 'Household budget');
  const [frequency, setFreq] = useState<Frequency>(initial?.frequency ?? 'monthly');
  const savedBasis = initial?.basisStart && initial.basisEnd ? { start: initial.basisStart, end: initial.basisEnd } : null;
  const [preset, setPreset] = useState<RangePreset>(savedBasis ? 'custom' : 'rolling-12');
  const [custom, setCustom] = useState(savedBasis ?? { start: addMonths(today, -12), end: today });
  const [level, setLevel] = useState<'top' | 'leaf'>('leaf');
  const [increase, setIncrease] = useState<number | null>(initial ? initial.increasePercent ?? 0 : inflationPercent);
  const [roundTo, setRoundTo] = useState(String(initial?.roundToCents ?? 1000));
  // Opening a saved budget shows it as it was saved; its history is only read again when you ask for that.
  const [useSaved, setUseSaved] = useState(!!initial);
  const saved = new Map((initial?.lines ?? []).map((l) => [l.categoryId, l]));
  // Kept in the period they were typed in, so looking at another period and back changes nothing.
  const [typed, setTyped] = useState<Record<string, { cents: number; per: Frequency }>>(() => Object.fromEntries((initial?.lines ?? [])
    .filter((l) => l.basisCents == null || l.amountCents !== suggestBudgetAmount(l.basisCents, initial?.increasePercent ?? 0, initial?.roundToCents ?? 100))
    .map((l) => [l.categoryId, { cents: l.amountCents, per: initial!.frequency }])));
  const [added, setAdded] = useState<string[]>((initial?.lines ?? []).map((l) => l.categoryId));
  const [removed, setRemoved] = useState<string[]>([]);
  const [addCat, setAddCat] = useState<string | null>(null);

  const basis = presetRange(preset, today, custom);
  const history = useApi('budgets.history', { basis: preset === 'rolling-12' ? null : { start: basis.start, end: basis.end }, level }, [preset, basis.start, basis.end, level]);
  const h = history.data;
  const found = new Map((h?.lines ?? []).map((l) => [l.categoryId, l]));

  // A new budget starts with every category money went to; a saved one keeps the categories it has.
  const included = new Set([...(initial ? [] : found.keys()), ...added].filter((id) => !removed.includes(id)));
  const rowFor = (id: string): EditorRow => {
    const line = found.get(id);
    const was = saved.get(id)?.basisCents;
    const historicalCents = useSaved && was != null
      ? (frequency === initial!.frequency ? was : yearToPeriod((was * FREQUENCY_DAYS.annually) / FREQUENCY_DAYS[initial!.frequency], frequency))
      : line ? yearToPeriod(line.yearCents, frequency) : null;
    const edited = typed[id] !== undefined;
    return { categoryId: id, historicalCents, edited, amountCents: typed[id] ? convertFrequency(typed[id].cents, typed[id].per, frequency) : suggestBudgetAmount(historicalCents ?? 0, increase ?? 0, Number(roundTo)), payments: line?.transactionCount ?? null, oneOffCents: line?.oneOffCents ?? 0 };
  };
  // Grouped under the main category, in the usual category order.
  const topOf = (id: string) => { let c = byId.get(id); while (c?.parentId && byId.get(c.parentId)) c = byId.get(c.parentId); return c?.id ?? id; };
  const groups: { id: string; rows: EditorRow[] }[] = [];
  for (const id of [...cats.map((c) => c.id).filter((c) => included.has(c)), ...[...included].filter((c) => !byId.has(c))]) {
    const top = topOf(id);
    const g = groups.find((x) => x.id === top);
    if (g) g.rows.push(rowFor(id));
    else groups.push({ id: top, rows: [rowFor(id)] });
  }
  const rows = groups.flatMap((g) => g.rows);
  const leftOut = (h?.lines ?? []).filter((l) => !included.has(l.categoryId));
  const sum = (list: EditorRow[], key: 'historicalCents' | 'amountCents') => list.reduce((t, r) => t + (r[key] ?? 0), 0);
  const per = PER_LABEL[frequency];
  const partYear = !!h && h.days < 350;

  const follow = (id: string) => setTyped((t) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== id)));
  const include = (ids: string[]) => { setAdded((a) => [...new Set([...a, ...ids])]); setRemoved((r) => r.filter((id) => !ids.includes(id))); };
  const leaveOut = (id: string) => { setAdded((a) => a.filter((x) => x !== id)); setRemoved((r) => [...r, id]); follow(id); };
  const readAgain = () => { setUseSaved(false); setPreset('rolling-12'); };

  const save = useAction(async () => {
    const range = useSaved && savedBasis ? savedBasis : h?.range;
    await api('budgets.save', {
      id: initial?.id, name, frequency, method: !rows.some((r) => r.historicalCents) ? 'manual' : rows.some((r) => r.edited) ? 'hybrid' : 'historical',
      basisStart: range?.start ?? null, basisEnd: range?.end ?? null, increasePercent: increase ?? 0, roundToCents: Number(roundTo),
      lines: rows.map((r) => ({ categoryId: r.categoryId, amountCents: r.amountCents, basisCents: r.historicalCents })),
    });
    onClose();
  });

  return (
    <Dialog title={initial ? 'Edit budget' : 'New budget'} wide onClose={onClose} footer={<>
      <span className="muted" style={{ marginRight: 'auto' }}>Budget total <strong><Money cents={sum(rows, 'amountCents')} /></strong> {per}</span>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" disabled={!rows.length || !name.trim() || save.pending || history.loading} onClick={() => save.run()}>Save budget</button>
    </>}>
      <div className="stack-lg">
        <div className="form-grid">
          <TextField label="Name" value={name} onChange={setName} />
          <SelectField label="Budget period" value={frequency} onChange={setFreq} options={BUDGET_PERIODS.map((f) => ({ value: f, label: FREQUENCY_LABEL[f] }))} />
          <NumberField label="Increase for CPI" suffix="%" step="0.1" min={-50} max={100} value={increase} onChange={setIncrease} hint="Added to what you actually spent, to allow for rising prices." />
          <SelectField label="Round up to" value={roundTo} onChange={setRoundTo} options={ROUNDING} />
        </div>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <RangePicker label="Based on spending in" rollingLabel="Latest 12 months" preset={preset} onPreset={(p) => { setUseSaved(false); setPreset(p); }} custom={custom} onCustom={(c) => { setUseSaved(false); setCustom(c); }} />
          {!initial && <Segmented label="Detail" value={level} onChange={setLevel} options={[{ value: 'leaf', label: 'Every category' }, { value: 'top', label: 'Main groups only' }]} />}
          {initial && useSaved && <button className="btn" onClick={readAgain}>Use my latest 12 months</button>}
        </div>
        {h && !useSaved && rows.length > 0 && (partYear
          ? <Callout kind="neutral">Only {formatDate(h.range.start)} to {formatDate(h.range.end)} is covered by your transactions ({h.days} days), so amounts {per} are estimated from that. A bill you pay once a year is counted as if it comes up again: check anything marked “1 payment”.</Callout>
          : <p className="muted small" style={{ margin: 0 }}>Actual spending is from {formatDate(h.range.start)} to {formatDate(h.range.end)}, less refunds. Transfers between your accounts and one-off purchases are left out.</p>)}
        {!!h?.uncategorisedCents && <Callout kind="neutral"><Money cents={h.uncategorisedCents} /> of spending in this time has no category, so it is not in this list.</Callout>}
        <ErrorText error={history.error} />
        {!h ? <Loading /> : !rows.length ? <p className="muted">{found.size || initial ? 'No categories in this budget. Add one below.' : 'There is no spending in this time. Choose a different time, or add categories below.'}</p> : (
          <div className="table-wrap">
            <table className="table budget-table">
              <caption className="sr-only">Budget amounts by category</caption>
              <thead><tr><th>Category</th><th className="num">Actually spent {per}</th><th>Budget {per}</th><th><span className="sr-only">Actions</span></th></tr></thead>
              {groups.map((g) => (
                <tbody key={g.id}>
                  {level === 'leaf' && <tr className="group-row"><th scope="rowgroup">{byId.get(g.id)?.name ?? 'Other'}</th><td className="num"><Money cents={sum(g.rows, 'historicalCents')} /></td><td className="num"><Money cents={sum(g.rows, 'amountCents')} /></td><td /></tr>}
                  {g.rows.map((r) => {
                    const label = r.categoryId === g.id && level === 'leaf' ? `${byId.get(r.categoryId)?.name ?? 'Category'} (general)` : byId.get(r.categoryId)?.name ?? 'Unknown category';
                    return (
                      <tr key={r.categoryId}>
                        <td>{label}{!useSaved && r.payments !== null && <div className="muted small">{r.payments} payment{r.payments === 1 ? '' : 's'}{r.oneOffCents > 0 && <> · one-off purchases of <Money cents={r.oneOffCents} /> left out</>}</div>}</td>
                        <td className="num">{r.historicalCents === null ? '—' : <Money cents={r.historicalCents} />}</td>
                        <td><MoneyField label={`Budget for ${label}`} hideLabel cents={r.amountCents} onChange={(c) => { if (c !== r.amountCents) setTyped((t) => ({ ...t, [r.categoryId]: { cents: c ?? 0, per: frequency } })); }} /></td>
                        <td><span className="row" style={{ flexWrap: 'nowrap' }}>
                          <button className="btn btn-ghost btn-sm" aria-label={`Remove ${label}`} onClick={() => leaveOut(r.categoryId)}>Remove</button>
                          {r.edited && r.historicalCents !== null && <button className="btn btn-ghost btn-sm" aria-label={`Use the suggested amount for ${label}`} onClick={() => follow(r.categoryId)}>Undo change</button>}
                        </span></td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
              <tfoot><tr><td>Total</td><td className="num"><Money cents={sum(rows, 'historicalCents')} /></td><td className="num"><Money cents={sum(rows, 'amountCents')} /></td><td /></tr></tfoot>
            </table>
          </div>
        )}
        {leftOut.length > 0 && (
          <div>
            <div className="row-between"><strong>Not in this budget</strong>{leftOut.length > 1 && <button className="btn btn-sm" onClick={() => include(leftOut.map((l) => l.categoryId))}>Add all {leftOut.length}</button>}</div>
            <p className="muted small">You spent money on these too. Choose any to add.</p>
            <div className="row">{leftOut.map((l) => <button key={l.categoryId} className="btn btn-sm" onClick={() => include([l.categoryId])}>+ {byId.get(l.categoryId)?.path ?? 'Category'} <Money cents={yearToPeriod(l.yearCents, frequency)} /></button>)}</div>
          </div>
        )}
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <div style={{ minWidth: 280 }}><CategorySelect label="Add another category" value={addCat} onChange={setAddCat} allowNone={false} kinds={['expense', 'savings', 'investment']} /></div>
          <button className="btn" disabled={!addCat || included.has(addCat)} onClick={() => { include([addCat!]); setAddCat(null); }}>{addCat && included.has(addCat) ? 'Already in the budget' : 'Add'}</button>
        </div>
        <ErrorText error={save.error} />
      </div>
    </Dialog>
  );
}

function Remaining({ cents }: { cents: number }) {
  return cents < 0 ? <span><Money cents={-cents} /> over</span> : <Money cents={cents} />;
}

function Report({ budget }: { budget: Budget }) {
  const today = todayLocal();
  const natural: PeriodKind = ({ weekly: 'week', fortnightly: 'fortnight', monthly: 'month', quarterly: 'quarter', annually: 'financial-year' } as Record<string, PeriodKind>)[budget.frequency] ?? 'month';
  const [kind, setKind] = useState<PeriodKind>(natural);
  const [anchor, setAnchor] = useState(today);
  const q = useApi('budgets.report', { budgetId: budget.id, kind, anchor }, [budget.id, kind, anchor]);
  const step = (dir: 1 | -1) => {
    if (!q.data) return;
    setAnchor(dir === -1 ? addDays(q.data.period.start, -1) : addDays(q.data.period.end, 1));
  };
  return (
    <Card title={q.data?.period.label ?? 'Budget vs actual'} sub={q.data?.elapsedFraction != null ? `In progress: ${Math.round(q.data.elapsedFraction * 100)}% of the period has passed` : undefined}
      actions={<>
        <Segmented label="View by" value={kind} onChange={setKind} options={(['week', 'fortnight', 'month', 'quarter', 'financial-year'] as PeriodKind[]).map((k) => ({ value: k, label: PERIOD_KIND_LABEL[k] }))} />
        <button className="btn btn-sm" onClick={() => step(-1)} aria-label="Previous period">←</button>
        <button className="btn btn-sm" onClick={() => setAnchor(today)}>Current</button>
        <button className="btn btn-sm" onClick={() => step(1)} aria-label="Next period">→</button>
      </>}>
      {!q.data ? <Loading /> : (
        <div className="stack-lg">
          {q.data.note && <Callout kind="neutral">{q.data.note}</Callout>}
          <DataTable rows={q.data.rows} rowKey={(r) => r.categoryId} columns={[
            { key: 'n', header: 'Category', sort: (r) => r.name, render: (r) => <span>{r.name}{!r.inBudget && <> <Badge kind="outline">Not in budget</Badge></>}</span> },
            { key: 'b', header: 'Budget', num: true, sort: (r) => r.budgetCents, render: (r) => <Money cents={r.budgetCents} /> },
            ...(q.data.elapsedFraction !== null ? [{ key: 'e', header: 'Budget so far', num: true, render: (r: typeof q.data.rows[number]) => (r.expectedToDateCents !== null ? <Money cents={r.expectedToDateCents} /> : '—') }] : []),
            { key: 'a', header: 'Spent', num: true, sort: (r) => r.actualCents, render: (r) => <Money cents={r.actualCents} /> },
            { key: 'd', header: 'Left', num: true, sort: (r) => r.differenceCents, render: (r) => <Remaining cents={r.differenceCents} /> },
          ]} footer={<tr><td>Total</td><td className="num"><Money cents={q.data.totals.budgetCents} /></td>{q.data.elapsedFraction !== null && <td />}<td className="num"><Money cents={q.data.totals.actualCents} /></td><td className="num"><Remaining cents={q.data.totals.differenceCents} /></td></tr>} />
          <ColumnChart title="Budget and spending by category (10 largest)" series={['Budget', 'Spent']} data={q.data.rows.filter((r) => r.inBudget).sort((a, b) => b.budgetCents - a.budgetCents).slice(0, 10).map((r) => ({ label: r.name, values: [r.budgetCents, r.actualCents] }))} />
          <Explain>
            Spent is what went out in the period for each category in the budget (including its subcategories unless they have their own line), less refunds. Transfers between your accounts are left out.
            {q.data.elapsedFraction !== null && ' “Budget so far” is the share of the budget for the part of the period that has passed.'}
          </Explain>
        </div>
      )}
    </Card>
  );
}

export function Budgets() {
  const q = useApi('budgets.list', undefined, []);
  const settings = useApi('settings.get', undefined, []);
  const [editing, setEditing] = useState<Budget | 'new' | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const confirm = useConfirm();
  if (!q.data || !settings.data) return <Loading />;
  const current = q.data.find((b) => b.id === selected) ?? q.data.find((b) => b.isActive) ?? q.data[0];
  return (
    <Page title="Budgets" intro="Start from what you actually spent, adjust any amount, then see how you are going." actions={<button className="btn btn-primary" onClick={() => setEditing('new')}>New budget</button>}>
      {!q.data.length ? (
        <Card><Empty title="No budget yet" action={<button className="btn btn-primary" onClick={() => setEditing('new')}>Create a budget</button>}>Your spending in every category is filled in for you, raised for CPI and rounded up. Change any amount you like.</Empty></Card>
      ) : (
        <>
          <Card>
            <div className="row-between">
              <div className="row">
                {q.data.length > 1 && <SelectField label="Budget" value={current.id} onChange={setSelected} options={q.data.map((b) => ({ value: b.id, label: `${b.name}${b.isActive ? ' (active)' : ''}` }))} />}
                <span><strong>{current.name}</strong> · <Money cents={current.lines.reduce((t, l) => t + l.amountCents, 0)} /> {PER_LABEL[current.frequency]} · {current.lines.length} categories</span>
              </div>
              <div className="row">
                <button className="btn btn-sm" onClick={() => setEditing(current)}>Edit amounts</button>
                <button className="btn btn-sm btn-danger" onClick={async () => { if (await confirm.ask('Delete budget?', <p>Delete “{current.name}”? Your transactions are not affected.</p>, 'Delete', true)) await api('budgets.delete', { id: current.id }); }}>Delete</button>
              </div>
            </div>
          </Card>
          <Report key={current.id} budget={current} />
        </>
      )}
      {editing && <BudgetEditor initial={editing === 'new' ? undefined : editing} inflationPercent={settings.data.forecast.inflationPercent} onClose={() => setEditing(null)} />}
      {confirm.node}
    </Page>
  );
}
