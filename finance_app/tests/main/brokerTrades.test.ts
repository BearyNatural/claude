import { describe, expect, it } from 'vitest';
import { enc, testCtx } from '../helpers/ctx';
import { AppDatabase } from '@main/db/database';
import { MIGRATIONS, SCHEMA_VERSION, migrate } from '@main/db/schema';
import { deleteAccount, saveAccount } from '@main/services/core';
import { applyImportMapping, commitImport, commitTrades, importSession, listImports, openImport, undoImport } from '@main/services/imports';
import { investmentsOverview, listTrades } from '@main/services/taxes';
import { coverageFor } from '@main/services/insights';
import { detectMapping, readDelimited } from '@domain/import/csv';
import { readBrokerTrades } from '@domain/import/brokerTrades';
import { reconcile } from '@domain/import/reconcile';
import { tradeValueCents } from '@domain/investments';
import { formatUnitPrice } from '@domain/money';

// A broker's confirmations export. Fictional account, codes, numbers and prices.
const HEAD = 'Account Number,Account Name,AsxCode,Confirmation Number,Order Type,As at Date,Trade Date,Settlement Date,Avg Price,Exch Rate,Price,Quantity,Brokerage,GST,Stampduty,Application Fee,OtherCharge,Fee,Discount,Consideration,Reverse Confirmation Number';
const row = (code: string, no: string, type: string, date: string, price: string, qty: number, brokerage: string, gst: string, total: string, reverses = '0', rate = '1.000000', cur = 'AUD') =>
  `900123,MX SAMPLE PERSON,${code},${no},${type},,${date},${date},"${price} ${cur}",${rate},${price}0000,${qty}.000000000,${brokerage},${gst},0.00,0.00,0.00,0.00,0.00,${total},${reverses},`;
const ROWS = [
  row('XYZ', '1009', 'Sell', '2026-10-14', '1.5000', 400, '10.00', '1.00', '589.0000'),
  row('LOW', '1008', 'Sell', '2026-07-08', '0.0650', 1000, '0.00', '0.00', '65.0000'),
  row('ABC', '1007', 'Buy', '2026-08-19', '1.8500', 400, '0.00', '0.00', '740.0000'),
  row('ABC', '1006', 'Buy', '2026-08-19', '1.8500', 400, '0.00', '0.00', '740.0000'), // a second, identical purchase
  row('ABC', '1005', 'Buy', '2026-05-13', '1.7367', 317, '0.00', '0.00', '550.5200'), // average price, rounded
  row('LOW', '1002', 'Buy', '2025-05-15', '0.1250', 1000, '0.00', '0.00', '125.0000'),
  row('XYZ', '1001', 'Buy', '2025-04-16', '2.0000', 400, '10.00', '1.00', '811.0000'),
];
const csv = (rows: string[]) => enc([HEAD, ...rows].join('\n'));
const TODAY = '2026-12-24';

async function setUp() {
  const ctx = await testCtx(TODAY);
  return { ctx, broker: saveAccount(ctx, { name: 'My shares', type: 'brokerage', number: '900123' }) };
}
const read = (rows: string[]) => readBrokerTrades(readDelimited([HEAD, ...rows].join('\n')))!;

