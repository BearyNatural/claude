import { describe, expect, it } from 'vitest';
import { testCtx } from '../helpers/ctx';
import { makePdf, essStatement, payslipWithYtd, payslipColumns, payslipSideBySideYtd, payslipColumnSummary, payslipTotalsColumn } from '../helpers/pdf';
import { extractPdfText } from '@main/import/pdfExtract';
import { parseEssStatement, isEssStatement } from '@domain/import/essStatement';
import { parsePayslip } from '@domain/import/payslip';
import { emptyTaxInput, estimateTax } from '@domain/tax/australia/estimator';
import { readEssStatement, saveEssStatement, readPayslip, payslipAbn, payslipSaved } from '@main/services/taxDocuments';
import { employerFromDeposit, unnamedEmployer } from '@domain/tax/payslips';
import { guessPayee } from '@domain/categorise/clean';
import { AppDatabase } from '@main/db/database';
import { MIGRATIONS, migrate } from '@main/db/schema';
import { listPayslips, listTaxEntries, savePayslip, taxEstimate } from '@main/services/taxes';
import { saveAccount, updateSettings } from '@main/services/core';

describe('employee share scheme statements', () => {
  it('reads labels D, E, F and C, the year and the employer — not the TFN', async () => {
    const { pages } = await extractPdfText(await makePdf([essStatement({ d: '0', e: '0', f: '1500', c: '0' })]));
    expect(isEssStatement(pages)).toBe(true);
    const r = parseEssStatement(pages);
    expect(r).toMatchObject({ fy: '2025-26', employerName: 'Example Software Pty Ltd', employerAbn: '12345678901', taxedUpfrontReductionCents: 0, taxedUpfrontCents: 0, deferralCents: 150000, tfnWithheldCents: 0 });
    expect(r.found).toEqual(['D', 'E', 'F', 'C']);
    expect(JSON.stringify(r)).not.toContain('000000000');
  });

  it('adds the discounts to the tax estimate, with the reduction and the TFN credit', async () => {
    const ctx = await testCtx('2026-08-01');
    const before = taxEstimate(ctx, '2025-26');
    const read = await readEssStatement(ctx, 'ess.pdf', await makePdf([essStatement({ d: '800', e: '0', f: '1500', c: '100.50' })]));
    expect(saveEssStatement(ctx, null, { fy: read.fy!, employer: read.employerName!, taxedUpfrontReductionCents: read.taxedUpfrontReductionCents, taxedUpfrontCents: read.taxedUpfrontCents, deferralCents: read.deferralCents, tfnWithheldCents: read.tfnWithheldCents }).saved).toBe(3);
    // Saving the same statement again replaces it rather than doubling it.
    saveEssStatement(ctx, null, { fy: '2025-26', employer: 'Example Software Pty Ltd', taxedUpfrontReductionCents: 80000, taxedUpfrontCents: 0, deferralCents: 150000, tfnWithheldCents: 10050 });
    expect(listTaxEntries(ctx, '2025-26').map((e) => e.kind).sort()).toEqual(['ess-deferral', 'ess-taxed-upfront-reduction', 'ess-tfn-withheld']);
    const after = taxEstimate(ctx, '2025-26');
    const line = after.income.find((l) => l.key === 'ess');
    expect(line?.amountCents).toBe(150000); // $800 (D) is fully reduced; $1,500 (F) is taxed
    expect(after.taxableIncomeCents - before.taxableIncomeCents).toBe(150000);
    expect(after.essTfnWithheldCents).toBe(10050);
    expect(after.steps.find((s) => s.key === 'ess-tfn')?.amountCents).toBe(-10050);
    expect(after.balanceCents).toBe(after.totalLiabilityCents - after.paygWithheldCents - after.paygInstalmentsCents - 10050);
  });

  it('does not give the reduction above $180,000', () => {
    const input = { ...emptyTaxInput('2025-26'), employmentGrossCents: 20000000, essTaxedUpfrontReductionCents: 80000 };
    expect(estimateTax(input).income.find((l) => l.key === 'ess')?.amountCents).toBe(80000);
    const low = { ...emptyTaxInput('2025-26'), employmentGrossCents: 6000000, essTaxedUpfrontReductionCents: 150000 };
    expect(estimateTax(low).income.find((l) => l.key === 'ess')?.amountCents).toBe(50000); // only $1,000 comes off
  });

  it('refuses a PDF that is not a share scheme statement', async () => {
    const ctx = await testCtx();
    await expect(readEssStatement(ctx, 'payslip.pdf', await makePdf([payslipWithYtd()]))).rejects.toThrow(/does not look like/);
  });
});

