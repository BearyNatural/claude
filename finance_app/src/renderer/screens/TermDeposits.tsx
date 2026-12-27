import { useEffect, useState } from 'react';
import { api, useApi, useAction } from '../lib/api';
import { useApp } from '../lib/app';
import { Badge, Callout, Card, DataTable, DateField, DateText, Dialog, Empty, ErrorText, Explain, Loading, Money, MoneyField, NumberField, Page, SelectField, Stat, TextField, useConfirm } from '../components/ui';
import { AccountSelect, todayLocal, useAccounts } from '../components/pickers';
import { formatDate } from '@domain/dates';
import { fillFromAccount } from '@domain/planning/termDeposits';
import type { ApiOutput } from '../../main/api';
import type { AccountDTO } from '../../shared/types';

type Td = ApiOutput<'termDeposits.list'>['deposits'][number];

function TdForm({ initial, account, onClose }: { initial?: Td; account?: AccountDTO; onClose: () => void }) {
  const { accounts } = useAccounts();
  const [t, setT] = useState(() => {
    const form = {
      id: initial?.id ?? '', institution: initial?.institution ?? '', name: initial?.name ?? null, principalCents: initial?.principalCents ?? 0, startDate: (initial?.startDate ?? null) as string | null,
      maturityDate: (initial?.maturityDate ?? null) as string | null, annualRatePercent: (initial?.annualRatePercent ?? null) as number | null, interestFrequency: initial?.interestFrequency ?? 'at-maturity',
      interestHandling: initial?.interestHandling ?? 'paid-out', interestDestination: initial?.interestDestination ?? null, notes: initial?.notes ?? null, status: (initial?.status ?? 'active') as 'active' | 'matured' | 'closed', reminderDays: initial?.reminderDays ?? 14,
      accountId: initial?.accountId ?? account?.id ?? null,
    };
    if (initial) return form;
    return account ? fillFromAccount(form, account, null) : { ...form, startDate: todayLocal() };
  });
  const linked = accounts.find((a) => a.id === t.accountId) ?? (account?.id === t.accountId ? account : undefined);
  const choose = (accountId: string | null) => {
    // Linking a deposit that is already recorded leaves its figures alone.
    if (initial) return setT({ ...t, accountId });
    const next = accounts.find((a) => a.id === accountId) ?? null;
    // Today is only the starting suggestion, so the account's own date replaces it.
    const form = !linked && t.startDate === todayLocal() ? { ...t, startDate: null } : t;
    const filled = fillFromAccount(form, next, linked ?? null);
    setT({ ...filled, startDate: filled.startDate ?? todayLocal(), accountId });
  };
  const fromBalance = !initial && linked?.balance && t.principalCents === linked.balance.balanceCents && t.startDate === linked.balance.date;
  const save = useAction(async () => {
    if (!t.institution.trim()) throw new Error('Enter the institution.');
    if (t.principalCents <= 0) throw new Error('Enter the amount deposited.');
    if (t.annualRatePercent === null) throw new Error('Enter the interest rate.');
    if (!t.startDate) throw new Error('Enter the start date.');
    if (!t.maturityDate) throw new Error('Enter the maturity date.');
    await api('termDeposits.save', t as never);
    onClose();
  });
  return (
    <Dialog title={initial ? 'Edit term deposit' : 'Add a term deposit'} wide onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => save.run()}>Save</button></>}>
      {(accounts.some((a) => a.type === 'term-deposit') || t.accountId) && (
        <AccountSelect label="Your account" value={t.accountId} onChange={choose} allowNone placeholder="Not linked to an account" types={['term-deposit']} />
      )}
      {fromBalance && <Callout kind="neutral">The principal and start date are this account’s latest balance, at {formatDate(linked!.balance!.date)}. You can replace them with the amount and start date on your deposit confirmation.</Callout>}
      <div className="form-grid">
        <TextField label="Institution" value={t.institution} onChange={(v) => setT({ ...t, institution: v })} />
        <TextField label="Name (optional)" value={t.name ?? ''} onChange={(v) => setT({ ...t, name: v || null })} />
        <MoneyField label="Principal" cents={t.principalCents || null} onChange={(c) => setT({ ...t, principalCents: c ?? 0 })} />
        <NumberField label="Interest rate" suffix="% a year" value={t.annualRatePercent} onChange={(v) => setT({ ...t, annualRatePercent: v })} />
        <DateField label="Start date" value={t.startDate} onChange={(v) => setT({ ...t, startDate: v })} />
        <DateField label="Maturity date" value={t.maturityDate} onChange={(v) => setT({ ...t, maturityDate: v })} />
        <SelectField label="Interest paid" value={t.interestFrequency} onChange={(v) => setT({ ...t, interestFrequency: v })} options={[{ value: 'at-maturity', label: 'At maturity' }, { value: 'monthly', label: 'Monthly' }, { value: 'quarterly', label: 'Quarterly' }, { value: 'annually', label: 'Annually' }]} />
        <SelectField label="Interest is" value={t.interestHandling} onChange={(v) => setT({ ...t, interestHandling: v })} options={[{ value: 'paid-out', label: 'Paid out to another account' }, { value: 'compound', label: 'Added to the deposit (compounding)' }]} />
        <TextField label="Interest goes to (optional)" value={t.interestDestination ?? ''} onChange={(v) => setT({ ...t, interestDestination: v || null })} />
        <NumberField label="Remind me" suffix="days before maturity" value={t.reminderDays} step="1" onChange={(v) => setT({ ...t, reminderDays: Math.round(v ?? 0) })} />
        {initial && <SelectField label="Status" value={t.status} onChange={(v) => setT({ ...t, status: v })} options={[{ value: 'active', label: 'Active' }, { value: 'matured', label: 'Matured' }, { value: 'closed', label: 'Closed' }]} />}
      </div>
      <TextField label="Notes" value={t.notes ?? ''} onChange={(v) => setT({ ...t, notes: v || null })} />
      <ErrorText error={save.error} />
    </Dialog>
  );
}