describe('reading a broker’s trades', () => {
  it('splits each trade into shares, brokerage, GST and total', () => {
    const { trades, accountNumber } = read(ROWS);
    expect(accountNumber).toBe('900123');
    expect(trades.every((t) => !t.problems.length)).toBe(true);
    expect(trades[0]).toMatchObject({ code: 'XYZ', type: 'sell', date: '2026-10-14', quantity: 400, unitPriceCents: 150, valueCents: 60000, brokerageCents: 1000, gstCents: 100, totalCents: 58900, reference: '1009' });
    expect(trades[6]).toMatchObject({ code: 'XYZ', type: 'buy', valueCents: 80000, brokerageCents: 1000, gstCents: 100, totalCents: 81100 });
    expect(trades[1].unitPriceCents).toBe(6.5); // half a cent is kept
    // The broker's own total wins over a rounded average price.
    expect(trades[4]).toMatchObject({ valueCents: 55052, totalCents: 55052 });
    expect(formatUnitPrice(trades[4].unitPriceCents)).toBe('$1.7367');
    expect([6.5, 150, 3218, 123456].map(formatUnitPrice)).toEqual(['$0.065', '$1.50', '$32.18', '$1,234.56']);
  });

  it('reads other brokers’ headings, including GST inside the brokerage', () => {
    const t = readBrokerTrades(readDelimited('My trades\nCode,Company,Date,Type,Quantity,Unit Price ($),Trade Value ($),Brokerage+GST ($),GST ($),Contract Note,Total Value ($)\nXYZ,Example Ltd,16/04/2025,Sell,100,2.50,250.00,11.00,1.00,C77,239.00\n'))!.trades[0];
    expect(t).toMatchObject({ sourceRow: 3, date: '2025-04-16', valueCents: 25000, brokerageCents: 1000, gstCents: 100, totalCents: 23900, reference: 'C77', problems: [] });
    const plain = readBrokerTrades(readDelimited('Date,Code,Action,Units,Price,Brokerage\n16/04/2025,xyz,B,100,0.065,9.95\n'))!.trades[0];
    expect(plain).toMatchObject({ code: 'XYZ', type: 'buy', valueCents: 650, brokerageCents: 995, totalCents: 1645 });
    expect(plain.unitPriceCents).toBeCloseTo(6.5);
  });

  it('leaves out cancelled, foreign and inconsistent rows, and says why', () => {
    const { trades } = read([
      row('ABC', '1', 'Buy', '2026-05-13', '2.0000', 100, '0.00', '0.00', '200.0000'),
      row('ABC', '2', 'Sell', '2026-05-14', '2.0000', 100, '0.00', '0.00', '200.0000', '1'),
      row('USX', '3', 'Buy', '2026-05-13', '2.0000', 100, '0.00', '0.00', '300.0000', '0', '1.500000', 'USD'),
      row('ABC', '4', 'Buy', '2026-05-13', '2.0000', 100, '0.00', '0.00', '900.0000'),
    ]);
    expect(trades.map((t) => t.problems.join())).toEqual(['cancelled by a later confirmation', 'cancels confirmation 1', expect.stringMatching(/Australian dollars/), expect.stringMatching(/does not match/)]);
  });

  it('does not take a bank statement for a list of trades', () => {
    expect(readBrokerTrades(readDelimited('Date,Description,Type,Amount,Balance\n01/12/2026,SHOP,DR,-10.00,90.00\n02/12/2026,PAY,CR,50.00,140.00\n'))).toBeNull();
  });
});

describe('importing a broker’s trades', () => {
  it('records holdings, cost and capital gains, and no spending', async () => {
    const { ctx, broker } = await setUp();
    const s = await openImport(ctx, 'Confirmation.csv', csv(ROWS));
    expect(s).toMatchObject({ needsMapping: false, statements: [], trades: { suggestedAccountId: broker } });
    expect(commitTrades(ctx, { sessionId: s.sessionId, accountId: broker, skipRows: [] })).toMatchObject({ added: 7, alreadyRecorded: 0 });
    expect(ctx.db.scalar('SELECT COUNT(*) FROM transactions')).toBe(0);
    expect(ctx.db.scalar('SELECT COUNT(*) FROM balance_snapshots')).toBe(0);
    expect(listTrades(ctx).map(tradeValueCents).reduce((a, b) => a + b, 0)).toBe(81100 + 12500 + 55052 + 74000 + 74000 + 6500 + 58900);

    const ov = investmentsOverview(ctx, '2026-27');
    expect(ov.holdings.map((h) => [h.security.code, h.quantity, h.costBaseCents])).toEqual([['ABC', 1117, 55052 + 74000 + 74000]]);
    // Fees count on both sides: XYZ cost $811.00 and returned $589.00; LOW cost $125.00 and returned $65.00.
    expect(ov.capitalGains.events.map((e) => e.gainCents).sort()).toEqual([-22200, -6000]);
    expect(ov.capitalGains.missing).toEqual([]);
    // Trade dates say nothing about how much bank data there is.
    expect(coverageFor(ctx, { start: '2020-01-01', end: TODAY })).toBeNull();
  });

  it('adds only new trades from a later file, and keeps identical trades apart', async () => {
    const { ctx, broker } = await setUp();
    const go = async (rows: string[], skipRows: number[] = []) => { const s = await openImport(ctx, 'c.csv', csv(rows)); return { s, commit: () => commitTrades(ctx, { sessionId: s.sessionId, accountId: broker, skipRows }) }; };
    (await go(ROWS.slice(3))).commit();
    const later = await go(ROWS, [2]); // leaves out the XYZ sale in row 2
    expect(later.s.trades!.rows.map((t) => t.recorded)).toEqual([false, false, false, true, true, true, true]);
    expect(later.commit()).toMatchObject({ added: 2, alreadyRecorded: 4 });
    expect(listTrades(ctx)).toHaveLength(6);
    const again = await go(ROWS.slice(1));
    expect(again.commit).toThrow(/no new trades/);
  });

  it('can be undone from the import history', async () => {
    const { ctx, broker } = await setUp();
    const s = await openImport(ctx, 'c.csv', csv(ROWS));
    const { importId } = commitTrades(ctx, { sessionId: s.sessionId, accountId: broker, skipRows: [] });
    expect(listImports(ctx)[0]).toMatchObject({ trades: 7, added: 7, periodStart: null });
    expect(undoImport(ctx, importId)).toEqual({ removed: 7 });
    expect(listTrades(ctx)).toEqual([]);
    expect(investmentsOverview(ctx).securities).toEqual([]);
  });

  it('keeps the trades when their account is deleted, and needs an investment account', async () => {
    const { ctx, broker } = await setUp();
    const bank = saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
    const s = await openImport(ctx, 'c.csv', csv(ROWS));
    expect(() => commitTrades(ctx, { sessionId: s.sessionId, accountId: bank, skipRows: [] })).toThrow(/brokerage investment account/);
    commitTrades(ctx, { sessionId: s.sessionId, accountId: broker, skipRows: [] });
    deleteAccount(ctx, broker);
    expect(listTrades(ctx)).toHaveLength(7);
  });

  it('points out an earlier import of the same file as bank transactions', async () => {
    const { ctx, broker } = await setUp();
    // As older versions could: columns forced by hand, so the trades became transactions.
    const bankLike = enc('Date,Description,Amount\n2026-10-14,MX SAMPLE PERSON,1.00\n');
    const old = await openImport(ctx, 'c.csv', bankLike);
    applyImportMapping(ctx, old.sessionId, { kinds: ['date', 'description', 'amount'], headerRow: 0, firstDataRow: 1, dateFormat: 'YMD', positiveIsCredit: true });
    const r = commitImport(ctx, { sessionId: old.sessionId, statementIndex: 0, accountId: broker, rows: [] });
    const s = await openImport(ctx, 'c.csv', csv(ROWS));
    expect(s.alreadyImported).toBeNull();
    ctx.db.run('UPDATE imports SET file_sha256 = (SELECT file_sha256 FROM imports LIMIT 1) WHERE id = ?', [r.importId]);
    expect((await openImport(ctx, 'c.csv', bankLike)).alreadyImported).toMatchObject({ importId: r.importId, transactions: 1 });
    undoImport(ctx, r.importId);
    expect(importSession(ctx, s.sessionId).trades!.rows).toHaveLength(7);
  });
});

