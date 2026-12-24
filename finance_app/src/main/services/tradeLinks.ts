import { Ctx, NOT_IN_SUPER } from './core';
import { readTradeDescription } from '../../domain/import/brokerTrades';
import { diffDays } from '../../domain/dates';
import { tradeValueCents } from '../../domain/investments';
import type { TransactionTrade } from '../../shared/types';

/**
 * Matches share purchases and sales on a cash account ("Bght 400 XYZ @ 2.0000 AUD 1001") to the trades
 * recorded under Investments. Worked out whenever it is needed rather than stored, so it doesn't
 * matter which file is imported first, and undoing either import leaves nothing behind.
 */

interface CashRow { id: string; date: string; amountCents: number; description: string }

function recordedTrades(ctx: Ctx) {
  return ctx.db.all('SELECT t.*, s.code FROM trades t JOIN securities s ON s.id = t.security_id WHERE t.cost_unknown = 0').map((r) => {
    const t = { type: r.type as 'buy' | 'sell', quantity: Number(r.quantity), unitPriceCents: Number(r.unit_price_cents), brokerageCents: Number(r.brokerage_cents) };
    return { ...t, id: String(r.id), code: String(r.code).toUpperCase(), date: String(r.date), gstCents: Number(r.gst_cents), reference: r.reference === null ? null : String(r.reference), totalCents: tradeValueCents(t) };
  });
}

/** For each share purchase or sale among these transactions: its parts, from the matching trade. */
export function tradesOnTransactions(ctx: Ctx, rows: CashRow[]): Map<string, TransactionTrade> {
  const out = new Map<string, TransactionTrade>();
  const wanted = rows.map((row) => ({ row, seen: readTradeDescription(row.description) })).filter((x) => x.seen);
  if (!wanted.length) return out;
  const trades = recordedTrades(ctx);
  const byReference = new Map(trades.filter((t) => t.reference).map((t) => [t.reference, t]));
  const taken = new Set<string>();
  for (const { row, seen } of wanted) {
    const s = seen!;
    const byNumber = s.reference ? byReference.get(s.reference) : undefined;
    // The confirmation number decides. Without one on both sides, everything else has to agree.
    const t = byNumber?.type === s.type ? byNumber : trades.find((x) => !taken.has(x.id) && (!x.reference || !s.reference) && x.type === s.type && x.code === s.code && x.quantity === s.quantity
      && x.totalCents === Math.abs(row.amountCents) && Math.abs(diffDays(x.date, row.date)) <= 10);
    if (t) taken.add(t.id);
    out.set(row.id, {
      tradeId: t?.id ?? null, code: s.code, type: s.type, quantity: s.quantity, unitPriceCents: t?.unitPriceCents ?? s.unitPriceCents, tradeDate: t?.date ?? null,
      valueCents: t ? Math.round(t.quantity * t.unitPriceCents) : null, brokerageCents: t ? t.brokerageCents - t.gstCents : null, gstCents: t?.gstCents ?? null, totalCents: t?.totalCents ?? null,
    });
  }
  return out;
}

export interface TradePayments {
  /** Trade id → where the money left or arrived. */
  payments: Record<string, { transactionId: string; date: string; accountName: string; amountCents: number }>;
  /** Share purchases and sales on a cash account with no matching trade. */
  notRecorded: number;
}

export function tradePayments(ctx: Ctx): TradePayments {
  const rows = ctx.db.all(`SELECT t.id, t.date, t.amount_cents, t.original_description, a.name FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.original_description LIKE '%@%' AND t.${NOT_IN_SUPER} ORDER BY t.date`)
    .map((r) => ({ id: String(r.id), date: String(r.date), amountCents: Number(r.amount_cents), description: String(r.original_description), accountName: String(r.name) }));
  const links = tradesOnTransactions(ctx, rows);
  const out: TradePayments = { payments: {}, notRecorded: 0 };
  for (const r of rows) {
    const link = links.get(r.id);
    if (!link) continue;
    if (link.tradeId) out.payments[link.tradeId] = { transactionId: r.id, date: r.date, accountName: r.accountName, amountCents: r.amountCents };
    else out.notRecorded++;
  }
  return out;
}