export function TermDeposits() {
  const q = useApi('termDeposits.list', undefined, []);
  const { params, navigate } = useApp();
  const [edit, setEdit] = useState<{ deposit?: Td; account?: AccountDTO } | null>(null);
  const [arrived, setArrived] = useState(false);
  const confirm = useConfirm();
  // Opened from an account: go straight to its deposit, or to adding one.
  useEffect(() => {
    if (!q.data || arrived) return;
    setArrived(true);
    if (!params.accountId) return;
    const deposit = q.data.deposits.find((d) => d.accountId === params.accountId && d.status === 'active');
    const account = q.data.accountsNeedingDetails.find((a) => a.id === params.accountId);
    if (deposit || account) setEdit({ deposit, account });
  }, [q.data, arrived, params.accountId]);
  if (!q.data) return <Loading />;
  const active = q.data.deposits.filter((d) => d.status === 'active');
  const next = active.find((d) => d.daysToMaturity >= 0);
  const waiting = q.data.accountsNeedingDetails;
  return (
    <Page title="Term deposits" intro="Expected interest and maturity dates for your term deposits, based on the rates you enter. No deposit is suggested." actions={<><button className="btn" onClick={() => navigate('calculators', { tab: 'term-deposit' })}>Compare offers</button><button className="btn btn-primary" onClick={() => setEdit({})}>Add term deposit</button></>}>
      {waiting.length > 0 && (
        <Card title="Add the rate and maturity date" sub="These are your term deposit accounts. With a rate and maturity date, Geranium can show the expected interest, put them on the timeline and remind you before they mature.">
          <DataTable rows={waiting} rowKey={(a) => a.id} onRowClick={(a) => setEdit({ account: a })} columns={[
            { key: 'n', header: 'Account', render: (a) => <span>{a.name}<div className="muted small">{[a.institution, a.numberMasked].filter(Boolean).join(' · ')}</div></span> },
            { key: 'b', header: 'Balance', num: true, render: (a) => a.balance ? <span><Money cents={a.balance.balanceCents} /><div className="muted small">at <DateText date={a.balance.date} /></div></span> : '—' },
            { key: 'x', header: '', render: (a) => <button className="btn btn-primary btn-sm" onClick={(e) => { e.stopPropagation(); setEdit({ account: a }); }}>Add details</button> },
          ]} />
          {active.some((d) => !d.account) && <p className="small muted">Already listed below? Open that deposit and choose the account, so it isn’t shown twice.</p>}
        </Card>
      )}
      {!q.data.deposits.length ? !waiting.length && <Card><Empty title="No term deposits" action={<button className="btn btn-primary" onClick={() => setEdit({})}>Add one</button>} /></Card> : (
        <>
          <Card>
            <div className="grid grid-3">
              <Stat label="Principal in active deposits" value={<Money cents={q.data.totalPrincipalCents} />} />
              <Stat label="Expected interest (active)" value={<Money cents={active.reduce((a, d) => a + d.schedule.totalInterestCents, 0)} />} />
              <Stat label="Next maturity" value={next ? <DateText date={next.maturityDate} /> : '—'} note={next ? `${next.institution} · ${next.daysToMaturity === 0 ? 'today' : `in ${next.daysToMaturity} days`}` : undefined} />
            </div>
          </Card>
          <Card title="Maturity timeline" sub="Cash that becomes available as each deposit matures">
            <div className="timeline">
              {q.data.ladder.map((r) => (
                <div key={r.td.id} className="timeline-item">
                  <div className="row-between"><strong><DateText date={r.maturityDate} /> · {r.td.institution}{r.td.name ? ` ${r.td.name}` : ''}</strong>{r.daysUntil < 0 ? <Badge>Matured</Badge> : <Badge kind="outline">in {r.daysUntil} days</Badge>}</div>
                  <div className="small">Principal <Money cents={r.principalCents} /> · expected interest <Money cents={r.interestCents} /> · at maturity <Money cents={r.maturityValueCents} /></div>
                  <div className="small muted">Available by this date from all deposits: <Money cents={r.cumulativeAvailableCents} /></div>
                </div>
              ))}
            </div>
          </Card>
          <Card title="All deposits">
            <DataTable rows={q.data.deposits} rowKey={(d) => d.id} onRowClick={(d) => setEdit({ deposit: d })} columns={[
              { key: 'i', header: 'Deposit', render: (d) => <span>{d.institution}{d.name ? ` · ${d.name}` : ''} {d.status !== 'active' && <Badge>{d.status}</Badge>}{d.account && <div className="muted small">Account {d.account.name}{d.account.numberMasked ? ` ${d.account.numberMasked}` : ''}{d.account.balanceCents !== null && <> · <Money cents={d.account.balanceCents} /> at <DateText date={d.account.balanceDate} /></>}</div>}</span> },
              { key: 'p', header: 'Principal', num: true, render: (d) => <Money cents={d.principalCents} /> },
              { key: 'r', header: 'Rate', num: true, render: (d) => `${d.annualRatePercent.toFixed(2)}%` },
              { key: 's', header: 'Term', render: (d) => <span className="small"><DateText date={d.startDate} /> → <DateText date={d.maturityDate} /> ({d.schedule.termDays} days)</span> },
              { key: 'n', header: 'Interest', render: (d) => <span className="small">{d.interestFrequency === 'at-maturity' ? 'At maturity' : d.interestFrequency.charAt(0).toUpperCase() + d.interestFrequency.slice(1)}{d.interestFrequency !== 'at-maturity' ? (d.interestHandling === 'compound' ? ', compounding' : ', paid out') : ''}</span> },
              { key: 'e', header: 'Expected interest', num: true, render: (d) => <Money cents={d.schedule.totalInterestCents} /> },
              { key: 'm', header: 'At maturity', num: true, render: (d) => <Money cents={d.schedule.maturityValueCents} /> },
              { key: 'x', header: '', render: (d) => <button className="btn btn-ghost btn-sm" onClick={async (e) => { e.stopPropagation(); if (await confirm.ask('Delete term deposit?', <p>Delete the record for {d.institution}?</p>, 'Delete', true)) await api('termDeposits.delete', { id: d.id }); }}>Delete</button> },
            ]} />
            <Explain><p>{active[0]?.schedule.explanation ?? 'Interest = balance × rate × days ÷ 365 for each interest period.'}</p></Explain>
          </Card>
          <Callout kind="neutral">Check your deposit confirmation for the institution’s exact figures and rollover instructions. Geranium reminds you before maturity if reminders are on.</Callout>
        </>
      )}
      {edit && <TdForm initial={edit.deposit} account={edit.account} onClose={() => setEdit(null)} />}
      {confirm.node}
    </Page>
  );
}
