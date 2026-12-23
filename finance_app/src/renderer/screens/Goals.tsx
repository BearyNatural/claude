import { useEffect, useState } from 'react';
import { api, useApi, useAction } from '../lib/api';
import { useApp } from '../lib/app';
import { Badge, Callout, Card, Checkbox, DataTable, DateField, DateText, Dialog, Empty, ErrorText, Explain, Loading, Money, MoneyField, NumberField, Page, SelectField, Stat, TextField, useConfirm } from '../components/ui';
import { Meter } from '../components/charts';
import { useAccounts } from '../components/pickers';
import { GOAL_TYPE_LABEL, GoalType, fillGoalFromAccounts, savingsAccountsWithoutGoal } from '@domain/planning/goals';
import { SAVINGS_TYPES, isLiability } from '@domain/accounts';
import { formatDate } from '@domain/dates';
import { FREQUENCY_LABEL, Frequency, PER_LABEL } from '@domain/periods';
import type { ApiOutput } from '../../main/api';
import type { AccountDTO } from '../../shared/types';

type Goal = ApiOutput<'goals.list'>[number];

function GoalForm({ initial, account, goals, onClose }: { initial?: Goal; account?: AccountDTO; goals: Goal[]; onClose: () => void }) {
  const { accounts } = useAccounts();
  const [g, setG] = useState(() => fillGoalFromAccounts({
    id: initial?.id ?? '', name: initial?.name ?? '', type: (initial?.type ?? 'custom') as GoalType, targetCents: initial?.targetCents ?? 0, currentCents: initial?.accountIds.length ? 0 : initial?.currentCents ?? 0,
    targetDate: initial?.targetDate ?? null, contributionCents: initial?.contributionCents ?? 0, contributionFrequency: (initial?.contributionFrequency ?? 'monthly') as Frequency,
    annualRatePercent: initial?.annualRatePercent ?? 0, oneOffs: initial?.oneOffs ?? [], accountIds: initial?.accountIds ?? (account ? [account.id] : []),
  }, account ? [account] : [], []));
  const pick = (ids: string[]) => accounts.filter((a) => ids.includes(a.id));
  const covered = pick(g.accountIds);
  const toggle = (id: string, on: boolean) => {
    const accountIds = on ? [...g.accountIds, id] : g.accountIds.filter((x) => x !== id);
    // Changing the accounts of a goal that already exists leaves its name and interest alone.
    setG({ ...(initial ? g : fillGoalFromAccounts(g, pick(accountIds), covered)), accountIds });
  };
  // Savings, term deposits and investments first, then everyday accounts. Debts and property are left out.
  const choices = accounts
    .filter((a) => g.accountIds.includes(a.id) || (a.status === 'active' && !isLiability(a.type) && !['property', 'vehicle', 'other-asset'].includes(a.type)))
    .sort((a, b) => Number(SAVINGS_TYPES.includes(b.type)) - Number(SAVINGS_TYPES.includes(a.type)));
  const alsoIn = (id: string) => goals.filter((x) => x.id !== g.id && x.accountIds.includes(id)).map((x) => `“${x.name}”`).join(' and ');
  const [oo, setOo] = useState<{ date: string | null; amountCents: number | null }>({ date: null, amountCents: null });
  const save = useAction(async () => {
    if (!g.name.trim()) throw new Error('Give the goal a name.');
    if (g.targetCents <= 0) throw new Error('Enter a target amount.');
    await api('goals.save', g);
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
          <NumberField label="Assumed interest" suffix="% a year" value={g.annualRatePercent} onChange={(v) => setG({ ...g, annualRatePercent: v ?? 0 })} hint="An assumption, not a promise. Use 0 if unsure." />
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
        <h3>One-off contributions</h3>
        {g.oneOffs.length > 0 && <ul className="list-plain small">{g.oneOffs.map((o, i) => <li key={i} className="row-between"><span><DateText date={o.date} /> · <Money cents={o.amountCents} /></span><button className="btn btn-ghost btn-sm" onClick={() => setG({ ...g, oneOffs: g.oneOffs.filter((_, j) => j !== i) })}>Remove</button></li>)}</ul>}
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <DateField label="Date" value={oo.date} onChange={(v) => setOo({ ...oo, date: v })} />
          <MoneyField label="Amount" cents={oo.amountCents} onChange={(c) => setOo({ ...oo, amountCents: c })} />
          <button className="btn" disabled={!oo.date || !oo.amountCents} onClick={() => { setG({ ...g, oneOffs: [...g.oneOffs, { date: oo.date!, amountCents: oo.amountCents! }] }); setOo({ date: null, amountCents: null }); }}>Add</button>
        </div>
        <ErrorText error={save.error} />
      </div>
    </Dialog>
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
        <div className="grid grid-2">
          {q.data.map((g) => {
            const p = g.projection;
            return (
              <Card key={g.id} title={g.name} sub={GOAL_TYPE_LABEL[g.type]} actions={<><button className="btn btn-sm" onClick={() => setEdit({ goal: g })}>Edit</button><button className="btn btn-ghost btn-sm" onClick={async () => { if (await confirm.ask('Delete goal?', <p>Delete “{g.name}”?</p>, 'Delete', true)) await api('goals.delete', { id: g.id }); }}>Delete</button></>}>
                <div className="stack">
                  <Meter value={g.currentCents} max={g.targetCents} label={`${g.name} progress`} />
                  <div className="grid grid-3">
                    <Stat label="Saved" value={<Money cents={g.currentCents} whole />} note={g.currentSource} />
                    <Stat label="Target" value={<Money cents={g.targetCents} whole />} note={g.targetDate ? <>by <DateText date={g.targetDate} /></> : 'No date set'} />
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
                  {p.requiredContributionCents !== null && g.targetDate && <p className="small">To reach it by <DateText date={g.targetDate} />: about <Money cents={p.requiredContributionCents} /> {PER_LABEL[g.contributionFrequency]}.</p>}
                  <Explain><p>{p.explanation}</p><p>Contributions to target: <Money cents={p.contributionsToTargetCents} /> · assumed interest: <Money cents={p.interestToTargetCents} />. The projection assumes the contribution continues unchanged; it is not a guarantee.</p></Explain>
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
      <Callout kind="neutral">Goal projections are arithmetic based on what you enter. They are not advice about how much to save or where to keep savings.</Callout>
      {edit && <GoalForm initial={edit.goal} account={edit.account} goals={q.data} onClose={() => setEdit(null)} />}
      {confirm.node}
    </Page>
  );
}
