import { Ctx, UserError, recordChange } from './core';
import { saveSecurity, saveTrade } from './taxes';
import { BrokerTrade } from '../../domain/import/brokerTrades';
import { ImportFormat } from '../../domain/import/types';

/** For each trade, the id of the same trade if it has already been recorded. */
export function recordedTrades(ctx: Ctx, trades: BrokerTrade[]): (string | null)[] {
  const taken = new Set<string>();
  const find = (t: BrokerTrade): string | null => {
    const rows = ctx.db.all('SELECT t.id, t.date, t.type, t.quantity, t.unit_price_cents, t.reference FROM trades t JOIN securities s ON s.id = t.security_id WHERE s.code = ?', [t.code]).filter((r) => !taken.has(String(r.id)));
    const same = (r: (typeof rows)[number]) => r.date === t.date && r.type === t.type && Number(r.quantity) === t.quantity;
    // The confirmation number decides. Without one on both sides, the trade itself is compared, each
    // recorded trade counting once, so two identical purchases on one day are both kept.
    const hit = (t.reference && rows.find((r) => r.reference === t.reference))
      || rows.find((r) => same(r) && (!r.reference || !t.reference) && Math.abs(Number(r.unit_price_cents) - t.unitPriceCents) <= 1);
    if (!hit) return null;
    taken.add(String(hit.id));
    return String(hit.id);
  };
  return trades.map((t) => (t.problems.length ? null : find(t)));
}

export interface TradeImport {
  trades: BrokerTrade[];
  accountId: string;
  fileName: string;
  sha256: string;
  format: ImportFormat;
  documentId: string | null;
}

/** Record trades under Investments. They are not transactions: the money moving is on the bank statement. */
export function commitBrokerTrades(ctx: Ctx, input: TradeImport): { importId: string; added: number; alreadyRecorded: number } {
  const account = ctx.db.get('SELECT type FROM accounts WHERE id = ?', [input.accountId]);
  if (!account || account.type !== 'brokerage') throw new UserError('Choose the brokerage investment account these trades belong to.');
  const recorded = recordedTrades(ctx, input.trades);
  const fresh = input.trades.filter((t, i) => !recorded[i] && !t.problems.length);
  if (!fresh.length) throw new UserError('There are no new trades to import from this file.');
  const importId = ctx.id();
  ctx.db.tx(() => {
    // No statement period: these dates say nothing about how much of your spending has been imported.
    ctx.db.run(`INSERT INTO imports(id, account_id, file_name, file_sha256, format, document_id, imported_at, row_count, added_count, duplicate_count, rejected_count) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      [importId, input.accountId, input.fileName, input.sha256, input.format, input.documentId, ctx.now(), input.trades.length, fresh.length, recorded.filter(Boolean).length, input.trades.filter((t) => t.problems.length).length]);
    if (input.documentId) ctx.db.run("INSERT OR IGNORE INTO document_links(document_id, entity, entity_id) VALUES(?, 'import', ?)", [input.documentId, importId]);
    input.trades.forEach((t, i) => {
      if (recorded[i] && t.reference) ctx.db.run('UPDATE trades SET reference = COALESCE(reference, ?) WHERE id = ?', [t.reference, recorded[i]]);
    });
    for (const t of [...fresh].sort((a, b) => a.date!.localeCompare(b.date!))) {
      const known = ctx.db.get('SELECT id FROM securities WHERE code = ?', [t.code]);
      saveTrade(ctx, {
        id: '', securityId: known ? String(known.id) : saveSecurity(ctx, { code: t.code, name: t.code, kind: 'share' }), accountId: input.accountId, date: t.date!, type: t.type!, quantity: t.quantity,
        unitPriceCents: t.unitPriceCents, brokerageCents: t.brokerageCents + t.gstCents, gstCents: t.gstCents, settlementDate: t.settlementDate, reference: t.reference, importId,
      });
    }
    recordChange(ctx, 'import', importId, 'imported', null, `${fresh.length} trades`, `Share trades from ${input.fileName}`);
  });
  ctx.changed('imports');
  ctx.changed('accounts');
  return { importId, added: fresh.length, alreadyRecorded: recorded.filter(Boolean).length };
}

/** Remove the trades an import added, and any security that has nothing else recorded. */
export function undoTradeImport(ctx: Ctx, importId: string): number {
  const rows = ctx.db.all('SELECT id, security_id FROM trades WHERE import_id = ?', [importId]);
  if (!rows.length) return 0;
  ctx.db.run('DELETE FROM trades WHERE import_id = ?', [importId]);
  for (const id of new Set(rows.map((r) => String(r.security_id)))) {
    ctx.db.run(`DELETE FROM securities WHERE id = ? AND NOT EXISTS (SELECT 1 FROM trades WHERE security_id = securities.id)
      AND NOT EXISTS (SELECT 1 FROM dividends WHERE security_id = securities.id) AND NOT EXISTS (SELECT 1 FROM valuations WHERE security_id = securities.id)`, [id]);
  }
  ctx.changed('investments');
  return rows.length;
}
