import { SUPER_CATEGORY_ENTRY_KIND } from '../../domain/categorise/superannuation';
import { DEDUCTION_LABELS } from '../../domain/categorise/categories';
import { guessPayee } from '../../domain/categorise/clean';
import { Ctx, NOT_IN_SUPER, UserError, bool, getSecretValue, getSettings, num, setSecretValue, str, listAccounts, recordChange } from './core';
import { ISODate, financialYearOf, fyRange, fyDisplay, formatDate, addDays, diffDays, isValidDate } from '../../domain/dates';
import { Cents, formatMoney, parseMoney, roundCents } from '../../domain/money';
import { Payslip, employerFromDeposit, matchPayslipDeposit, payslipIssues, payslipTotals, readUnnamedEmployer, unnamedEmployer } from '../../domain/tax/payslips';
import { TaxInput, emptyTaxInput, estimateTax } from '../../domain/tax/australia/estimator';
import { rulesFor, SUPPORTED_YEARS } from '../../domain/tax/australia/rules';
import { basQuarters, basSummary, gstIncluded, gstTurnoverNote, GstTx } from '../../domain/tax/gst';
import { capitalGains } from '../../domain/tax/cgt';
import { Dividend, Security, Trade, Valuation, dividendTotals, holdings, parcelsAndDisposals, SecurityKind } from '../../domain/investments';
import { renameLearnedEmployer } from './learning';
import { tradePayments } from './tradeLinks';
import { SuperEntry, SuperEntryKind, projectSuper, superBalanceHistory, superYearSummary, SuperProjectionInput } from '../../domain/superannuation';
import { readDelimited } from '../../domain/import/csv';
import { detectDateFormat, parseDateAs } from '../../domain/import/dateFormats';

/* ------------------------------ payslips ------------------------------ */

function payslipFromRow(r: Record<string, unknown>): Payslip {
  return {
    id: String(r.id), employer: String(r.employer), payDate: String(r.pay_date), periodStart: str(r.period_start), periodEnd: str(r.period_end),
    grossCents: Number(r.gross_cents), allowancesCents: Number(r.allowances_cents), salarySacrificeCents: Number(r.salary_sacrifice_cents),
    taxableCents: num(r.taxable_cents), paygCents: Number(r.payg_cents), employerSuperCents: Number(r.employer_super_cents),
    deductionsCents: Number(r.deductions_cents), netCents: Number(r.net_cents), linkedTransactionId: str(r.transaction_id),
  };
}

export function listPayslips(ctx: Ctx, fy?: string) {
  const range = fy ? fyRange(fy) : null;
  const rows = range ? ctx.db.all('SELECT * FROM payslips WHERE pay_date BETWEEN ? AND ? ORDER BY pay_date DESC', [range.start, range.end]) : ctx.db.all('SELECT * FROM payslips ORDER BY pay_date DESC');
  return rows.map(payslipFromRow).map((p) => ({ ...p, issues: payslipIssues(p) }));
}

/**
 * The bank deposit of a payslip's net pay: the same amount within four days of the pay date, not
 * already linked, and not a transfer between the person's own accounts. Salary deposits come first.
 */
function payDeposit(ctx: Ctx, p: Pick<Payslip, 'netCents' | 'payDate'>) {
  const deposits = ctx.db.all(`SELECT id, date, amount_cents, original_description, payee, (income_type IN ('salary', 'wages') OR category_id = 'income.salary') AS is_pay FROM transactions WHERE amount_cents = ? AND date BETWEEN ? AND ? AND payslip_id IS NULL AND is_transfer = 0 AND status <> 'rejected' AND ${NOT_IN_SUPER}`, [p.netCents, addDays(p.payDate, -4), addDays(p.payDate, 4)])
    .map((t) => ({ id: String(t.id), date: String(t.date), amountCents: Number(t.amount_cents), description: String(t.original_description), payee: str(t.payee), isPay: bool(t.is_pay) }));
  const pay = deposits.filter((d) => d.isPay);
  const match = matchPayslipDeposit(p as Payslip, pay.length ? pay : deposits);
  return match ? deposits.find((d) => d.id === match.id)! : null;
}

/** Who paid a payslip whose employer couldn't be read, going by its deposit in the bank transactions. */
export function employerFromPayDeposit(ctx: Ctx, netCents: number, payDate: ISODate): { name: string; date: ISODate } | null {
  const d = netCents > 0 ? payDeposit(ctx, { netCents, payDate }) : null;
  // Transactions get a guessed payee on import ("Example Co Salary"); only one set by a person or a rule beats the description.
  const chosen = d?.payee && d.payee !== guessPayee(d.description) ? employerFromDeposit(d.payee) : null;
  const name = d ? chosen ?? employerFromDeposit(d.description) : null;
  return d && name ? { name, date: d.date } : null;
}

