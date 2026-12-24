import { describe, expect, it } from 'vitest';
import { enc, testCtx } from '../helpers/ctx';
import { saveAccount } from '@main/services/core';
import { applyImportMapping, commitImport, commitTrades, inbox, openImport, previewImport, undoImport } from '@main/services/imports';
import { listTransactions } from '@main/services/transactions';
import { investmentsOverview } from '@main/services/taxes';
import { applyMapping, detectMapping, readDelimited } from '@domain/import/csv';
import { readTradeDescription } from '@domain/import/brokerTrades';
import { periodTotals } from '@domain/analysis';
import { cleanDescription } from '@domain/categorise/clean';

// A broker's cash account and its confirmations. Fictional account, codes, numbers and prices.
const CASH = [
  '"Date","Description","Debit $","Credit $","Balance $"',
  '"01/03/2026","OPENING BALANCE","","","0.00"',
  '"03/03/2026","EXTERNAL - my bank investing T","","900.00","900.00"',
  '"05/03/2026","Bght 400 XYZ @ 2.0000 AUD 1001","811.00","","89.00"',
  '"12/03/2026","EXTERNAL - DIV XYZ DIVIDEND TRA","","21.40","110.40"',
  '"13/03/2026","EXTERNAL - DIV ABC DST MAR TRAN","","12.35","122.75"',
  '"17/03/2026","EXTERNAL - my bank investing T","","700.00","822.75"',
  '"20/03/2026","Bght 300 ABC @ 1.2500 AUD 1002","375.00","","447.75"',
  '"20/03/2026","Bght 300 ABC @ 1.2500 AUD 1003","375.00","","72.75"',
  '"26/03/2026","Sold 400 XYZ @ 1.5000 AUD 1004","","589.00","661.75"',
  '"01/04/2026","EXTERNAL - Interest","","0.31","662.06"',
  '"02/04/2026","CLOSING BALANCE","","","662.06"',
  '',
  '"","TOTALS","1561.00","2223.06",""',
].join('\n');
const TRADES = [
  'AsxCode,Confirmation Number,Order Type,Trade Date,Settlement Date,Avg Price,Quantity,Brokerage,GST,Consideration',
  'XYZ,1004,Sell,2026-03-24,2026-03-26,1.5000 AUD,400,10.00,1.00,589.00',
  'ABC,1003,Buy,2026-03-18,2026-03-20,1.2500 AUD,300,0.00,0.00,375.00',
  'ABC,1002,Buy,2026-03-18,2026-03-20,1.2500 AUD,300,0.00,0.00,375.00',
  'XYZ,1001,Buy,2026-03-03,2026-03-05,2.0000 AUD,400,10.00,1.00,811.00',
].join('\n');

async function setUp() {
  const ctx = await testCtx('2026-04-10');
  const cash = saveAccount(ctx, { name: 'Broker cash', type: 'brokerage-cash' });
  const shares = saveAccount(ctx, { name: 'My shares', type: 'brokerage' });
  const importCash = async () => {
    const s = await openImport(ctx, 'cash.csv', enc(CASH));
    const p = previewImport(ctx, s.sessionId, 0, cash);
    return commitImport(ctx, { sessionId: s.sessionId, statementIndex: 0, accountId: cash, rows: p.rows.map((r) => ({ index: r.index, include: r.include })) });
  };
  const importTrades = async () => {
    const s = await openImport(ctx, 'trades.csv', enc(TRADES));
    return commitTrades(ctx, { sessionId: s.sessionId, accountId: shares, skipRows: [] });
  };
  const all = () => [...listTransactions(ctx, { limit: 100 }).rows, ...inbox(ctx).rows];
  return { ctx, cash, importCash, importTrades, all };
}

describe('a broker’s cash account', () => {
  it('reads “Debit $” and “Credit $”, the printed balances, and nothing twice', () => {
    const rows = readDelimited(CASH);
    const d = detectMapping(rows);
    expect(d.mapping).toMatchObject({ amountMode: 'debit-credit', debit: 2, credit: 3, balance: 4 });
    expect(d.questions).toEqual([]);
    const st = applyMapping(rows, d.mapping!);
    expect(st.transactions.map((t) => t.amountCents)).toEqual([90000, -81100, 2140, 1235, 70000, -37500, -37500, 58900, 31]);
    expect(st).toMatchObject({ openingBalanceCents: 0, closingBalanceCents: 66206, rejectedRows: [], confidence: 'high' });
  });

  it('works out money out and money in from the balance when the headings say neither', () => {
    const d = detectMapping(readDelimited(CASH.replace('"Debit $","Credit $"', '"Taken","Added"')));
    expect(d.mapping).toMatchObject({ amountMode: 'debit-credit', debit: 2, credit: 3, balance: 4 });
  });

  it('ignores a saved layout that left the money going out behind', async () => {
    const { ctx, cash } = await setUp();
    const s = await openImport(ctx, 'cash.csv', enc(CASH));
    applyImportMapping(ctx, s.sessionId, { kinds: ['date', 'description', 'ignore', 'amount', 'balance'], headerRow: 0, firstDataRow: 1, dateFormat: 'DMY', positiveIsCredit: true });
    const r = commitImport(ctx, { sessionId: s.sessionId, statementIndex: 0, accountId: cash, rows: [], saveProfileName: 'Broker cash' });
    undoImport(ctx, r.importId);
    const again = await openImport(ctx, 'cash.csv', enc(CASH));
    expect(again.needsMapping).toBe(false);
    expect(previewImport(ctx, again.sessionId, 0, cash).rows).toHaveLength(9);
  });

  it('gives purchases, sales, dividends and interest their categories, and reconciles', async () => {
    const { importCash, all } = await setUp();
    expect((await importCash()).reconciliation).toMatchObject({ status: 'reconciled', closingCents: 66206 });
    const cat = Object.fromEntries(all().map((t) => [t.originalDescription, t.categoryId]));
    expect(cat).toEqual({
      'EXTERNAL - my bank investing T': null, 'Bght 400 XYZ @ 2.0000 AUD 1001': 'investments.shares', 'EXTERNAL - DIV XYZ DIVIDEND TRA': 'income.dividends', 'EXTERNAL - DIV ABC DST MAR TRAN': 'income.dividends',
      'Bght 300 ABC @ 1.2500 AUD 1002': 'investments.shares', 'Bght 300 ABC @ 1.2500 AUD 1003': 'investments.shares', 'Sold 400 XYZ @ 1.5000 AUD 1004': 'investments.sales', 'EXTERNAL - Interest': 'income.interest',
    });
    expect(all().find((t) => /DST/.test(t.originalDescription))!.incomeType).toBe('managed-fund-distribution');
    expect(all().filter((t) => t.status === 'staged').map((t) => t.originalDescription)).toEqual(Array(2).fill('EXTERNAL - my bank investing T'));
    expect(all().find((t) => /1001/.test(t.originalDescription))!.categoryExplanation).toMatch(/"BGHT \* @ \*"/);
    // "EXTERNAL" is the broker's wording, not a business that every row belongs to.
    expect(cleanDescription('EXTERNAL - DIV XYZ DIVIDEND TRA')).toBe('DIV XYZ DIVIDEND TRA');
  });
});

