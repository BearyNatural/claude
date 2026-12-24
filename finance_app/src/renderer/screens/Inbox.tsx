import { useState } from 'react';
import { api, useApi } from '../lib/api';
import { useApp } from '../lib/app';
import { Badge, Callout, Card, DataTable, DateText, Empty, Loading, Money, Page, TextField, TradeParts, useConfirm } from '../components/ui';
import { CategorySelect } from '../components/pickers';
import type { TransactionDTO } from '../../shared/types';

export function Inbox() {
  const { toast, navigate, params } = useApp();
  const q = useApi('inbox.list', undefined, []);
  const transfers = useApi('transfers.suggestions', undefined, []);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cats, setCats] = useState<Record<string, string | null>>({});
  const [reason, setReason] = useState<string | null>(params.reason ?? null);
  const [find, setFind] = useState('');
  const [bulk, setBulk] = useState<string | null>(null);
  const confirm = useConfirm();
  if (!q.data) return <Loading />;
  const words = find.trim().toLowerCase();
  const rows = q.data.rows.filter((r) => (!reason || r.reviewReasons.some((x) => x.startsWith(reason))) && (!words || `${r.cleanDescription} ${r.accountName}`.toLowerCase().includes(words)));
  const allShown = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const stagedIds = new Set(q.data.rows.map((r) => r.id));
  const relevantTransfers = (transfers.data ?? []).filter((t) => stagedIds.has(t.outId) || stagedIds.has(t.inId));
  // Same amount, same day or next, and worded as a transfer: safe to link together.
  const sure = relevantTransfers.filter((t) => t.confidence === 'high');
  const link = async (list: typeof relevantTransfers) => {
    for (const t of list) await api('transfers.link', { outId: t.outId, inId: t.inId, note: null });
    await api('inbox.approve', { ids: list.flatMap((t) => [t.outId, t.inId]).filter((x) => stagedIds.has(x)) });
    transfers.reload();
    toast(`${list.length} transfer${list.length === 1 ? '' : 's'} linked.`, 'success');
  };
  const categoryOf = (r: TransactionDTO) => (cats[r.id] !== undefined ? cats[r.id] : r.categoryId);
  // Every approved transaction needs a category (transfers and split transactions already have one).
  const ready = (r: TransactionDTO) => !!categoryOf(r) || r.isTransfer || r.splits.length > 0;
  const byId = new Map(q.data.rows.map((r) => [r.id, r]));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const approve = async (ids: string[]) => {
    let approved = 0;
    let needsCategory = 0;
    for (const id of ids) {
      if (cats[id] !== undefined) {
        const r = await api('inbox.approve', { ids: [id], categoryId: cats[id] });
        approved += r.approved; needsCategory += r.needsCategory;
      }
    }
    const rest = ids.filter((id) => cats[id] === undefined);
    if (rest.length) {
      const r = await api('inbox.approve', { ids: rest });
      approved += r.approved; needsCategory += r.needsCategory;
    }
    setSelected(new Set(ids.filter((id) => byId.has(id) && !ready(byId.get(id)!))));
    const left = needsCategory ? ` ${needsCategory} still need${needsCategory === 1 ? 's' : ''} a category, so ${needsCategory === 1 ? 'it was' : 'they were'} left here.` : '';
    toast(`${approved} transaction${approved === 1 ? '' : 's'} approved.${left}`, needsCategory ? 'info' : 'success');
  };
  return (
    <Page title="Review inbox" intro="Imported transactions wait here when something is uncertain. They are not included in budgets, reports or forecasts until you approve them."
      actions={q.data.count > 0 ? <button className="btn" onClick={async () => { const r = await api('inbox.approveObvious'); toast(r.approved ? `${r.approved} straightforward transaction(s) approved.` : 'Nothing straightforward to approve — each remaining item needs a decision.', 'info'); }}>Approve the straightforward ones</button> : undefined}>
      <p className="muted small">Every transaction needs a category before it can be approved. A transfer between your own accounts goes under Transfers.</p>
      {q.data.count === 0 ? (
        <Card><Empty title="Nothing to review" action={<button className="btn" onClick={() => navigate('import')}>Import a file</button>}>New imports that need a decision will appear here.</Empty></Card>
      ) : (
        <>
          <div className="row" role="group" aria-label="Filter by reason">
            <button className="chip" aria-pressed={!reason} onClick={() => setReason(null)}>All ({q.data.count})</button>
            {Object.entries(q.data.byReason).map(([r, n]) => <button key={r} className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>{r} ({n})</button>)}
          </div>
          {relevantTransfers.length > 0 && (
            <Card title="Possible transfers between your accounts" sub="Linking makes both sides one transfer — not income and not spending"
              actions={sure.length > 1 ? <button className="btn btn-sm" onClick={() => link(sure)}>Link the {sure.length} clear matches</button> : undefined}>
              <ul className="list-plain" style={{ maxHeight: 320, overflowY: 'auto' }}>
                {relevantTransfers.map((t) => (
                  <li key={t.outId + t.inId} className="row-between">
                    <span><Money cents={t.amountCents} /> from <strong>{t.out.accountName}</strong> (<DateText date={t.out.date} />) to <strong>{t.in.accountName}</strong> (<DateText date={t.in.date} />)<div className="muted small">{t.reasons.join(', ')}</div></span>
                    <span className="row">
                      <button className="btn btn-sm btn-primary" onClick={() => link([t])}>Link as transfer</button>
                      <button className="btn btn-sm" onClick={async () => { await api('transfers.dismiss', { outId: t.outId, inId: t.inId }); transfers.reload(); }}>Not a transfer</button>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {selected.size > 0 && (
            <Callout kind="neutral">
              <div className="row"><strong>{selected.size} selected</strong>
                <div style={{ minWidth: 220 }}><CategorySelect hideLabel label="Category for all selected" noneLabel="Keep each one’s category" value={bulk} onChange={setBulk} /></div>
                <button className="btn btn-sm btn-primary" onClick={async () => {
                  if (!bulk) return approve([...selected]);
                  const r = await api('inbox.approve', { ids: [...selected], categoryId: bulk });
                  setSelected(new Set()); setBulk(null);
                  toast(`${r.approved} transaction${r.approved === 1 ? '' : 's'} approved.`, 'success');
                }}>Approve selected</button>
                <button className="btn btn-sm btn-danger" onClick={async () => { if (await confirm.ask('Reject selected?', <p>{selected.size} imported transaction(s) will be removed. They never became part of your records.</p>, 'Reject', true)) { await api('inbox.reject', { ids: [...selected] }); setSelected(new Set()); } }}>Reject selected</button>
              </div>
            </Callout>
          )}
          <Card>
            <div className="row" style={{ marginBottom: 10, alignItems: 'flex-end' }}>
              <TextField label="Find" value={find} onChange={setFind} placeholder="Part of the description or account" />
              <button className="btn btn-sm" disabled={!rows.length} onClick={() => setSelected(allShown ? new Set() : new Set(rows.map((r) => r.id)))}>{allShown ? 'Clear selection' : `Select all ${rows.length} shown`}</button>
            </div>
            <DataTable rows={rows} rowKey={(r) => r.id} caption="Transactions waiting for review" columns={[
              { key: 's', header: '', width: '32px', render: (r) => <input type="checkbox" aria-label={`Select ${r.cleanDescription}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} /> },
              { key: 'd', header: 'Date', render: (r) => <DateText date={r.date} /> },
              { key: 'desc', header: 'Transaction', render: (r) => <span>{r.cleanDescription}<div className="muted small">{r.accountName}</div>{r.trade && <TradeParts trade={r.trade} />}{r.reviewReasons.map((x) => <div key={x} style={{ marginTop: 4 }}><Badge kind={x.startsWith('Possible duplicate') ? 'warn' : 'info'} className="badge-wrap">{x}</Badge></div>)}</span> },
              { key: 'a', header: 'Amount', num: true, render: (r) => <Money cents={r.amountCents} signed /> },
              { key: 'c', header: 'Category', render: (r) => <div style={{ minWidth: 200 }}><CategorySelect hideLabel noneLabel="Choose a category…" value={categoryOf(r)} onChange={(v) => setCats({ ...cats, [r.id]: v })} /></div> },
              { key: 'x', header: '', render: (r) => (
                <span className="row">
                  <button className="btn btn-sm btn-primary" disabled={!ready(r)} title={ready(r) ? undefined : 'Choose a category first'} onClick={() => approve([r.id])}>Approve</button>
                  <button className="btn btn-sm" onClick={async () => { await api('inbox.reject', { ids: [r.id] }); }}>Reject</button>
                </span>) },
            ]} />
          </Card>
        </>
      )}
      {confirm.node}
    </Page>
  );
}