/** Employers' names by ABN, for payslips that print only the ABN. */
const EMPLOYERS_KEY = 'payslipEmployersByAbn';

export const rememberedEmployer = (ctx: Ctx, abn: string): string | undefined => getSecretValue<Record<string, string>>(ctx, EMPLOYERS_KEY)?.[abn];

/**
 * Save a payslip. The employer's name can be left blank and added later: until then the payslip is
 * listed by its ABN (when the file it was read from had one). Naming it also names any others saved
 * without a name for that ABN, and the name is remembered for the next one. So is a name corrected later.
 */
export function savePayslip(ctx: Ctx, p: Payslip, fileAbn?: string | null): { id: string; issues: string[]; linkedTransactionId: string | null; named: boolean; alsoNamed: number; renamed: boolean } {
  if (!isValidDate(p.payDate)) throw new UserError('Enter the pay date.');
  if (p.grossCents <= 0) throw new UserError('Enter gross pay.');
  const id = p.id || ctx.id();
  const linked = p.linkedTransactionId ?? payDeposit(ctx, p)?.id ?? null;
  const before = ctx.db.get('SELECT employer, employer_abn FROM payslips WHERE id = ?', [id]);
  const abn = fileAbn ?? str(before?.employer_abn) ?? readUnnamedEmployer(p.employer)?.abn ?? null;
  const named = !!p.employer.trim() && !readUnnamedEmployer(p.employer);
  const employer = named ? p.employer.trim() : unnamedEmployer(abn);
  // Saving other changes to an older payslip must not bring back a name that has been corrected since.
  const oldName = before && !readUnnamedEmployer(String(before.employer)) ? String(before.employer) : null;
  const renamed = named && !!abn && !!oldName && oldName !== employer;
  let alsoNamed = 0;
  ctx.db.tx(() => {
    ctx.db.run(`INSERT INTO payslips(id, employer, pay_date, period_start, period_end, gross_cents, allowances_cents, salary_sacrifice_cents, taxable_cents, payg_cents,
        employer_super_cents, deductions_cents, net_cents, transaction_id, created_at, employer_abn) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET employer=excluded.employer, employer_abn=excluded.employer_abn, pay_date=excluded.pay_date, period_start=excluded.period_start, period_end=excluded.period_end,
        gross_cents=excluded.gross_cents, allowances_cents=excluded.allowances_cents, salary_sacrifice_cents=excluded.salary_sacrifice_cents, taxable_cents=excluded.taxable_cents,
        payg_cents=excluded.payg_cents, employer_super_cents=excluded.employer_super_cents, deductions_cents=excluded.deductions_cents, net_cents=excluded.net_cents, transaction_id=excluded.transaction_id`,
      [id, employer, p.payDate, p.periodStart ?? null, p.periodEnd ?? null, p.grossCents, p.allowancesCents, p.salarySacrificeCents, p.taxableCents ?? null, p.paygCents,
        p.employerSuperCents, p.deductionsCents, p.netCents, linked, ctx.now(), abn]);
    if (linked) {
      ctx.db.run('UPDATE transactions SET payslip_id = ?, income_type = COALESCE(income_type, ?) WHERE id = ?', [id, 'salary', linked]);
      recordChange(ctx, 'transaction', linked, 'payslip', null, `${employer} payslip ${formatDate(p.payDate)}`, 'Linked to payslip (net pay matches)');
    }
    if (named && abn && employer !== oldName) {
      setSecretValue(ctx, EMPLOYERS_KEY, { ...(getSecretValue<Record<string, string>>(ctx, EMPLOYERS_KEY) ?? {}), [abn]: employer });
      alsoNamed = Number(ctx.db.scalar('SELECT COUNT(*) FROM payslips WHERE employer = ?', [unnamedEmployer(abn)]) ?? 0);
      if (alsoNamed) ctx.db.run('UPDATE payslips SET employer = ? WHERE employer = ?', [employer, unnamedEmployer(abn)]);
      if (renamed) renameLearnedEmployer(ctx, oldName!, employer);
    }
  });
  ctx.changed('payslips');
  return { id, issues: payslipIssues({ ...p, id }), linkedTransactionId: linked, named, alsoNamed, renamed };
}

export function deletePayslip(ctx: Ctx, id: string): void {
  ctx.db.tx(() => {
    ctx.db.run('UPDATE transactions SET payslip_id = NULL WHERE payslip_id = ?', [id]);
    ctx.db.run('DELETE FROM payslips WHERE id = ?', [id]);
  });
  ctx.changed('payslips');
}

/* ------------------------------ tax entries ------------------------------ */

export type TaxEntryKind = 'deduction' | 'payg-instalment' | 'other-income' | 'payg-withheld-other' | 'reportable-super'
  | 'ess-taxed-upfront-reduction' | 'ess-taxed-upfront' | 'ess-deferral' | 'ess-tfn-withheld';