describe('linking the cash account to the trades', () => {
  it.each(['trades first', 'cash first'])('shows what each payment was made of (%s)', async (order) => {
    const { ctx, importCash, importTrades, all } = await setUp();
    if (order === 'cash first') {
      await importCash();
      expect(investmentsOverview(ctx)).toMatchObject({ payments: {}, notRecorded: 4 });
      expect(all().find((t) => /1001/.test(t.originalDescription))!.trade).toMatchObject({ tradeId: null, code: 'XYZ', valueCents: null });
      await importTrades();
    } else {
      await importTrades();
      await importCash();
    }
    const trade = (no: string) => all().find((t) => t.originalDescription.endsWith(no))!.trade;
    expect(trade('1001')).toMatchObject({ type: 'buy', tradeDate: '2026-03-03', quantity: 400, valueCents: 80000, brokerageCents: 1000, gstCents: 100, totalCents: 81100 });
    expect(trade('1004')).toMatchObject({ type: 'sell', valueCents: 60000, brokerageCents: 1000, gstCents: 100, totalCents: 58900 });
    expect(all().filter((t) => !/@/.test(t.originalDescription)).every((t) => t.trade === null)).toBe(true);
    const ov = investmentsOverview(ctx);
    expect(ov.notRecorded).toBe(0);
    expect(Object.keys(ov.payments)).toHaveLength(4);
    expect(new Set(Object.values(ov.payments).map((p) => p.transactionId)).size).toBe(4); // identical trades each have their own payment
    expect(ov.payments[ov.trades[0].id]).toMatchObject({ date: '2026-03-05', accountName: 'Broker cash', amountCents: -81100 });
  });

  it('matches on the trade itself when the broker gives no number', async () => {
    const { ctx, importCash } = await setUp();
    const s = await openImport(ctx, 't.csv', enc('Date,Code,Type,Quantity,Price,Brokerage\n03/03/2026,XYZ,Buy,400,2.00,11.00\n18/03/2026,ABC,Buy,300,1.30,0.00\n'));
    commitTrades(ctx, { sessionId: s.sessionId, accountId: saveAccount(ctx, { name: 'Other', type: 'brokerage' }), skipRows: [] });
    await importCash();
    expect(Object.values(investmentsOverview(ctx).payments).map((p) => p.amountCents)).toEqual([-81100]); // ABC: a different amount
  });

  it('only reads real trade descriptions', () => {
    expect(readTradeDescription('Bght 1,560 AB1 @ 0.0650 AUD 1009')).toEqual({ type: 'buy', code: 'AB1', quantity: 1560, unitPriceCents: 6.5, reference: '1009' });
    expect(readTradeDescription('CAFE @ 12 SMITH ST')).toBeNull();
    expect(readTradeDescription('EXTERNAL - DIV XYZ DIVIDEND')).toBeNull();
  });
});

it('counts money moved to the broker and then used to buy shares once', () => {
  const cats = new Map([['investments.shares', { id: 'investments.shares', parentId: null, name: 'Shares', kind: 'investment', nature: null }]]) as unknown as Parameters<typeof periodTotals>[2];
  const tx = (accountId: string, amountCents: number, categoryId: string | null) => ({ id: `${accountId}${amountCents}`, accountId, date: '2026-03-05', amountCents, description: 'x', categoryId, isTransfer: !categoryId, isOneOff: false, incomeType: null }) as unknown as Parameters<typeof periodTotals>[0][number];
  const saved = (list: ReturnType<typeof tx>[]) => periodTotals(list, { start: '2026-03-01', end: '2026-03-31' }, cats, new Set(['broker'])).savingsCents;
  const transfer = [tx('bank', -90000, null), tx('broker', 90000, null)];
  const purchase = tx('broker', -81100, 'investments.shares');
  expect(saved(transfer)).toBe(90000);
  expect(saved([...transfer, purchase])).toBe(90000);
  expect(saved([purchase])).toBe(81100); // the transfer isn't linked: the purchase still counts
  expect(saved([tx('broker', 58900, 'investments.shares')])).toBe(0); // selling shares into the cash account is not withdrawing savings
  expect(saved([tx('bank', -81100, 'investments.shares')])).toBe(81100);
});
