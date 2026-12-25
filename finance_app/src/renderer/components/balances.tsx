import { useState } from 'react';
import { api, useAction, useApi } from '../lib/api';
import { Callout, DateField, Dialog, ErrorText, Money, MoneyField, SelectField } from './ui';
import { todayLocal } from './pickers';
import type { AccountType } from '@domain/accounts';
import type { ApiOutput } from '../../main/api';

type Outdated = ApiOutput<'accounts.outdated'>[number];

/** Records today's value of an account without leaving the screen. */
export function UpdateBalance({ account, onClose }: { account: Pick<Outdated, 'accountId' | 'name' | 'balanceCents'>; onClose: () => void }) {
  const [cents, setCents] = useState<number | null>(null);
  const [date, setDate] = useState<string | null>(todayLocal());
  const [source, setSource] = useState<'manual' | 'estimated'>('manual');
  const save = useAction(async () => {
    if (cents === null) throw new Error('Enter the balance.');
    if (!date) throw new Error('Choose the date it is from.');
    if (date > todayLocal()) throw new Error('Choose today or an earlier date.');
    await api('accounts.addBalance', { accountId: account.accountId, date, balanceCents: cents, source, note: null });
    onClose();
  });
  return (
    <Dialog title={`Update ${account.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={save.pending} onClick={() => save.run()}>Save balance</button></>}>
      <div className="stack">
        {account.balanceCents !== null && <p className="muted">Currently <Money cents={account.balanceCents} />.</p>}
        <div className="form-grid">
          <MoneyField label="Balance or total value" cents={cents} onChange={setCents} hint="From your fund, broker or latest statement." />
          <DateField label="As at" value={date} onChange={setDate} />
          <SelectField label="How it is known" value={source} onChange={setSource} options={[{ value: 'manual', label: 'Entered from a statement or app' }, { value: 'estimated', label: 'My estimate' }]} />
        </div>
        <ErrorText error={save.error} />
      </div>
    </Dialog>
  );
}

/** Warns about investment and super balances that have not been updated recently, with a way to update them. */
export function OutdatedBalances({ types, accountIds }: { types?: AccountType[]; accountIds?: string[] }) {
  const q = useApi('accounts.outdated', undefined, []);
  const [updating, setUpdating] = useState<Outdated | null>(null);
  const rows = (q.data ?? []).filter((b) => (!types || types.includes(b.type)) && (!accountIds || accountIds.includes(b.accountId)));
  return (
    <>
      {rows.map((b) => (
        <Callout key={b.accountId} kind="warn">{b.message} <button className="btn btn-sm" onClick={() => setUpdating(b)}>Update balance</button></Callout>
      ))}
      {updating && <UpdateBalance account={updating} onClose={() => setUpdating(null)} />}
    </>
  );
}