export const TAX_ENTRY_KINDS = ['deduction', 'payg-instalment', 'other-income', 'payg-withheld-other', 'reportable-super',
  'ess-taxed-upfront-reduction', 'ess-taxed-upfront', 'ess-deferral', 'ess-tfn-withheld'] as const;

export function listTaxEntries(ctx: Ctx, fy: string) {
  return ctx.db.all('SELECT * FROM tax_entries WHERE fy = ? ORDER BY date, created_at', [fy]).map((r) => ({
    id: String(r.id), fy: String(r.fy), kind: r.kind as TaxEntryKind, description: String(r.description), amountCents: Number(r.amount_cents), date: str(r.date), transactionId: str(r.transaction_id),
  }));
}

export function saveTaxEntry(ctx: Ctx, e: { id?: string; fy: string; kind: TaxEntryKind; description: string; amountCents: number; date?: ISODate | null }): string {
  if (!/^\d{4}-\d{2}$/.test(e.fy)) throw new UserError('Choose a financial year.');
  if (!e.description.trim()) throw new UserError('Describe this entry.');
  if (e.amountCents <= 0) throw new UserError('Enter a positive amount.');
  const id = e.id ?? ctx.id();
  ctx.db.run(`INSERT INTO tax_entries(id, fy, kind, description, amount_cents, date, created_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET fy=excluded.fy, kind=excluded.kind, description=excluded.description, amount_cents=excluded.amount_cents, date=excluded.date`,
    [id, e.fy, e.kind, e.description.trim(), e.amountCents, e.date ?? null, ctx.now()]);
  ctx.changed('tax');
  return id;
}

export function deleteTaxEntry(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM tax_entries WHERE id = ?', [id]);
  ctx.changed('tax');
}

/* ------------------------------ building the estimate ------------------------------ */

export interface TaxSourceLine {
  label: string;
  amountCents: Cents;
  basis: string;
}

function gstPart(r: Record<string, unknown>, registered: boolean): Cents {
  if (!registered || r.gst_class !== 'taxable') return 0;
  return r.gst_cents !== null && r.gst_cents !== undefined ? Math.abs(Number(r.gst_cents)) : gstIncluded(Math.abs(Number(r.amount_cents)));
}

export interface DeductionItem {
  transactionId: string;
  date: ISODate;
  description: string;
  amountCents: number;
  categoryId: string | null;
  /** The tax return label (D1–D10), or "Other" for transactions marked deductible outside these categories. */
  label: string;
  labelName: string;
  /** Why it counts: its category, being marked deductible, or a split part in a deduction category. */
  basis: 'category' | 'marked' | 'split';
  notes: string | null;
}

/**
 * Every personal deduction for a financial year. Spending in a Tax-deductible expense category
 * (including categories you add under it) counts unless the transaction is marked otherwise;
 * a transaction marked "Tax deductible" counts whatever its category; for split transactions,
 * the parts in deduction categories count. Business expenses are left to the business figures.
 */
export function deductionItems(ctx: Ctx, fy: string): DeductionItem[] {
  const { start, end } = fyRange(fy);
  const cats = ctx.db.all('SELECT id, parent_id FROM categories').map((r) => ({ id: String(r.id), parent: str(r.parent_id) }));
  const parentOf = new Map(cats.map((c) => [c.id, c.parent]));
  const labelFor = (id: string | null): { label: string; name: string } | null => {
    // A category added under "Tax-deductible expenses" (or under one of its categories) counts too.
    for (let cur = id, i = 0; cur && i < 10; cur = parentOf.get(cur) ?? null, i++) {
      if (DEDUCTION_LABELS[cur]) return DEDUCTION_LABELS[cur];
      if (cur === 'deductions') return { label: 'D5', name: 'Other work-related expenses' };
    }
    return null;
  };
  const splits = new Map<string, { categoryId: string | null; amountCents: number }[]>();
  for (const r of ctx.db.all('SELECT transaction_id, category_id, amount_cents FROM transaction_splits')) {
    const k = String(r.transaction_id);
    splits.set(k, [...(splits.get(k) ?? []), { categoryId: str(r.category_id), amountCents: Number(r.amount_cents) }]);
  }
  const out: DeductionItem[] = [];
  const rows = ctx.db.all(`SELECT id, date, amount_cents, clean_description, category_id, tax_class, business_use, notes FROM transactions
    WHERE status = 'posted' AND is_transfer = 0 AND amount_cents < 0 AND date BETWEEN ? AND ? AND ${NOT_IN_SUPER} ORDER BY date`, [start, end]);
  for (const r of rows) {
    if (r.business_use === 'business' || r.business_use === 'mixed') continue;
    const taxClass = str(r.tax_class);
    if (taxClass === 'none' || taxClass === 'private' || taxClass === 'business-income') continue;
    const base = { transactionId: String(r.id), date: String(r.date), description: String(r.clean_description), notes: str(r.notes) };
    const parts = splits.get(String(r.id));
    if (parts?.length) {
      for (const sp of parts) {
        const l = labelFor(sp.categoryId);
        if (l && sp.amountCents < 0) out.push({ ...base, amountCents: Math.abs(sp.amountCents), categoryId: sp.categoryId, label: l.label, labelName: l.name, basis: 'split' });
      }
      continue;
    }
    const l = labelFor(str(r.category_id));
    if (l) out.push({ ...base, amountCents: Math.abs(Number(r.amount_cents)), categoryId: str(r.category_id), label: l.label, labelName: l.name, basis: 'category' });
    else if (taxClass === 'deductible') out.push({ ...base, amountCents: Math.abs(Number(r.amount_cents)), categoryId: str(r.category_id), label: 'Other', labelName: 'Marked tax deductible (choose the right label)', basis: 'marked' });
  }
  return out;
}

