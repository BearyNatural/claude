import { describe, expect, it } from 'vitest';
import { testCtx } from '../helpers/ctx';
import { AppDatabase } from '@main/db/database';
import { MIGRATIONS, SCHEMA_VERSION, migrate } from '@main/db/schema';
import { Ctx, addBalance, saveAccount, saveCategory } from '@main/services/core';
import { addManualTransaction, updateTransaction } from '@main/services/transactions';
import { confirmRecurring, recurringList } from '@main/services/insights';
import { saveBill } from '@main/services/budgeting';
import { buildAssumptions, cashflowCalendar, saveLoan, setCashFlowIncome } from '@main/services/planning';
import { ForecastAssumptions, runForecast, scenarioTemplates } from '@domain/planning/forecast';
import { addDays } from '@domain/dates';

const TODAY = '2026-12-24';
const KEY = 'in:EXAMPLECO';

/** Fictional: fortnightly pay from "Exampleco", first filed under dividends by mistake. */
async function setUp() {
  const ctx = await testCtx(TODAY);
  const everyday = saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
  addBalance(ctx, everyday, TODAY, 1000000, 'manual', null);
  const add = (date: string, cents: number, description: string, categoryId: string) => addManualTransaction(ctx, { accountId: everyday, date, amountCents: cents, description, categoryId } as never).id;
  const pays = Array.from({ length: 8 }, (_, i) => add(addDays('2026-12-18', -14 * (7 - i)), 200000, 'EXAMPLECO 0042', 'income.dividends'));
  return { ctx, everyday, add, pays };
}
const pay = (ctx: Ctx) => recurringList(ctx).confirmed.find((r) => r.key === KEY)!;
const confirm = (ctx: Ctx, categoryId: string | null) => {
  const l = recurringList(ctx);
  const r = [...l.confirmed, ...l.suggested].find((x) => x.key === KEY)!;
  confirmRecurring(ctx, { key: r.key, name: r.name, direction: r.direction, frequency: r.frequency, amountCents: r.amountCents, amountVaries: r.amountVaries, nextExpected: r.nextExpected, lastSeen: r.lastSeen, categoryId, accountId: r.accountId, isSubscription: false } as never);
};

describe('pay in the cash flow', () => {
  it('follows the category of its latest transactions, even when it was confirmed under another one', async () => {
    const { ctx, pays } = await setUp();
    confirm(ctx, 'income.dividends');
    expect(pay(ctx).categoryId).toBe('income.dividends');
    // Only the latest few are corrected; older ones still outnumber them.
    for (const id of pays.slice(-2)) updateTransaction(ctx, id, { categoryId: 'income.salary' });
    expect(pay(ctx).categoryId).toBe('income.salary');
    const events = cashflowCalendar(ctx, 60).events.filter((e) => e.amountCents === 200000);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.every((e) => e.kind === 'employment')).toBe(true);
  });

  it('keeps a category picked for the item itself, and knows your own subcategories of pay', async () => {
    const { ctx } = await setUp();
    const own = saveCategory(ctx, { name: 'Second job', parentId: 'income.salary', kind: 'income', nature: null });
    confirm(ctx, own);
    expect(pay(ctx).categoryId).toBe(own);
    expect(buildAssumptions(ctx).income[0]).toMatchObject({ kind: 'employment', counted: true });
    confirm(ctx, 'income.dividends'); // same as its transactions again
    expect(buildAssumptions(ctx).income[0]).toMatchObject({ kind: 'investment-income', counted: false });
  });
});

