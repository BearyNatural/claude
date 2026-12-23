import { describe, expect, it } from 'vitest';
import { enc, testCtx } from '../helpers/ctx';
import { listAccounts, saveAccount } from '@main/services/core';
import { applyImportMapping, commitImport, openImport, previewImport } from '@main/services/imports';
import { listTransactions } from '@main/services/transactions';
import { superOverview } from '@main/services/taxes';
import { applyMapping, detectMapping, readDelimited } from '@domain/import/csv';
import { reconcile } from '@domain/import/reconcile';
import { isContributionTypeColumn, superCategoryFor } from '@domain/categorise/superannuation';

// A super fund's transaction export: contributions split by type, one column per investment
// option (empty here), and the amount in the last column. Fictional fund, employers and figures.
const HEAD = 'Date,Category,Title,Description,Payment period,SG Contributions,Employer additional,Salary sacrifice,Member additional,Option A,Option B,Cash,Total Amount';
const ROWS = [
  '2026-07-10,CONTRIBUTIONS,Contribution - Employer,EXAMPLE INSURANCE PTY LTD,2026-06-22/2026-07-05,500.00,0.0,0.0,0.0,,,,500.00',
  '2026-07-24,CONTRIBUTIONS,Contribution - Employer,EXAMPLE INSURANCE PTY LTD,2026-07-06/2026-07-19,500.00,0.0,0.0,0.0,,,,500.00',
  '2026-07-31,FEES,Tax benefit - Flat administration fee,,,,,,,,,,0.75',
  '2026-07-31,FEES,Fee - Flat administration fee,,,,,,,,,,-5.0',
  '2026-07-31,GOVERNMENT_TAXES,Tax - Contributions,,,,,,,,,,-150.00',
  '2026-08-07,CONTRIBUTIONS,Contribution - Employer,EXAMPLE INSURANCE PTY LTD,2026-07-20/2026-08-02,500.00,0.0,0.0,0.0,,,,500.00',
];
const csv = (rows: string[]) => enc([HEAD, ...rows].join('\n'));

async function setUp() {
  const ctx = await testCtx('2026-12-23');
  return { ctx, fund: saveAccount(ctx, { name: 'My super', type: 'superannuation' }) };
}