describe('numbers that are not balances', () => {
  // The same shape without a security code, so it is read as an ordinary export.
  const rows = readDelimited(['Account Number,Account Name,Trade Date,Fee,Consideration', '900123,MX SAMPLE,2026-10-14,1.00,589.00', '900123,MX SAMPLE,2026-10-12,0.00,822.00', '900123,MX SAMPLE,2026-09-11,0.00,833.00', '900123,MX SAMPLE,2026-09-02,0.00,801.15'].join('\n'));

  it('never uses an account number as the balance or the amount', () => {
    const d = detectMapping(rows);
    expect(d.mapping?.balance ?? null).toBeNull();
    expect(d.mapping?.amount).not.toBe(0);
    expect(d.questions.length).toBeGreaterThan(0); // asks, rather than guessing quietly
  });

  it('does not call a statement reconciled because a number never changes', () => {
    const tx = (amountCents: number) => ({ date: '2026-10-14', description: 'x', amountCents, balanceCents: 90012300, issues: [] });
    expect(reconcile({ openingCents: null, closingCents: null, transactions: [tx(100), tx(0), tx(0)] }).status).toBe('no-balances');
  });
});

it('upgrades existing trades unchanged', async () => {
  const db = await AppDatabase.openMemory();
  for (const m of MIGRATIONS.filter((x) => x.version <= 4)) m.up(db);
  db.run("INSERT INTO meta(key, value) VALUES('schema_version', '4') ON CONFLICT(key) DO UPDATE SET value = '4'");
  db.run("INSERT INTO securities(id, code, name, kind) VALUES('s', 'XYZ', 'Example', 'share')");
  db.run("INSERT INTO trades(id, security_id, date, type, quantity, unit_price_cents, brokerage_cents, created_at) VALUES('t', 's', '2026-01-02', 'buy', 10, 250, 995, 'x')");
  expect(migrate(db)).toEqual({ from: 4, to: SCHEMA_VERSION });
  expect(db.get('SELECT quantity, unit_price_cents, brokerage_cents, gst_cents, reference FROM trades')).toEqual({ quantity: 10, unit_price_cents: 250, brokerage_cents: 995, gst_cents: 0, reference: null });
});