export function buildTaxInput(ctx: Ctx, fy: string): { input: TaxInput; lines: TaxSourceLine[]; warnings: string[] } {
  const s = getSettings(ctx);
  const { start, end } = fyRange(fy);
  const input = emptyTaxInput(fy);
  input.hasStudyLoan = s.hasStudyLoan;
  input.medicareExempt = s.medicareExempt;
  const lines: TaxSourceLine[] = [];
  const warnings: string[] = [];

  const slips = payslipTotals(listPayslips(ctx), fy);
  input.employmentGrossCents = slips.taxableCents - slips.allowancesCents;
  input.allowancesCents = slips.allowancesCents;
  input.paygWithheldCents = slips.paygCents;
  input.reportableSuperCents = slips.salarySacrificeCents;
  lines.push({ label: 'Payslips', amountCents: slips.taxableCents, basis: slips.explanation });
  const salaryDeposits = ctx.db.scalar<number>(`SELECT COALESCE(SUM(amount_cents),0) FROM transactions WHERE status='posted' AND income_type IN ('salary','wages') AND date BETWEEN ? AND ? AND ${NOT_IN_SUPER}`, [start, end]) ?? 0;
  const unlinked = ctx.db.scalar<number>(`SELECT COUNT(*) FROM transactions WHERE status='posted' AND income_type IN ('salary','wages') AND payslip_id IS NULL AND date BETWEEN ? AND ? AND ${NOT_IN_SUPER}`, [start, end]) ?? 0;
  if (salaryDeposits > 0 && slips.count === 0) warnings.push(`Salary deposits of ${formatMoney(salaryDeposits)} were found, but no payslips are entered for ${fyDisplay(fy)}. Deposits are net pay, so employment income and tax withheld are not included until payslips (or an income statement summary) are entered.`);
  else if (unlinked > 0) warnings.push(`${unlinked} salary deposit(s) in ${fyDisplay(fy)} are not linked to a payslip. Check that every pay is entered.`);

  const txRows = ctx.db.all(`SELECT * FROM transactions WHERE status = 'posted' AND is_transfer = 0 AND date BETWEEN ? AND ? AND ${NOT_IN_SUPER}`, [start, end]);
  // Business / contractor income: GST-exclusive when registered; never assumed to be profit.
  let bizIncome = 0, bizCount = 0, bizExp = 0, bizExpCount = 0, interest = 0, interestCount = 0, other = 0, deductions = 0, deductionCount = 0, instal = 0, gov = 0;
  for (const r of txRows) {
    const amt = Number(r.amount_cents);
    const type = str(r.income_type);
    if (amt > 0 && (type === 'contractor' || type === 'sole-trader' || type === 'business')) {
      bizIncome += amt - gstPart(r, s.gstRegistered);
      bizCount++;
    } else if (amt > 0 && (type === 'interest' || type === 'term-deposit-interest')) {
      interest += amt;
      interestCount++;
    } else if (amt > 0 && (type === 'rental' || type === 'trust-distribution' || type === 'managed-fund-distribution' || type === 'other')) {
      other += amt;
    } else if (amt > 0 && type === 'government') {
      gov += amt;
    }
    if (amt < 0 && (r.business_use === 'business' || r.business_use === 'mixed')) {
      const pct = r.business_use === 'business' ? 100 : Number(r.business_percent ?? 0);
      const exGst = Math.abs(amt) - gstPart(r, s.gstRegistered);
      bizExp += roundCents((exGst * pct) / 100);
      bizExpCount++;
    }
    if (amt < 0 && r.category_id === 'taxes.payg-instalments') instal += Math.abs(amt);
  }
  input.businessIncomeCents = bizIncome;
  input.businessExpensesCents = bizExp;
  input.interestCents = interest;
  if (bizCount || bizExpCount) lines.push({ label: 'Business / contractor', amountCents: bizIncome - bizExp, basis: `${bizCount} payment(s) received classified as contractor, sole-trader or business income${s.gstRegistered ? ' (GST removed)' : ''}, less the business share of ${bizExpCount} expense(s).` });
  if (interestCount) lines.push({ label: 'Interest', amountCents: interest, basis: `${interestCount} interest credit(s) classified as interest income.` });
  if (gov) warnings.push(`Government payments of ${formatMoney(gov)} are not included automatically — some are taxable and some are not. Add taxable amounts as "Other income" entries.`);

  // Deductions: spending in Tax-deductible expense categories, transactions marked deductible, and split parts.
  const items = deductionItems(ctx, fy);
  deductions = items.reduce((a, i) => a + i.amountCents, 0);
  deductionCount = items.length;
  const byLabel = new Map<string, number>();
  for (const i of items) byLabel.set(i.label, (byLabel.get(i.label) ?? 0) + i.amountCents);

  const entries = listTaxEntries(ctx, fy);
  const sum = (k: TaxEntryKind) => entries.filter((e) => e.kind === k).reduce((a, e) => a + e.amountCents, 0);
  input.otherIncomeCents = other + sum('other-income');
  input.deductionsCents = deductions + sum('deduction');
  input.paygInstalmentsCents = instal + sum('payg-instalment');
  input.paygWithheldCents += sum('payg-withheld-other');
  input.reportableSuperCents += sum('reportable-super');
  input.essTaxedUpfrontReductionCents = sum('ess-taxed-upfront-reduction');
  input.essTaxedUpfrontCents = sum('ess-taxed-upfront');
  input.essDeferralCents = sum('ess-deferral');
  input.essTfnWithheldCents = sum('ess-tfn-withheld');
  const essCount = entries.filter((e) => e.kind.startsWith('ess-')).length;
  if (essCount) lines.push({ label: 'Employee share schemes', amountCents: input.essTaxedUpfrontReductionCents + input.essTaxedUpfrontCents + input.essDeferralCents, basis: `${essCount} amount(s) from employee share scheme statements (labels D, E, F and C).` });
  if (deductionCount || sum('deduction')) {
    const parts = [...byLabel.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })).map(([l, c]) => `${l === 'Other' ? 'other' : l} ${formatMoney(c)}`);
    lines.push({ label: 'Deductions', amountCents: input.deductionsCents, basis: `${deductionCount} transaction(s) in Tax-deductible expense categories or marked tax deductible${parts.length ? ` (${parts.join(', ')})` : ''}, plus ${entries.filter((e) => e.kind === 'deduction').length} deduction(s) you entered. Personal deductions only; the business share of expenses is counted under business income.` });
  }
  if (input.paygInstalmentsCents) lines.push({ label: 'PAYG instalments', amountCents: input.paygInstalmentsCents, basis: 'Payments categorised as PAYG instalments plus instalments you entered.' });

  const divs = dividendTotals(listDividends(ctx), fy);
  input.dividendsFrankedCents = divs.frankedCents;
  input.dividendsUnfrankedCents = divs.unfrankedCents;
  input.frankingCreditsCents = divs.frankingCreditsCents;
  const unmatchedDivTx = txRows.filter((r) => Number(r.amount_cents) > 0 && ['dividends'].includes(String(r.income_type)) && !ctx.db.get('SELECT id FROM dividends WHERE transaction_id = ?', [String(r.id)]));
  if (unmatchedDivTx.length && divs.count === 0) {
    const cash = unmatchedDivTx.reduce((a, r) => a + Number(r.amount_cents), 0);
    input.dividendsUnfrankedCents += cash;
    warnings.push(`${unmatchedDivTx.length} dividend deposit(s) (${formatMoney(cash)}) have no dividend statement entered. The cash is included, but franking credits are not — enter the statements on the Investments screen.`);
  }
  if (divs.count) lines.push({ label: 'Dividends', amountCents: divs.cashCents, basis: divs.explanation });

  const { parcels, disposals } = parcelsAndDisposals(listTrades(ctx));
  const cgt = capitalGains(parcels, disposals, fy);
  input.netCapitalGainCents = cgt.events.length ? cgt.netCapitalGainCents : 0;
  if (cgt.events.length) lines.push({ label: 'Capital gains', amountCents: cgt.netCapitalGainCents ?? 0, basis: cgt.explanation });
  return { input, lines, warnings };
}