describe('payslip PDFs', () => {
  it('reads this pay, not the year-to-date column', async () => {
    const { pages } = await extractPdfText(await makePdf([payslipWithYtd()]));
    const r = parsePayslip(pages);
    expect(r).toMatchObject({
      employer: 'Example Health Pty Ltd', payDate: '2026-09-17', periodStart: '2026-09-01', periodEnd: '2026-09-14',
      grossCents: 322000, allowancesCents: 2000, salarySacrificeCents: 10000, paygCents: 61200, employerSuperCents: 38400, netCents: 248300,
      deductionsCents: 2500, // gross − salary sacrifice − tax − net
    });
    expect(r.warnings.some((w) => /year-to-date/i.test(w))).toBe(true);
  });

  it('reads totals laid out as columns', async () => {
    const ctx = await testCtx();
    const r = await readPayslip(ctx, 'slip.pdf', await makePdf([payslipColumns()]));
    expect(r).toMatchObject({ employer: 'Example Cafe Pty Ltd', payDate: '2026-10-02', periodEnd: '2026-09-30', grossCents: 100000, paygCents: 12000, employerSuperCents: 12000, netCents: 88000, deductionsCents: 0 });
    expect(r.token).toBeTruthy();
    expect(r.warnings).toEqual([]);
  });

  it('says what it could not find', async () => {
    const { pages } = await extractPdfText(await makePdf([[{ text: 'Example Pty Ltd', x: 50, y: 800 }, { text: 'Hours worked', x: 50, y: 780 }, { text: '38', x: 300, y: 780 }, { text: 'Some other text here', x: 50, y: 760 }, { text: 'More text', x: 50, y: 740 }]]));
    const r = parsePayslip(pages);
    expect(r.grossCents).toBeNull();
    expect(r.warnings[0]).toMatch(/gross pay, tax withheld, net pay/);
  });

  it('reads a "Year To Date | This Period" summary and a separate super contributions table', async () => {
    const { pages } = await extractPdfText(await makePdf([payslipSideBySideYtd()]));
    const r = parsePayslip(pages);
    expect(r).toMatchObject({
      employer: null, employerAbn: '12345678901', payDate: '2026-07-30', periodStart: '2026-07-01', periodEnd: '2026-07-31',
      grossCents: 250000, paygCents: 45000, employerSuperCents: 28750, netCents: 205000, deductionsCents: 0,
    });
    expect(r.warnings[0]).toMatch(/isn't in this payslip's text \(it may be part of a logo\) \(ABN 12 345 678 901\)/);
  });

  it('reads dates under column headings, allowances beside the earnings and a summary row above a YTD table', async () => {
    const { pages } = await extractPdfText(await makePdf([payslipColumnSummary()]));
    expect(parsePayslip(pages)).toMatchObject({
      employer: 'Example Consulting Pty Ltd', payDate: '2026-10-28', periodStart: '2026-10-01', periodEnd: '2026-10-31',
      grossCents: 202500, allowancesCents: 2500, paygCents: 30000, employerSuperCents: 24000, netCents: 172500, deductionsCents: 0,
    });
  });

  it('reads a Totals column, "EmpER SGC" and dates like 08-JUN-2026', async () => {
    const { pages } = await extractPdfText(await makePdf([payslipTotalsColumn()]));
    expect(parsePayslip(pages)).toMatchObject({
      employer: 'Example Insurance Holdings Pty Ltd', payDate: '2026-06-25', periodStart: '2026-06-08', periodEnd: '2026-06-21',
      grossCents: 300000, allowancesCents: 0, paygCents: 60000, employerSuperCents: 36000, netCents: 240000, deductionsCents: 0,
    });
  });

  it('remembers an employer name for payslips that only print the ABN', async () => {
    const ctx = await testCtx();
    const bytes = await makePdf([payslipSideBySideYtd()]);
    const first = await readPayslip(ctx, 'july.pdf', bytes);
    expect(first.employer).toBeNull();
    const slip = { id: '', employer: 'Example Web Company Pty Ltd', payDate: '2026-07-30', grossCents: 250000, allowancesCents: 0, salarySacrificeCents: 0, paygCents: 45000, employerSuperCents: 28750, deductionsCents: 0, netCents: 205000 };
    expect(savePayslip(ctx, slip, payslipAbn(first.token))).toMatchObject({ named: true, alsoNamed: 0 });
    payslipSaved(ctx, null, first.token, 'slip-1', slip, false);
    const next = await readPayslip(ctx, 'august.pdf', bytes);
    expect(next.employer).toBe('Example Web Company Pty Ltd');
    expect(next.warnings.some((w) => /part of a logo/.test(w))).toBe(false);
    // With layout learning switched off, the name still comes back from the ABN.
    updateSettings(ctx, { documentLearning: { layouts: false, model: false } });
    const plain = await readPayslip(ctx, 'august.pdf', bytes);
    expect(plain.employer).toBe('Example Web Company Pty Ltd');
    expect(plain.warnings[0]).toMatch(/filled in from an earlier payslip/);
  });

  it('saves a payslip without its employer’s name, and names them all once one is named', async () => {
    const ctx = await testCtx();
    const bytes = await makePdf([payslipSideBySideYtd()]);
    const abn = (await readPayslip(ctx, 'july.pdf', bytes)).employerAbn!;
    const slip = { id: '', employer: '  ', payDate: '2026-07-30', grossCents: 250000, allowancesCents: 0, salarySacrificeCents: 0, paygCents: 45000, employerSuperCents: 28750, deductionsCents: 0, netCents: 205000 };
    const import1 = async (payDate: string) => {
      const read = await readPayslip(ctx, 'slip.pdf', bytes);
      const r = savePayslip(ctx, { ...slip, payDate }, payslipAbn(read.token));
      payslipSaved(ctx, null, read.token, r.id, { ...slip, employer: '', payDate }, false);
      return r;
    };
    const july = await import1('2026-07-30');
    await import1('2026-08-30');
    expect(july.named).toBe(false);
    const names = () => listPayslips(ctx).map((p) => p.employer);
    const standIn = unnamedEmployer(abn);
    expect(standIn).toMatch(/^Employer not named \(ABN \d\d \d{3} \d{3} \d{3}\)$/);
    expect(names()).toEqual([standIn, standIn]);
    // The stand-in is never taken for the employer's name on the next payslip.
    expect((await readPayslip(ctx, 'next.pdf', bytes)).employer).toBeNull();
    // One with no ABN, and one from another employer, are left alone below.
    savePayslip(ctx, { ...slip, payDate: '2026-06-01' });
    savePayslip(ctx, { ...slip, employer: 'Sample Bakery', payDate: '2026-05-01' });
    // Saving it again still blank keeps the ABN.
    savePayslip(ctx, { ...slip, id: july.id, grossCents: 250001 });
    expect(names()).toEqual([standIn, standIn, 'Employer not named', 'Sample Bakery']);
    expect(savePayslip(ctx, { ...slip, id: july.id, employer: 'Example Web Company' })).toMatchObject({ named: true, alsoNamed: 1 });
    expect(names()).toEqual(['Example Web Company', 'Example Web Company', 'Employer not named', 'Sample Bakery']);
    expect((await readPayslip(ctx, 'next.pdf', bytes)).employer).toBe('Example Web Company');
  });

  it('remembers a name corrected on a saved payslip, for that employer only', async () => {
    const ctx = await testCtx();
    const bytes = await makePdf([payslipSideBySideYtd()]);
    const slip = { id: '', employer: 'Example Web Comp', payDate: '2026-07-30', grossCents: 250000, allowancesCents: 0, salarySacrificeCents: 0, paygCents: 45000, employerSuperCents: 28750, deductionsCents: 0, netCents: 205000 };
    const import1 = async (payDate: string) => {
      const read = await readPayslip(ctx, 'slip.pdf', bytes);
      const r = savePayslip(ctx, { ...slip, payDate }, payslipAbn(read.token));
      payslipSaved(ctx, null, read.token, r.id, { ...slip, payDate }, false);
      return r.id;
    };
    const next = async () => (await readPayslip(ctx, 'next.pdf', bytes)).employer;
    const july = await import1('2026-07-30');
    const august = await import1('2026-08-30');
    expect(await next()).toBe('Example Web Comp');
    // A payslip typed in by hand has no ABN, so correcting it says nothing about this employer.
    const typed = savePayslip(ctx, { ...slip, payDate: '2026-06-30' });
    expect(savePayslip(ctx, { ...slip, id: typed.id, payDate: '2026-06-30', employer: 'Sample Bakery' }).renamed).toBe(false);
    expect(await next()).toBe('Example Web Comp');

    expect(savePayslip(ctx, { ...slip, id: july, employer: 'Example Web Company Pty Ltd' })).toMatchObject({ renamed: true, alsoNamed: 0 });
    expect(await next()).toBe('Example Web Company Pty Ltd');
    // Another change to a payslip that still has the old name doesn't bring it back.
    expect(savePayslip(ctx, { ...slip, id: august, payDate: '2026-08-30', employerSuperCents: 28751 }).renamed).toBe(false);
    expect(await next()).toBe('Example Web Company Pty Ltd');
    updateSettings(ctx, { documentLearning: { layouts: false, model: false } });
    expect(await next()).toBe('Example Web Company Pty Ltd'); // remembered for the ABN as well as in the layout
  });

  it('works out the ABN of payslips saved by an earlier version', async () => {
    const db = await AppDatabase.openMemory();
    for (const m of MIGRATIONS.filter((x) => x.version <= 7)) m.up(db);
    db.run("INSERT INTO meta(key, value) VALUES('schema_version', '7') ON CONFLICT(key) DO UPDATE SET value = '7'");
    db.run("INSERT INTO meta(key, value) VALUES('private.payslipEmployersByAbn', ?)", [JSON.stringify({ '51824753556': 'Example Web Comp' })]);
    for (const [id, name] of [['a', 'Example Web Comp'], ['b', 'Sample Bakery']]) db.run("INSERT INTO payslips(id, employer, pay_date, gross_cents, net_cents, created_at) VALUES(?, ?, '2026-07-30', 1, 1, 'x')", [id, name]);
    migrate(db);
    expect(db.all('SELECT id, employer_abn FROM payslips ORDER BY id')).toEqual([{ id: 'a', employer_abn: '51824753556' }, { id: 'b', employer_abn: null }]);
  });

  it('fills in the employer from the matching pay deposit when the payslip does not name it', async () => {
    const ctx = await testCtx();
    const bytes = await makePdf([payslipSideBySideYtd()]); // net $2,050.00 paid 30 July 2026
    expect((await readPayslip(ctx, 'july.pdf', bytes)).depositEmployer).toBeNull();
    const add = (accountType: string, date: string, description: string, status = 'posted') => {
      const account = saveAccount(ctx, { name: `${accountType} ${description}`, type: accountType as never });
      const id = ctx.id();
      ctx.db.run(`INSERT INTO transactions(id, account_id, date, amount_cents, original_description, clean_description, status, created_at, updated_at) VALUES(?,?,?,205000,?,?,?,'x','x')`, [id, account, date, description, description, status]);
      return id;
    };
    add('superannuation', '2026-07-30', 'SAMPLE SUPER FUND');
    add('transaction', '2026-07-30', 'REJECTED COPY PTY LTD', 'rejected');
    add('transaction', '2026-08-09', 'TOO LATE PTY LTD');
    expect((await readPayslip(ctx, 'july.pdf', bytes)).depositEmployer).toBeNull();
    const pay = add('transaction', '2026-07-31', 'Direct Credit 004512 EXAMPLE WEB COMP SALARY JUL26');
    const read = await readPayslip(ctx, 'july.pdf', bytes);
    expect(read.employer).toBeNull(); // still says the payslip itself didn't name the employer
    expect(read.depositEmployer).toEqual({ name: 'Example Web Comp', date: '2026-07-31' });
    // The payee guessed on import still has the pay words in it, so the description is used.
    ctx.db.run('UPDATE transactions SET payee = ? WHERE id = ?', [guessPayee('Direct Credit 004512 EXAMPLE WEB COMP SALARY JUL26'), pay]);
    expect((await readPayslip(ctx, 'july.pdf', bytes)).depositEmployer?.name).toBe('Example Web Comp');
    // Moving the whole pay to savings is the same amount, but isn't the pay.
    const moved = add('savings', '2026-07-30', 'TRANSFER FROM MY EVERYDAY');
    ctx.db.run('UPDATE transactions SET is_transfer = 1 WHERE id = ?', [moved]);
    expect((await readPayslip(ctx, 'july.pdf', bytes)).depositEmployer?.name).toBe('Example Web Comp');
    // Nor is one that hasn't been marked as a transfer yet, once the pay is known to be salary.
    ctx.db.run('UPDATE transactions SET is_transfer = 0 WHERE id = ?', [moved]);
    ctx.db.run("UPDATE transactions SET income_type = 'salary' WHERE id = ?", [pay]);
    expect((await readPayslip(ctx, 'july.pdf', bytes)).depositEmployer?.name).toBe('Example Web Comp');
    // A payee the person has set is used as it is.
    ctx.db.run('UPDATE transactions SET payee = ? WHERE id = ?', ['Example Web Company', pay]);
    expect((await readPayslip(ctx, 'july.pdf', bytes)).depositEmployer?.name).toBe('Example Web Company');
  });

  it('finds the name in a pay deposit’s description', () => {
    expect(employerFromDeposit('PAYROLL SAMPLE HEALTH PTY LTD 12345')).toBe('Sample Health Pty Ltd');
    expect(employerFromDeposit('Sample Bakery Wages 30/07/2026')).toBe('Sample Bakery');
    expect(employerFromDeposit('Pay/Salary: SAMPLE-JONES GROUP REF 88X1')).toBe('Sample-Jones Group');
    expect(employerFromDeposit('DIRECT CREDIT SALARY 004512')).toBeNull();
    expect(employerFromDeposit('Deposit')).toBeNull();
  });
});