describe('choosing which income is spending money', () => {
  async function withInvestments() {
    const s = await setUp();
    for (const id of s.pays) updateTransaction(s.ctx, id, { categoryId: 'income.salary' });
    const shares = saveAccount(s.ctx, { name: 'Shares', type: 'brokerage' });
    addBalance(s.ctx, shares, TODAY, 5000000, 'manual', null);
    s.add('2026-03-20', 30000, 'ALPHA LTD DIVIDEND', 'income.dividends');
    s.add('2026-10-02', 50000, 'BETA LTD DISTRIBUTION', 'income.dividends');
    return s;
  }

  it('leaves dividends and interest out until they are ticked, then remembers the choice', async () => {
    const { ctx } = await withInvestments();
    const list = () => Object.fromEntries(buildAssumptions(ctx).income.map((i) => [i.id, i]));
    expect(list()).toMatchObject({
      [`rec-${KEY}`]: { counted: true },
      'dividends-average': { counted: false, amountCents: 20000, frequency: 'quarterly', staysIn: 'investments' },
      'savings-interest': { counted: false, staysIn: 'savings' },
    });
    const kinds = () => new Set(cashflowCalendar(ctx, 120).events.map((e) => e.kind));
    expect(kinds()).toContain('employment');
    expect(kinds()).not.toContain('investment-income');
    expect(kinds()).not.toContain('savings-interest');

    setCashFlowIncome(ctx, 'dividends-average', true);
    setCashFlowIncome(ctx, 'savings-interest', true);
    expect(kinds()).toContain('investment-income');
    expect(kinds()).toContain('savings-interest');
    setCashFlowIncome(ctx, `rec-${KEY}`, false);
    expect(kinds()).not.toContain('employment');
    expect(list()['dividends-average'].counted).toBe(true);
  });

  it('moves money rather than making or losing it', async () => {
    const { ctx } = await withInvestments();
    const flat = () => ({ ...buildAssumptions(ctx, 24).assumptions, investmentReturnPercent: 0, savingsInterestPercent: 0 });
    const kept = runForecast(flat());
    setCashFlowIncome(ctx, 'dividends-average', true);
    const spent = runForecast(flat());
    expect(spent.end.cashCents - kept.end.cashCents).toBe(kept.end.investmentsCents - spent.end.investmentsCents);
    expect(spent.end.cashCents).toBeGreaterThan(kept.end.cashCents);
    expect(spent.end.netPositionCents).toBe(kept.end.netPositionCents);

    setCashFlowIncome(ctx, `rec-${KEY}`, false);
    const saved = runForecast(flat());
    expect(saved.end.keptSavingsCents).toBe(saved.totals.keptIncomeCents);
    expect(saved.end.cashCents + saved.end.keptSavingsCents).toBe(spent.end.cashCents);
    expect(saved.end.netPositionCents).toBe(spent.end.netPositionCents);
  });

  it('counts interest deposits once', async () => {
    const { ctx, add } = await withInvestments();
    for (const m of ['07', '08', '09', '10', '11']) add(`2026-${m}-28`, 1500, 'CREDIT INTEREST', 'income.interest');
    const b = buildAssumptions(ctx);
    expect(b.income.filter((i) => /interest/i.test(i.name)).map((i) => i.id)).toEqual(['savings-interest']);
    expect(b.provenance.join(' ')).toMatch(/not listed separately/);
  });
});

describe('retirement scenario', () => {
  const base: ForecastAssumptions = {
    startDate: '2026-12-24', months: 24, startingCashCents: 1000000, startingCashAsOf: null, startingCashNote: '', inflationPercent: 0, wageGrowthPercent: 0, savingsInterestPercent: 4,
    investmentReturnPercent: 5, startingInvestmentsCents: 10000000, keepSavingsInterest: true, oneOffs: [], termDeposits: [], mortgage: null, lowBalanceThresholdCents: 0,
    streams: [
      { id: 'pay', name: 'Pay', direction: 'in', kind: 'employment', amountCents: 200000, frequency: 'fortnightly', startDate: '2027-01-01' },
      { id: 'div', name: 'Dividends', direction: 'in', kind: 'investment-income', amountCents: 100000, frequency: 'quarterly', startDate: '2027-01-15', kept: true, fromInvestments: true },
    ],
  } as ForecastAssumptions;

  it('stops pay and starts spending dividends and interest from the same date', () => {
    const t = scenarioTemplates('2026-12-24').find((x) => x.id === 'tpl-retirement')!;
    const r = runForecast(base, t);
    const from = '2027-12-24';
    const dates = (kind: string) => r.events.filter((e) => e.kind === kind).map((e) => e.date);
    expect(dates('employment').every((d) => d < from)).toBe(true);
    expect(dates('investment-income').length).toBe(4);
    expect([...dates('investment-income'), ...dates('savings-interest')].every((d) => d >= from)).toBe(true);
    const released = r.events.filter((e) => e.kind === 'kept-savings');
    expect(released.map((e) => e.date)).toEqual([from]);
    expect(released[0].amountCents).toBeGreaterThan(0);
    expect(r.end.keptSavingsCents).toBe(0);
    // Without the scenario the same interest is still there, just kept.
    const now = runForecast(base);
    expect(now.events.some((e) => e.kind === 'savings-interest' || e.kind === 'investment-income')).toBe(false);
    expect(now.end.keptSavingsCents).toBe(now.totals.savingsInterestCents);
  });

  it('gives forecasts saved by earlier versions the same result as before', () => {
    const old = { ...base, keepSavingsInterest: undefined, streams: [base.streams[0]] };
    const r = runForecast(old);
    expect(r.end.keptSavingsCents).toBe(0);
    expect(r.events.some((e) => e.kind === 'savings-interest')).toBe(true);
  });
});