export function taxEstimate(ctx: Ctx, fy: string) {
  const built = buildTaxInput(ctx, fy);
  const e = estimateTax(built.input);
  const { start, end } = fyRange(fy);
  const today = ctx.today();
  const partYear: string[] = [];
  if (today >= start && today < end) {
    const months = Math.max(1, Math.round((diffDays(start, today) + 1) / 30.44));
    partYear.push(`${fyDisplay(fy)} is still in progress (about ${months} of 12 months). This estimate only covers income recorded so far. Tax withheld from pay is worked out as if the pay continued all year, so a part-year estimate often shows an overpayment that will shrink as the year goes on.`);
  } else if (today < start) {
    partYear.push(`${fyDisplay(fy)} has not started yet, so there are no records for it.`);
  }
  return { ...e, sourceLines: built.lines, warnings: [...partYear, ...built.warnings, ...e.warnings], supportedYears: SUPPORTED_YEARS, currentFy: financialYearOf(today), partYear: partYear.length > 0 };
}

export function taxRulesInfo(fy: string) {
  const r = rulesFor(fy);
  if (!r) return null;
  const rules = r.rules;
  return {
    fy,
    fallbackFrom: r.fallbackFrom,
    components: [
      { name: 'Resident tax rates', status: rules.residentRates.status, note: rules.residentRates.note ?? null, sources: rules.residentRates.sourceIds.map((i) => rules.sources[i]) },
      { name: 'Medicare levy (single low-income thresholds)', status: rules.medicare.status, note: rules.medicare.note ?? null, sources: rules.medicare.sourceIds.map((i) => rules.sources[i]) },
      { name: 'Low income tax offset', status: rules.lito.status, note: rules.lito.note ?? null, sources: rules.lito.sourceIds.map((i) => rules.sources[i]) },
      { name: 'Study and training loan repayments', status: rules.studyLoan.status, note: rules.studyLoan.note ?? null, sources: rules.studyLoan.sourceIds.map((i) => rules.sources[i]) },
      { name: 'Super contribution caps and guarantee', status: rules.superannuation.status, note: rules.superannuation.note ?? null, sources: rules.superannuation.sourceIds.map((i) => rules.sources[i]) },
      { name: 'GST', status: rules.gst.status, note: null, sources: rules.gst.sourceIds.map((i) => rules.sources[i]) },
      { name: 'CGT discount', status: rules.cgt.status, note: null, sources: rules.cgt.sourceIds.map((i) => rules.sources[i]) },
    ],
    brackets: rules.residentRates.value,
    lastReviewed: rules.lastReviewed,
  };
}