describe('super fund transaction export (CSV)', () => {
  it('reads the total, the title and the contribution type of every row', async () => {
    const { ctx, fund } = await setUp();
    const s = await openImport(ctx, 'super.csv', csv(ROWS));
    expect(s.needsMapping).toBe(false);
    expect(s.statements[0].rejectedRows).toEqual([]);
    const p = previewImport(ctx, s.sessionId, 0, fund);
    expect(p.rows.map((r) => [r.amountCents, r.description, r.suggestedCategoryId])).toEqual([
      [50000, 'Contribution - Employer – EXAMPLE INSURANCE PTY LTD', 'super.employer-sg'],
      [50000, 'Contribution - Employer – EXAMPLE INSURANCE PTY LTD', 'super.employer-sg'],
      [75, 'Tax benefit - Flat administration fee', 'super.tax'],
      [-500, 'Fee - Flat administration fee', 'super.fees'],
      [-15000, 'Tax - Contributions', 'super.tax'],
      [50000, 'Contribution - Employer – EXAMPLE INSURANCE PTY LTD', 'super.employer-sg'],
    ]);
    expect(p.reconciliation.status).toBe('no-balances');
    commitImport(ctx, { sessionId: s.sessionId, statementIndex: 0, accountId: fund, rows: [] });
    const posted = listTransactions(ctx, { accountId: fund, sort: 'date-asc' });
    expect(posted.total).toBe(6);
    expect(posted.rows[0].payee).toBe('EXAMPLE INSURANCE PTY LTD');
    expect(listAccounts(ctx).find((a) => a.id === fund)!.balance).toBeNull(); // no invented balance
    expect(superOverview(ctx, '2026-27').entries.filter((e) => e.kind === 'employer').reduce((a, e) => a + e.amountCents, 0)).toBe(150000);

    // A later download of the same year adds only the new rows.
    const again = await openImport(ctx, 'super-2.csv', csv([...ROWS, '2026-08-21,CONTRIBUTIONS,Contribution - Employer,EXAMPLE INSURANCE PTY LTD,2026-08-03/2026-08-16,500.00,0.0,0.0,0.0,,,,500.00']));
    expect(previewImport(ctx, again.sessionId, 0, fund).counts).toMatchObject({ total: 7, duplicates: 6 });
  });

  it('makes one transaction for each type when a payment covers several', async () => {
    const { ctx, fund } = await setUp();
    const s = await openImport(ctx, 'super.csv', csv([...ROWS, '2026-08-21,CONTRIBUTIONS,Contribution - Employer,EXAMPLE INSURANCE PTY LTD,,500.00,0.0,200.00,0.0,,,,700.00', '2026-08-22,CONTRIBUTIONS,Contribution - Member,,,0.0,0.0,0.0,50.00,,,,50.00']));
    expect(previewImport(ctx, s.sessionId, 0, fund).rows.slice(-3).map((r) => [r.amountCents, r.suggestedCategoryId])).toEqual([
      [50000, 'super.employer-sg'], [20000, 'super.employer-additional'], [5000, 'super.personal-after-tax'],
    ]);
    // Types that do not add up to the total are kept as one row to check.
    const odd = await openImport(ctx, 'odd.csv', csv([...ROWS, '2026-08-21,CONTRIBUTIONS,Contribution - Employer,EXAMPLE INSURANCE PTY LTD,,500.00,0.0,200.00,0.0,,,,650.00']));
    const row = previewImport(ctx, odd.sessionId, 0, fund).rows.at(-1)!;
    expect(row).toMatchObject({ amountCents: 65000, confidence: 'medium', willStage: true });
    expect(row.issues[0]).toMatch(/SG Contributions \$500\.00 and Salary sacrifice \$200\.00/);
  });

  it('never takes columns of zeros as the amount, or calls zeros reconciled', async () => {
    // The same file with an amount heading that is not recognised.
    const rows = readDelimited([HEAD.replace('Total Amount', 'Movement'), ...ROWS].join('\n'));
    const d = detectMapping(rows);
    expect(d.headers[d.mapping!.amount!]).not.toMatch(/Employer additional|Salary sacrifice|Member additional/);
    expect(d.questions.length).toBeGreaterThan(0); // asks instead of guessing silently
    const zero = applyMapping(rows, { ...d.mapping!, amount: 6, balance: 7 });
    expect(zero.warnings[0]).toMatch(/Every amount was read as \$0\.00/);
    expect(reconcile({ openingCents: null, closingCents: null, transactions: zero.transactions }).status).toBe('no-balances');
  });

  it('ignores a saved layout that reads every amount as zero, and records no $0.00 balance from it', async () => {
    const { ctx, fund } = await setUp();
    const s = await openImport(ctx, 'super.csv', csv(ROWS));
    const kinds = HEAD.split(',').map((h) => (({ Date: 'date', Description: 'description', 'Employer additional': 'amount', 'Salary sacrifice': 'balance' }) as Record<string, 'date' | 'description' | 'amount' | 'balance'>)[h] ?? 'ignore');
    applyImportMapping(ctx, s.sessionId, { kinds, headerRow: 0, firstDataRow: 1, dateFormat: 'YMD', positiveIsCredit: true });
    commitImport(ctx, { sessionId: s.sessionId, statementIndex: 0, accountId: fund, rows: [], saveProfileName: 'Wrong columns' });
    expect(listAccounts(ctx).find((a) => a.id === fund)!.balance).toBeNull();
    const again = await openImport(ctx, 'super.csv', csv(ROWS));
    expect(again.profileMatch).toBeNull();
    expect(previewImport(ctx, again.sessionId, 0, fund).rows[0].amountCents).toBe(50000);
  });

  it('knows contribution-type headings and titles', () => {
    for (const h of ['SG Contributions', 'Employer additional', 'Salary sacrifice', 'Member additional']) expect(isContributionTypeColumn(h)).toBe(true);
    for (const h of ['Cash', 'Government taxes', 'Employer fees', 'Total Amount']) expect(isContributionTypeColumn(h)).toBe(false);
    expect(superCategoryFor('Contribution - Employer – EXAMPLE INSURANCE PTY LTD', 100)?.categoryId).toBe('super.employer-sg');
    expect(superCategoryFor('Contribution - Salary sacrifice – EXAMPLE PTY LTD', 100)?.categoryId).toBe('super.employer-additional');
    expect(superCategoryFor('Tax - Contributions', -100)?.categoryId).toBe('super.tax');
  });
});

describe('amount and balance columns in ordinary files', () => {
  it('prefers "Amount" to "Total amount", and debit/credit columns to both', () => {
    const a = detectMapping(readDelimited('Date,Description,Total amount,Amount\n01/07/2026,SHOP,-11.00,-10.00\n02/07/2026,PAY,22.00,20.00'));
    expect(a.headers[a.mapping!.amount!]).toBe('Amount');
    const b = detectMapping(readDelimited('Date,Description,Debit,Credit,Total\n01/07/2026,SHOP,10.00,,90.00\n02/07/2026,PAY,,20.00,110.00'));
    expect(b.mapping!.amountMode).toBe('debit-credit');
  });
  it('only takes an unlabelled number column as the balance when it moves like one', () => {
    const head = 'Date,Description,Amount,Funds';
    const yes = detectMapping(readDelimited(`${head}\n01/07/2026,A,-10.00,90.00\n02/07/2026,B,20.00,110.00\n03/07/2026,C,-5.00,105.00`));
    expect(yes.mapping!.balance).toBe(3);
    const no = detectMapping(readDelimited(`${head}\n01/07/2026,A,-10.00,1.00\n02/07/2026,B,20.00,7.00\n03/07/2026,C,-5.00,3.00`));
    expect(no.mapping!.balance).toBeNull();
  });
});