it('upgrades existing data without changing budgets or recurring items', async () => {
  const db = await AppDatabase.openMemory();
  for (const m of MIGRATIONS.filter((x) => x.version <= 3)) m.up(db);
  db.run("INSERT INTO meta(key, value) VALUES('schema_version', '3') ON CONFLICT(key) DO UPDATE SET value = '3'");
  db.run("INSERT INTO budgets(id, name, method, frequency, is_active, created_at) VALUES('b', 'Mine', 'manual', 'monthly', 1, 'x')");
  db.run("INSERT INTO recurring(id, name, match_key, direction, frequency, amount_cents, category_id, status, created_at) VALUES('r', 'Pay', 'in:EXAMPLECO', 'in', 'fortnightly', 200000, 'income.dividends', 'confirmed', 'x')");
  let copied = 0;
  expect(migrate(db, () => copied++)).toEqual({ from: 3, to: SCHEMA_VERSION });
  expect(copied).toBe(1);
  expect(db.get('SELECT name, increase_percent, round_to_cents FROM budgets')).toEqual({ name: 'Mine', increase_percent: 0, round_to_cents: 100 });
  expect(db.get('SELECT amount_cents, category_chosen FROM recurring')).toEqual({ amount_cents: 200000, category_chosen: 0 });
});

it('counts a bill or loan repayment once, however the bank words it', async () => {
  const ctx = await testCtx(TODAY);
  const everyday = saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
  addBalance(ctx, everyday, TODAY, 500000, 'manual', null);
  const add = (date: string, cents: number, description: string, categoryId: string) => addManualTransaction(ctx, { accountId: everyday, date, amountCents: cents, description, categoryId } as never);
  for (const m of ['07', '08', '09', '10', '11', '12']) {
    add(`2026-${m}-09`, -28650, 'KOALA HEALTH COVER', 'health.insurance');
    add(`2026-${m}-15`, -48000, 'AUTOPAY CAR LOAN DD', 'transport');
    add(`2026-${m}-20`, -48000, 'SOFA WAREHOUSE', 'shopping.general'); // same amount, not the loan
    add(`2026-${m}-03`, -10000, 'WOOLWORTHS 1234', 'food.groceries');
  }
  saveBill(ctx, { name: 'Health insurance', amountCents: 28650, frequency: 'monthly', nextDue: '2027-01-09', categoryId: null, accountId: null, autoPay: false, reminderDays: 0, reminderEnabled: false, active: true, matchText: 'koala', notes: null });
  const car = saveAccount(ctx, { name: 'Car loan', type: 'car-loan' });
  saveLoan(ctx, { accountId: car, name: 'Car loan', kind: 'car-loan', balanceCents: 1000000, ratePercent: 8, repaymentCents: 48000, frequency: 'monthly', remainingTermMonths: 24, offsetAccountId: null, extraRepaymentCents: 0, asOf: TODAY, rateChanges: [], notes: null } as never);
  for (const r of recurringList(ctx).suggested.filter((x) => /Koala|Loan|Autopay/i.test(x.name))) confirmRecurring(ctx, { ...r, isSubscription: false } as never);

  const streams = buildAssumptions(ctx).assumptions.streams;
  expect(streams.filter((s) => s.amountCents === 28650).map((s) => s.source)).toEqual(['Bill you entered']);
  expect(streams.filter((s) => s.amountCents === 48000).map((s) => s.source)).toEqual(['Loan you entered']);
  const living = streams.find((s) => s.id === 'living')!;
  expect(living.source).toMatch(/Average of 12 transactions/); // groceries and the sofa shop only
  expect(living.amountCents).toBe(Math.round((6 * (48000 + 10000) / 171) * 7)); // 3 July to 20 December
});