/* ------------------------------ GST / BAS ------------------------------ */

export function basPreparation(ctx: Ctx, fy: string, quarter: number) {
  const s = getSettings(ctx);
  const q = basQuarters(fy)[quarter];
  if (!q) throw new UserError('Choose a quarter.');
  const rows = ctx.db.all(`SELECT * FROM transactions WHERE status = 'posted' AND is_transfer = 0 AND date BETWEEN ? AND ? AND ${NOT_IN_SUPER}
    AND (business_use IN ('business','mixed') OR income_type IN ('contractor','sole-trader','business'))`, [q.start, q.end]);
  const classified = rows.filter((r) => r.gst_class);
  const txs: GstTx[] = classified.map((r) => ({
    id: String(r.id), date: String(r.date), amountCents: Number(r.amount_cents), gstClass: r.gst_class as GstTx['gstClass'], gstCents: num(r.gst_cents),
    includesGst: true, businessPercent: r.business_use === 'mixed' ? Number(r.business_percent ?? 0) : 100,
  }));
  const summary = basSummary(txs, q, s.gstRegistered, rows.length - classified.length);
  const yearStart = addDays(ctx.today(), -365);
  const sales = ctx.db.scalar<number>(`SELECT COALESCE(SUM(amount_cents),0) FROM transactions WHERE status='posted' AND amount_cents > 0 AND income_type IN ('contractor','sole-trader','business') AND date >= ? AND ${NOT_IN_SUPER}`, [yearStart]) ?? 0;
  const threshold = rulesFor(fy)?.rules.gst.value.registrationThreshold ?? 75000;
  return {
    quarter: q,
    quarters: basQuarters(fy),
    summary,
    unclassified: rows.filter((r) => !r.gst_class).map((r) => ({ id: String(r.id), date: String(r.date), amountCents: Number(r.amount_cents), description: String(r.clean_description) })),
    turnoverNote: gstTurnoverNote(s.gstRegistered ? sales - gstIncluded(sales) : sales, threshold, ctx.today()),
  };
}

/* ------------------------------ investments ------------------------------ */

export function listSecurities(ctx: Ctx): Security[] {
  return ctx.db.all('SELECT * FROM securities ORDER BY code').map((r) => ({ id: String(r.id), code: String(r.code), name: String(r.name), kind: r.kind as SecurityKind }));
}

export function saveSecurity(ctx: Ctx, s: { id?: string; code: string; name: string; kind: SecurityKind }): string {
  const code = s.code.trim().toUpperCase();
  if (!code) throw new UserError('Enter the security code.');
  const existing = ctx.db.get('SELECT id FROM securities WHERE code = ?', [code]);
  const id = s.id ?? (existing ? String(existing.id) : ctx.id());
  ctx.db.run('INSERT INTO securities(id, code, name, kind) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code, name=excluded.name, kind=excluded.kind', [id, code, s.name.trim() || code, s.kind]);
  ctx.changed('investments');
  return id;
}

