import { describe, expect, it } from 'vitest';
import { testCtx } from '../helpers/ctx';
import { addBalance, deleteAccount, listAccounts, saveAccount } from '@main/services/core';
import { netWorth } from '@main/services/insights';
import { buildAssumptions, listTermDeposits, saveTermDeposit } from '@main/services/planning';
import { fillFromAccount, tdFieldsFromAccount } from '@domain/planning/termDeposits';

// Fictional bank and figures.
async function setUp() {
  const ctx = await testCtx('2026-12-23');
  const id = saveAccount(ctx, { name: 'Rainy day TD', type: 'term-deposit', institution: 'Example Bank', number: '12345678' });
  addBalance(ctx, id, '2026-06-30', 2000000, 'imported', null);
  addBalance(ctx, id, '2026-09-30', 2025000, 'imported', null);
  const account = () => listAccounts(ctx).find((a) => a.id === id)!;
  return { ctx, id, account };
}
const TERMS = { maturityDate: '2027-03-30', interestFrequency: 'at-maturity', interestHandling: 'paid-out' } as const;

describe('term deposit accounts on the Term deposits screen', () => {
  it('lists the account until its rate and maturity date are added, then shows it as a deposit', async () => {
    const { ctx, id, account } = await setUp();
    saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
    const before = listTermDeposits(ctx);
    expect(before.deposits).toEqual([]);
    expect(before.accountsNeedingDetails.map((a) => [a.name, a.balance?.balanceCents])).toEqual([['Rainy day TD', 2025000]]);
    expect(buildAssumptions(ctx).warnings.join(' ')).toMatch(/Rainy day TD: no maturity date yet/);

    const f = tdFieldsFromAccount(account());
    expect(f).toEqual({ institution: 'Example Bank', name: 'Rainy day TD', principalCents: 2025000, startDate: '2026-09-30', annualRatePercent: null });
    const worth = netWorth(ctx).netCents;
    expect(worth).toBe(2025000);
    saveTermDeposit(ctx, { ...f, ...TERMS, startDate: f.startDate!, id: '', annualRatePercent: 5, accountId: id });

    const after = listTermDeposits(ctx);
    expect(after.accountsNeedingDetails).toEqual([]);
    expect(after.deposits[0]).toMatchObject({ accountId: id, account: { name: 'Rainy day TD', numberMasked: '••5678', balanceCents: 2025000, balanceDate: '2026-09-30' } });
    expect(after.deposits[0].schedule.totalInterestCents).toBe(Math.round(2025000 * 0.05 * 181 / 365));
    expect(netWorth(ctx).netCents).toBe(worth); // the account is counted, the deposit's details are not added on top
    expect(buildAssumptions(ctx).warnings.join(' ')).not.toMatch(/no maturity date/);
  });

  it('asks again once the deposit has matured, but not for closed or archived accounts', async () => {
    const { ctx, id, account } = await setUp();
    const td = { ...TERMS, id: '', institution: 'Example Bank', principalCents: 2000000, startDate: '2026-06-30', annualRatePercent: 5, accountId: id };
    const tdId = saveTermDeposit(ctx, td);
    expect(listTermDeposits(ctx).accountsNeedingDetails).toEqual([]);
    saveTermDeposit(ctx, { ...td, id: tdId, status: 'matured' });
    expect(listTermDeposits(ctx).accountsNeedingDetails).toHaveLength(1);
    for (const status of ['closed', 'archived'] as const) {
      saveAccount(ctx, { id, name: account().name, type: 'term-deposit', status });
      expect(listTermDeposits(ctx).accountsNeedingDetails).toEqual([]);
    }
  });

  it('keeps the deposit when its account is deleted, and refuses an account that is gone', async () => {
    const { ctx, id } = await setUp();
    const td = { ...TERMS, id: '', institution: 'Example Bank', principalCents: 2000000, startDate: '2026-06-30', annualRatePercent: 5, accountId: id };
    saveTermDeposit(ctx, td);
    deleteAccount(ctx, id);
    expect(listTermDeposits(ctx).deposits[0]).toMatchObject({ accountId: null, account: null });
    expect(() => saveTermDeposit(ctx, td)).toThrow(/no longer exists/);
  });

  it('fills blanks from the chosen account and keeps what was typed', () => {
    const blank = { institution: '', name: null, principalCents: 0, startDate: null, annualRatePercent: null };
    const a = { name: 'TD one', institution: 'Example Bank', interestRate: 4.8, balance: { balanceCents: 1000000, date: '2026-09-30' } };
    const b = { name: 'TD two', institution: 'Mutual Example', interestRate: null, balance: null };
    const one = fillFromAccount(blank, a, null);
    expect(one).toEqual({ institution: 'Example Bank', name: 'TD one', principalCents: 1000000, startDate: '2026-09-30', annualRatePercent: 4.8 });
    expect(fillFromAccount(one, b, a)).toEqual({ institution: 'Mutual Example', name: 'TD two', principalCents: 0, startDate: null, annualRatePercent: null });
    expect(fillFromAccount({ ...one, principalCents: 900000, annualRatePercent: 5.1 }, b, a)).toMatchObject({ name: 'TD two', principalCents: 900000, annualRatePercent: 5.1 });
    expect(fillFromAccount(one, null, a)).toEqual(blank);
  });
});