export function listTrades(ctx: Ctx): Trade[] {
  return ctx.db.all('SELECT * FROM trades ORDER BY date').map((r) => ({
    id: String(r.id), securityId: String(r.security_id), accountId: str(r.account_id), date: String(r.date), type: r.type as Trade['type'], quantity: Number(r.quantity),
    unitPriceCents: Number(r.unit_price_cents), brokerageCents: Number(r.brokerage_cents), costUnknown: bool(r.cost_unknown), notes: str(r.notes),
    gstCents: Number(r.gst_cents), settlementDate: str(r.settlement_date), reference: str(r.reference), importId: str(r.import_id),
  }));
}

export function saveTrade(ctx: Ctx, t: Trade): string {
  if (!isValidDate(t.date)) throw new UserError('Enter the trade date.');
  if (t.quantity <= 0) throw new UserError('Enter the number of units.');
  if (!t.costUnknown && t.unitPriceCents < 0) throw new UserError('Enter the unit price.');
  const id = t.id || ctx.id();
  ctx.db.run(`INSERT INTO trades(id, security_id, account_id, date, type, quantity, unit_price_cents, brokerage_cents, cost_unknown, notes, gst_cents, settlement_date, reference, import_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET security_id=excluded.security_id, account_id=excluded.account_id, date=excluded.date, type=excluded.type, quantity=excluded.quantity,
      unit_price_cents=excluded.unit_price_cents, brokerage_cents=excluded.brokerage_cents, cost_unknown=excluded.cost_unknown, notes=excluded.notes`,
    [id, t.securityId, t.accountId ?? null, t.date, t.type, t.quantity, t.unitPriceCents, t.brokerageCents, t.costUnknown ? 1 : 0, t.notes ?? null, t.gstCents ?? 0, t.settlementDate ?? null, t.reference ?? null, t.importId ?? null, ctx.now()]);
  ctx.changed('investments');
  return id;
}

export function deleteTrade(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM trades WHERE id = ?', [id]);
  ctx.changed('investments');
}

export function listDividends(ctx: Ctx): Dividend[] {
  return ctx.db.all('SELECT * FROM dividends ORDER BY payment_date').map((r) => ({
    id: String(r.id), securityId: String(r.security_id), paymentDate: String(r.payment_date), cashCents: Number(r.cash_cents), frankedCents: Number(r.franked_cents),
    unfrankedCents: Number(r.unfranked_cents), frankingCreditsCents: Number(r.franking_credits_cents), withholdingCents: Number(r.withholding_cents),
    reinvested: bool(r.reinvested), fromStatement: bool(r.from_statement), transactionId: str(r.transaction_id),
  }));
}

export function saveDividend(ctx: Ctx, d: Dividend): string {
  if (!isValidDate(d.paymentDate)) throw new UserError('Enter the payment date.');
  if (d.cashCents < 0) throw new UserError('Enter the cash amount.');
  if (d.fromStatement && d.frankedCents + d.unfrankedCents !== d.cashCents + (d.withholdingCents ?? 0)) {
    throw new UserError('Franked plus unfranked amounts should equal the dividend before any withholding — check the statement.');
  }
  const id = d.id || ctx.id();
  ctx.db.run(`INSERT INTO dividends(id, security_id, payment_date, cash_cents, franked_cents, unfranked_cents, franking_credits_cents, withholding_cents, reinvested, from_statement, transaction_id, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET security_id=excluded.security_id, payment_date=excluded.payment_date, cash_cents=excluded.cash_cents, franked_cents=excluded.franked_cents,
      unfranked_cents=excluded.unfranked_cents, franking_credits_cents=excluded.franking_credits_cents, withholding_cents=excluded.withholding_cents,
      reinvested=excluded.reinvested, from_statement=excluded.from_statement, transaction_id=excluded.transaction_id`,
    [id, d.securityId, d.paymentDate, d.cashCents, d.frankedCents, d.unfrankedCents, d.frankingCreditsCents, d.withholdingCents ?? 0, d.reinvested ? 1 : 0, d.fromStatement ? 1 : 0, d.transactionId ?? null, ctx.now()]);
  ctx.changed('investments');
  return id;
}

export function deleteDividend(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM dividends WHERE id = ?', [id]);
  ctx.changed('investments');
}

export function listValuations(ctx: Ctx): Valuation[] {
  return ctx.db.all('SELECT * FROM valuations ORDER BY date').map((r) => ({ securityId: String(r.security_id), date: String(r.date), unitPriceCents: Number(r.unit_price_cents) }));
}

export function saveValuation(ctx: Ctx, v: Valuation): void {
  if (!isValidDate(v.date) || v.unitPriceCents < 0) throw new UserError('Enter a date and unit price.');
  ctx.db.run('INSERT INTO valuations(id, security_id, date, unit_price_cents) VALUES(?,?,?,?)', [ctx.id(), v.securityId, v.date, v.unitPriceCents]);
  ctx.changed('investments');
}

export function investmentsOverview(ctx: Ctx, fy?: string) {
  const year = fy ?? financialYearOf(ctx.today());
  const securities = listSecurities(ctx);
  const trades = listTrades(ctx);
  const { parcels, disposals } = parcelsAndDisposals(trades);
  return {
    fy: year,
    securities,
    trades,
    ...tradePayments(ctx),
    dividends: listDividends(ctx),
    holdings: holdings(securities, trades, listValuations(ctx), ctx.today()),
    dividendTotals: dividendTotals(listDividends(ctx), year),
    capitalGains: capitalGains(parcels, disposals, year),
    note: 'Values are prices you entered, with their dates. Geranium does not fetch prices, rate investments or suggest trades.',
  };
}

/* ------------------------------ super ------------------------------ */

export function listSuperEntries(ctx: Ctx, accountId?: string): SuperEntry[] {
  const rows = accountId ? ctx.db.all('SELECT * FROM super_entries WHERE account_id = ? ORDER BY date', [accountId]) : ctx.db.all('SELECT * FROM super_entries ORDER BY date');
  return rows.map((r) => ({ id: String(r.id), accountId: String(r.account_id), date: String(r.date), kind: r.kind as SuperEntryKind, amountCents: Number(r.amount_cents) }));
}

export function saveSuperEntry(ctx: Ctx, e: SuperEntry): string {
  if (!isValidDate(e.date)) throw new UserError('Enter a date.');
  const acc = listAccounts(ctx).find((a) => a.id === e.accountId);
  if (!acc || acc.type !== 'superannuation') throw new UserError('Choose a superannuation account.');
  const id = e.id || ctx.id();
  ctx.db.run(`INSERT INTO super_entries(id, account_id, date, kind, amount_cents, created_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET date=excluded.date, kind=excluded.kind, amount_cents=excluded.amount_cents`, [id, e.accountId, e.date, e.kind, e.amountCents, ctx.now()]);
  if (e.kind === 'balance') {
    ctx.db.run('INSERT INTO balance_snapshots(id, account_id, date, balance_cents, source, note, created_at) VALUES(?,?,?,?,?,?,?)', [ctx.id(), e.accountId, e.date, e.amountCents, 'imported', 'Super statement balance', ctx.now()]);
  }
  ctx.changed('super');
  return id;
}

export function deleteSuperEntry(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM super_entries WHERE id = ?', [id]);
  ctx.changed('super');
}

/**
 * Super entries from imported super statements: transactions in superannuation accounts (by their
 * Superannuation category) and the accounts' dated balances. Amounts paid out of the fund (fees,
 * insurance, tax, withdrawals) are stored as positive "paid" figures, so a tax benefit on fees
 * reduces the tax total.
 */
function superEntriesFromAccounts(ctx: Ctx): SuperEntry[] {
  const out: SuperEntry[] = [];
  const rows = ctx.db.all(`SELECT t.id, t.account_id, t.date, t.amount_cents, t.category_id FROM transactions t JOIN accounts a ON a.id = t.account_id
    WHERE a.type = 'superannuation' AND t.status = 'posted' AND t.category_id IS NOT NULL`);
  for (const r of rows) {
    const kind = SUPER_CATEGORY_ENTRY_KIND[String(r.category_id)];
    if (!kind) continue;
    const amount = Number(r.amount_cents);
    const paidOut = kind === 'fees' || kind === 'insurance' || kind === 'contributions-tax' || kind === 'withdrawal';
    out.push({ id: `tx:${r.id}`, accountId: String(r.account_id), date: String(r.date), kind, amountCents: paidOut ? -amount : amount });
  }
  const balances = ctx.db.all(`SELECT b.id, b.account_id, b.date, b.balance_cents FROM balance_snapshots b JOIN accounts a ON a.id = b.account_id WHERE a.type = 'superannuation'`);
  for (const b of balances) out.push({ id: `bal:${b.id}`, accountId: String(b.account_id), date: String(b.date), kind: 'balance', amountCents: Number(b.balance_cents) });
  return out;
}

export function superOverview(ctx: Ctx, fy?: string) {
  const year = fy ?? financialYearOf(ctx.today());
  const entries = [...listSuperEntries(ctx), ...superEntriesFromAccounts(ctx)];
  return {
    fy: year,
    accounts: listAccounts(ctx).filter((a) => a.type === 'superannuation'),
    entries,
    summary: superYearSummary(entries, year),
    history: superBalanceHistory(entries),
  };
}

export function superProjection(input: SuperProjectionInput) {
  return projectSuper(input);
}
