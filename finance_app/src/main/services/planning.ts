import { Ctx, UserError, analysisTransactions, categoryMap, getSettings, json, listAccounts, num, str, recordChange, staleInvestmentBalances, updateSettings } from './core';
import { recurringList } from './insights';
import { listBills } from './budgeting';
import { ISODate, addDays, addMonths, diffDays, formatDate, isValidDate, maxDate, minDate } from '../../domain/dates';
import { Cents, formatMoney, roundCents } from '../../domain/money';
import { Frequency } from '../../domain/periods';
import { CASH_TYPES } from '../../domain/accounts';
import { Goal, GoalPart, GoalType, goalOutlook, oneOffLabel, partsTotal, projectGoal } from '../../domain/planning/goals';
import { LoanInput, RepaymentFrequency, compareLoanResults, minimumRepayment, offsetAnnualEffect, simulateDebts, simulateLoan, PayoffOrder } from '../../domain/planning/loans';
import { TermDeposit, tdLadder, tdSchedule } from '../../domain/planning/termDeposits';
import { ForecastAssumptions, SAVINGS_INTEREST_ID, Scenario, ScenarioChange, Stream, StreamKind, compareScenarios, runForecast, scenarioTemplates } from '../../domain/planning/forecast';
import { merchantKey } from '../../domain/categorise/clean';
import { allocations, dataCoverage } from '../../domain/analysis';
import { occurrences } from '../../domain/schedule';

/* ------------------------------ goals ------------------------------ */

function goalFromRow(r: Record<string, unknown>): Goal {
  return {
    id: String(r.id), name: String(r.name), type: r.type as GoalType, targetCents: Number(r.target_cents), currentCents: Number(r.current_cents),
    targetDate: str(r.target_date), contributionCents: Number(r.contribution_cents), contributionFrequency: r.contribution_frequency as Frequency,
    annualRatePercent: Number(r.rate_percent), oneOffs: json(r.one_offs, []), parts: json<GoalPart[]>(r.parts, []),
    lowRatePercent: num(r.low_rate_percent), highRatePercent: num(r.high_rate_percent), contributionIncreasePercent: Number(r.contribution_increase_percent ?? 0),
    targetInTodaysDollars: !!r.target_in_todays_dollars, incomeRatePercent: num(r.income_rate_percent),
  };
}

export function listGoals(ctx: Ctx) {
  const all = listAccounts(ctx);
  const outdated = new Set(staleInvestmentBalances(ctx).map((b) => b.accountId));
  const { inflationPercent } = getSettings(ctx).forecast;
  const links = ctx.db.all('SELECT goal_id, account_id FROM goal_accounts');
  return ctx.db.all('SELECT * FROM goals ORDER BY created_at').map((r) => {
    const g = goalFromRow(r);
    // A goal that covers accounts uses their latest known balances, added together, as its current amount.
    const accounts = all.filter((a) => links.some((l) => l.goal_id === g.id && l.account_id === a.id));
    const known = accounts.filter((a) => a.balance);
    const missing = accounts.length - known.length;
    const goal = { ...g, currentCents: known.length ? Math.max(0, known.reduce((sum, a) => sum + a.balance!.balanceCents, 0)) : g.currentCents };
    let source = 'Entered by you';
    if (accounts.length === 1) source = known.length ? `${accounts[0].name}: ${accounts[0].balance!.label}` : `${accounts[0].name} has no balance yet`;
    else if (accounts.length) source = `${accounts.length} accounts added together${missing ? `; ${missing} ${missing === 1 ? 'has' : 'have'} no balance yet` : ''}`;
    // Money for a part leaves an account when it is paid for, but only a later balance shows that.
    const seenOn = known.map((a) => a.balance!.date).sort().pop();
    const awaitingBalance = known.length ? goal.parts!.filter((p) => p.paidOn && p.paidOn > seenOn!).map((p) => p.name) : [];
    return {
      ...goal, parts: goal.parts!, awaitingBalance, currentSource: source, accountIds: accounts.map((a) => a.id), projection: projectGoal(goal, ctx.today(), { inflationPercent }), outlook: goalOutlook(goal, ctx.today(), { inflationPercent }),
      accounts: accounts.map((a) => ({ id: a.id, name: a.name, balanceCents: a.balance?.balanceCents ?? null, balanceDate: a.balance?.valuedOn ?? null, type: a.type, outdated: outdated.has(a.id) })),
    };
  });
}

export function saveGoal(ctx: Ctx, g: Goal & { accountIds?: string[] }): string {
  if (!g.name.trim()) throw new UserError('Give the goal a name.');
  if (g.targetCents <= 0) throw new UserError('Enter a target amount.');
  if (g.targetDate && !isValidDate(g.targetDate)) throw new UserError('The target date is not valid.');
  if (g.annualRatePercent < -50 || g.annualRatePercent > 50) throw new UserError('Enter an interest assumption between -50% and 50%.');
  const between = (v: number | null | undefined, low: number, high: number) => v === null || v === undefined || (v >= low && v <= high);
  if (!between(g.lowRatePercent, -50, 50) || !between(g.highRatePercent, -50, 50)) throw new UserError('Enter conservative and optimistic returns between -50% and 50%.');
  if (g.lowRatePercent != null && g.lowRatePercent > g.annualRatePercent) throw new UserError('The conservative return is higher than the expected return. Swap them, or clear it to follow the expected return.');
  if (g.highRatePercent != null && g.highRatePercent < g.annualRatePercent) throw new UserError('The optimistic return is lower than the expected return. Swap them, or clear it to follow the expected return.');
  if (!between(g.contributionIncreasePercent, -20, 50)) throw new UserError('Enter a yearly contribution increase between -20% and 50%.');
  if (!between(g.incomeRatePercent, 0, 100)) throw new UserError('Enter an income percentage between 0% and 100%.');
  const parts = (g.parts ?? []).map((p) => ({ id: p.id || ctx.id(), name: p.name.trim(), amountCents: p.amountCents, date: p.date || null, fromInvestments: p.fromInvestments || undefined, paidOn: p.paidOn || null }));
  for (const p of parts) {
    if (!p.name) throw new UserError('Give each part of the goal a name, such as “Land”.');
    if (p.amountCents <= 0) throw new UserError(`Enter what “${p.name}” will cost.`);
    if ((p.date && !isValidDate(p.date)) || (p.paidOn && !isValidDate(p.paidOn))) throw new UserError(`The date for “${p.name}” is not valid.`);
  }
  const { partsCents, overCents } = partsTotal({ parts, targetCents: g.targetCents });
  if (overCents) throw new UserError(`The parts add up to ${formatMoney(partsCents)}, which is ${formatMoney(overCents)} more than the target. Raise the target, or lower a part.`);
  const accountIds = [...new Set(g.accountIds ?? [])];
  for (const a of accountIds) if (!ctx.db.get('SELECT id FROM accounts WHERE id = ?', [a])) throw new UserError('One of those accounts no longer exists. Choose the accounts again.');
  const id = g.id || ctx.id();
  ctx.db.tx(() => {
    ctx.db.run(`INSERT INTO goals(id, name, type, target_cents, current_cents, target_date, contribution_cents, contribution_frequency, rate_percent, one_offs, created_at,
        low_rate_percent, high_rate_percent, contribution_increase_percent, target_in_todays_dollars, income_rate_percent, parts)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, target_cents=excluded.target_cents, current_cents=excluded.current_cents,
        target_date=excluded.target_date, contribution_cents=excluded.contribution_cents, contribution_frequency=excluded.contribution_frequency,
        rate_percent=excluded.rate_percent, one_offs=excluded.one_offs, low_rate_percent=excluded.low_rate_percent, high_rate_percent=excluded.high_rate_percent,
        contribution_increase_percent=excluded.contribution_increase_percent, target_in_todays_dollars=excluded.target_in_todays_dollars, income_rate_percent=excluded.income_rate_percent, parts=excluded.parts`,
      [id, g.name.trim(), g.type, g.targetCents, g.currentCents, g.targetDate ?? null, g.contributionCents, g.contributionFrequency, g.annualRatePercent, JSON.stringify(g.oneOffs ?? []), ctx.now(),
        g.lowRatePercent ?? null, g.highRatePercent ?? null, g.contributionIncreasePercent ?? 0, g.targetInTodaysDollars ? 1 : 0, g.incomeRatePercent ?? null, JSON.stringify(parts)]);
    ctx.db.run('DELETE FROM goal_accounts WHERE goal_id = ?', [id]);
    for (const a of accountIds) ctx.db.run('INSERT INTO goal_accounts(goal_id, account_id) VALUES(?,?)', [id, a]);
  });
  ctx.changed('goals');
  return id;
}

/**
 * Mark a part of a goal as paid for (or, with no date, as not paid for after all). What it cost replaces the
 * planned amount, and a target the parts no longer fit in goes up to cover them. A goal with its own saved
 * amount has the payment taken off it; one that covers accounts follows their balances.
 */
export function payGoalPart(ctx: Ctx, goalId: string, partId: string, paidOn: ISODate | null, amountCents: Cents): { targetCents: Cents; targetRaisedCents: Cents } {
  const row = ctx.db.get('SELECT * FROM goals WHERE id = ?', [goalId]);
  const g = row && goalFromRow(row);
  const part = g?.parts!.find((p) => p.id === partId);
  if (!g || !part) throw new UserError('That part of the goal no longer exists.');
  if (paidOn && (!isValidDate(paidOn) || paidOn > ctx.today())) throw new UserError('Enter the day it was paid for, up to today.');
  if (amountCents <= 0) throw new UserError(`Enter what “${part.name}” cost.`);
  const parts = g.parts!.map((p) => (p.id === partId ? { ...p, paidOn, amountCents } : p));
  const targetRaisedCents = partsTotal({ parts, targetCents: g.targetCents }).overCents;
  const targetCents = g.targetCents + targetRaisedCents;
  const own = !ctx.db.get('SELECT 1 FROM goal_accounts WHERE goal_id = ?', [goalId]);
  const change = (part.paidOn ? part.amountCents : 0) - (paidOn ? amountCents : 0);
  ctx.db.run('UPDATE goals SET parts = ?, target_cents = ?, current_cents = ? WHERE id = ?', [JSON.stringify(parts), targetCents, own ? Math.max(0, g.currentCents + change) : g.currentCents, goalId]);
  ctx.changed('goals');
  return { targetCents, targetRaisedCents };
}

/**
 * Withdrawals planned in goals, and the parts they pay for along the way, as one-off amounts for the
 * forecast. A part goes out on the day the goal expects to pay for it. The same withdrawal entered in two
 * goals that share an account is one payment. Super is not part of the forecast, so a withdrawal from a
 * goal that covers only super is left out.
 */
export function plannedWithdrawals(ctx: Ctx): { oneOffs: ForecastAssumptions['oneOffs']; onlySuper: string[] } {
  const today = ctx.today();
  const types = new Map(listAccounts(ctx).map((a) => [a.id, a.type]));
  // Matched on the date and amount planned: a part can end up paid for later than that.
  const found: { goalId: string; accountIds: string[]; planned: string; oneOff: ForecastAssumptions['oneOffs'][number] }[] = [];
  const onlySuper: string[] = [];
  for (const g of listGoals(ctx)) {
    const { accountIds } = g;
    const out = [
      ...(g.oneOffs ?? []).filter((o) => o.amountCents < 0 && o.date >= today).map((o, n) => ({ id: `${n}`, planned: `${o.date} ${-o.amountCents}`, date: o.date, amountCents: o.amountCents, label: oneOffLabel(o), fromInvestments: o.fromInvestments, source: `Planned withdrawal in your goal “${g.name}”` })),
      ...g.outlook.parts.filter((p) => p.date && p.timing).map((p) => ({ id: `part-${p.id}`, planned: `${p.date} ${p.amountCents}`, date: p.timing!.expected.paidFor ?? maxDate(p.date!, today), amountCents: -p.timing!.expected.costCents, label: p.name, fromInvestments: p.fromInvestments, source: `Part of your goal “${g.name}”` })),
    ];
    if (!out.length) continue;
    if (accountIds.length && accountIds.every((a) => types.get(a) === 'superannuation')) { onlySuper.push(g.name); continue; }
    out.forEach(({ planned, ...o }) => {
      const same = found.some((f) => f.planned === planned && f.goalId !== g.id && f.accountIds.some((a) => accountIds.includes(a)));
      if (!same) found.push({ goalId: g.id, accountIds, planned, oneOff: { ...o, id: `goal-${g.id}-${o.id}`, fromInvestments: o.fromInvestments || undefined } });
    });
  }
  return { oneOffs: found.map((f) => f.oneOff).sort((a, b) => a.date.localeCompare(b.date)), onlySuper };
}

export function deleteGoal(ctx: Ctx, id: string): void {
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM goal_accounts WHERE goal_id = ?', [id]);
    ctx.db.run('DELETE FROM goals WHERE id = ?', [id]);
  });
  ctx.changed('goals');
}

/* ------------------------------ loans ------------------------------ */

export type LoanKind = 'mortgage' | 'personal-loan' | 'car-loan' | 'credit-card' | 'other-debt';

export interface LoanRecord {
  id: string;
  accountId: string | null;
  name: string;
  kind: LoanKind;
  balanceCents: Cents;
  ratePercent: number;
  repaymentCents: Cents | null;
  frequency: RepaymentFrequency;
  remainingTermMonths: number | null;
  offsetAccountId: string | null;
  extraRepaymentCents: Cents;
  asOf: ISODate;
  rateChanges: { date: ISODate; annualRatePercent: number }[];
  notes: string | null;
}

function loanFromRow(r: Record<string, unknown>): LoanRecord {
  return {
    id: String(r.id), accountId: str(r.account_id), name: String(r.name), kind: r.kind as LoanKind, balanceCents: Number(r.balance_cents),
    ratePercent: Number(r.rate_percent), repaymentCents: num(r.repayment_cents), frequency: r.frequency as RepaymentFrequency,
    remainingTermMonths: num(r.remaining_term_months), offsetAccountId: str(r.offset_account_id), extraRepaymentCents: Number(r.extra_repayment_cents ?? 0),
    asOf: String(r.as_of), rateChanges: json(r.rate_changes, []), notes: str(r.notes),
  };
}

export function listLoans(ctx: Ctx): LoanRecord[] {
  return ctx.db.all("SELECT * FROM loans ORDER BY CASE kind WHEN 'mortgage' THEN 0 ELSE 1 END, name").map(loanFromRow);
}

export function saveLoan(ctx: Ctx, l: Omit<LoanRecord, 'id'> & { id?: string }): string {
  if (!l.name.trim()) throw new UserError('Give the loan a name.');
  if (l.balanceCents <= 0) throw new UserError('Enter the current balance owed.');
  if (l.ratePercent < 0 || l.ratePercent > 60) throw new UserError('Enter an interest rate between 0% and 60%.');
  if (!l.repaymentCents && !l.remainingTermMonths) throw new UserError('Enter the repayment amount or the remaining term.');
  const id = l.id ?? ctx.id();
  ctx.db.run(`INSERT INTO loans(id, account_id, name, kind, balance_cents, rate_percent, repayment_cents, frequency, remaining_term_months, offset_account_id,
      extra_repayment_cents, as_of, rate_changes, notes, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id, name=excluded.name, kind=excluded.kind, balance_cents=excluded.balance_cents,
      rate_percent=excluded.rate_percent, repayment_cents=excluded.repayment_cents, frequency=excluded.frequency, remaining_term_months=excluded.remaining_term_months,
      offset_account_id=excluded.offset_account_id, extra_repayment_cents=excluded.extra_repayment_cents, as_of=excluded.as_of, rate_changes=excluded.rate_changes, notes=excluded.notes`,
    [id, l.accountId, l.name.trim(), l.kind, l.balanceCents, l.ratePercent, l.repaymentCents, l.frequency, l.remainingTermMonths, l.offsetAccountId, l.extraRepaymentCents, l.asOf, JSON.stringify(l.rateChanges ?? []), l.notes, ctx.now()]);
  recordChange(ctx, 'loan', id, 'saved', null, `${formatMoney(l.balanceCents)} at ${l.ratePercent}%`, 'Saved by you');
  ctx.changed('loans');
  return id;
}

export function deleteLoan(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM loans WHERE id = ?', [id]);
  ctx.changed('loans');
}

function offsetBalance(ctx: Ctx, loan: LoanRecord): { cents: Cents; label: string } | null {
  if (!loan.offsetAccountId) return null;
  const acc = listAccounts(ctx).find((a) => a.id === loan.offsetAccountId);
  if (!acc?.balance) return { cents: 0, label: 'Offset account has no balance yet' };
  return { cents: Math.max(0, acc.balance.balanceCents), label: `${acc.name} — ${acc.balance.label}` };
}

export interface LoanModelOptions {
  extraRepaymentCents?: number;
  offsetCents?: number | null;
  offsetMonthlyChangeCents?: number;
  lumpSums?: { date: ISODate; amountCents: number }[];
  rateChanges?: { date: ISODate; annualRatePercent: number }[];
}

/** A loan under the stored details plus optional what-ifs, and the comparisons that explain them. */
export function modelLoan(ctx: Ctx, loanId: string, opts: LoanModelOptions = {}) {
  const loan = listLoans(ctx).find((l) => l.id === loanId);
  if (!loan) throw new UserError('That loan no longer exists.');
  const off = offsetBalance(ctx, loan);
  const start = ctx.today() > loan.asOf ? ctx.today() : loan.asOf;
  const base: LoanInput = {
    principalCents: loan.balanceCents,
    annualRatePercent: loan.ratePercent,
    startDate: loan.asOf,
    repaymentFrequency: loan.frequency,
    repaymentCents: loan.repaymentCents,
    remainingTermMonths: loan.remainingTermMonths,
    extraRepaymentCents: loan.extraRepaymentCents,
    rateChanges: loan.rateChanges,
    offset: off ? { balanceCents: off.cents } : null,
  };
  const scenario: LoanInput = {
    ...base,
    extraRepaymentCents: opts.extraRepaymentCents ?? base.extraRepaymentCents,
    offset: opts.offsetCents !== undefined && opts.offsetCents !== null ? { balanceCents: opts.offsetCents, monthlyChangeCents: opts.offsetMonthlyChangeCents } : base.offset && opts.offsetMonthlyChangeCents ? { ...base.offset, monthlyChangeCents: opts.offsetMonthlyChangeCents } : base.offset,
    lumpSums: opts.lumpSums ?? [],
    rateChanges: opts.rateChanges ?? base.rateChanges,
  };
  const current = simulateLoan(scenario);
  const noOffset = simulateLoan({ ...scenario, offset: null });
  const noExtra = simulateLoan({ ...scenario, extraRepaymentCents: 0, lumpSums: [] });
  const ratePlus1 = simulateLoan({ ...scenario, rateChanges: [{ date: addMonths(start, 1), annualRatePercent: loan.ratePercent + 1 }] });
  const rateMinus1 = simulateLoan({ ...scenario, rateChanges: [{ date: addMonths(start, 1), annualRatePercent: Math.max(0, loan.ratePercent - 1) }] });
  const offsetNow = scenario.offset ? offsetAnnualEffect(loan.balanceCents, scenario.offset.balanceCents, loan.ratePercent) : null;
  const staleNote = diffDays(loan.asOf, ctx.today()) > 45 ? `The loan balance was entered as at ${formatDate(loan.asOf)} — update it for a more current picture.` : null;
  return {
    loan,
    offsetSource: off?.label ?? null,
    offsetCents: scenario.offset?.balanceCents ?? 0,
    result: current,
    comparisons: [
      scenario.offset ? { label: 'Without the offset', ...compareLoanResults(noOffset, current, 'With the offset') } : null,
      (scenario.extraRepaymentCents || scenario.lumpSums?.length) ? { label: 'Without extra repayments', ...compareLoanResults(noExtra, current, 'With the extra repayments') } : null,
      { label: 'Rate 1 percentage point higher', ...compareLoanResults(current, ratePlus1, `If the rate were ${loan.ratePercent + 1}% from next month`) },
      { label: 'Rate 1 percentage point lower', ...compareLoanResults(current, rateMinus1, `If the rate were ${Math.max(0, loan.ratePercent - 1)}% from next month`) },
    ].filter(Boolean),
    offsetEffect: offsetNow,
    minimumRepaymentCents: loan.remainingTermMonths ? minimumRepayment(loan.balanceCents, loan.ratePercent, loan.remainingTermMonths, loan.frequency) : null,
    staleNote,
  };
}

export function debtOverview(ctx: Ctx, order: PayoffOrder = 'as-listed', extraMonthlyCents = 0) {
  const debts = listLoans(ctx).filter((l) => l.kind !== 'mortgage').map((l) => ({
    id: l.id, name: l.name, balanceCents: l.balanceCents, annualRatePercent: l.ratePercent,
    monthlyPaymentCents: roundCents(((l.repaymentCents ?? minimumRepayment(l.balanceCents, l.ratePercent, l.remainingTermMonths ?? 60, 'monthly')) * { weekly: 52, fortnightly: 26, monthly: 12 }[l.frequency]) / 12),
  }));
  return { debts, result: simulateDebts(debts, ctx.today(), order, extraMonthlyCents) };
}

/* ------------------------------ term deposits ------------------------------ */

function tdFromRow(r: Record<string, unknown>): TermDeposit & { status: string; reminderDays: number; accountId: string | null } {
  return {
    id: String(r.id), institution: String(r.institution), name: str(r.name), principalCents: Number(r.principal_cents), startDate: String(r.start_date),
    maturityDate: String(r.maturity_date), annualRatePercent: Number(r.rate_percent), interestFrequency: r.interest_frequency as TermDeposit['interestFrequency'],
    interestHandling: r.interest_handling as TermDeposit['interestHandling'], interestDestination: str(r.interest_destination), notes: str(r.notes),
    status: String(r.status), reminderDays: Number(r.reminder_days), accountId: str(r.account_id),
  };
}

export function listTermDeposits(ctx: Ctx) {
  const tds = ctx.db.all('SELECT * FROM term_deposits ORDER BY maturity_date').map(tdFromRow);
  const active = tds.filter((t) => t.status === 'active');
  const accounts = listAccounts(ctx);
  return {
    deposits: tds.map((t) => {
      const acc = accounts.find((a) => a.id === t.accountId);
      return {
        ...t, schedule: tdSchedule(t), daysToMaturity: diffDays(ctx.today(), t.maturityDate),
        account: acc ? { name: acc.name, numberMasked: acc.numberMasked, balanceCents: acc.balance?.balanceCents ?? null, balanceDate: acc.balance?.date ?? null } : null,
      };
    }),
    /** Open term deposit accounts with no current deposit recorded: their rate and maturity date are still needed. */
    accountsNeedingDetails: accounts.filter((a) => a.type === 'term-deposit' && a.status === 'active' && !active.some((t) => t.accountId === a.id)),
    ladder: tdLadder(active, ctx.today()),
    totalPrincipalCents: active.reduce((a, t) => a + t.principalCents, 0),
  };
}

export function saveTermDeposit(ctx: Ctx, t: TermDeposit & { status?: string; reminderDays?: number; accountId?: string | null }): string {
  if (!t.institution.trim()) throw new UserError('Enter the institution.');
  if (t.principalCents <= 0) throw new UserError('Enter the amount deposited.');
  if (!isValidDate(t.startDate) || !isValidDate(t.maturityDate) || t.maturityDate <= t.startDate) throw new UserError('The maturity date must be after the start date.');
  if (t.accountId && !ctx.db.get('SELECT id FROM accounts WHERE id = ?', [t.accountId])) throw new UserError('That account no longer exists. Choose another one.');
  const id = t.id || ctx.id();
  ctx.db.run(`INSERT INTO term_deposits(id, institution, name, principal_cents, start_date, maturity_date, rate_percent, interest_frequency, interest_handling,
      interest_destination, account_id, status, reminder_days, notes, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET institution=excluded.institution, name=excluded.name, principal_cents=excluded.principal_cents, start_date=excluded.start_date,
      maturity_date=excluded.maturity_date, rate_percent=excluded.rate_percent, interest_frequency=excluded.interest_frequency, interest_handling=excluded.interest_handling,
      interest_destination=excluded.interest_destination, account_id=excluded.account_id, status=excluded.status, reminder_days=excluded.reminder_days, notes=excluded.notes`,
    [id, t.institution.trim(), t.name ?? null, t.principalCents, t.startDate, t.maturityDate, t.annualRatePercent, t.interestFrequency, t.interestHandling,
      t.interestDestination ?? null, t.accountId ?? null, t.status ?? 'active', t.reminderDays ?? 14, t.notes ?? null, ctx.now()]);
  ctx.changed('termDeposits');
  return id;
}

export function deleteTermDeposit(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM term_deposits WHERE id = ?', [id]);
  ctx.changed('termDeposits');
}

/* ------------------------------ forecast assumptions ------------------------------ */

export interface BuiltAssumptions {
  assumptions: ForecastAssumptions;
  provenance: string[];
  warnings: string[];
  income: IncomeChoice[];
}

/** An income source and whether it counts as spending money. */
export interface IncomeChoice {
  id: string;
  name: string;
  kind: StreamKind | 'savings-interest';
  amountCents: Cents;
  frequency: Frequency;
  source: string;
  counted: boolean;
  /** Where the money stays when it is not counted. */
  staysIn: 'savings' | 'investments';
}

const DIVIDENDS_ID = 'dividends-average';

/** Income kept in savings or investments unless chosen otherwise: what investments and savings earn. */
const countsByDefault = (kind: IncomeChoice['kind']) => kind !== 'investment-income' && kind !== 'savings-interest';

export function setCashFlowIncome(ctx: Ctx, id: string, counted: boolean): void {
  updateSettings(ctx, { cashFlowIncome: { ...getSettings(ctx).cashFlowIncome, [id]: counted } });
}

/** What sort of income a category is, looking up through your own subcategories to the built-in one. */
function incomeKind(categoryId: string | null, name: string, cats: ReturnType<typeof categoryMap>): { kind: StreamKind; builtIn: string | null } {
  const KINDS: Record<string, StreamKind> = {
    'income.salary': 'employment', 'income.contractor': 'business', 'income.sole-trader': 'business', 'income.business': 'business', 'income.government': 'government',
    'income.dividends': 'investment-income', 'income.interest': 'investment-income',
  };
  for (let c = categoryId, depth = 0; c && depth < 5; c = cats.get(c)?.parentId ?? null, depth++) {
    if (KINDS[c]) return { kind: KINDS[c], builtIn: c };
  }
  return { kind: /PAYROLL|SALARY|WAGE/i.test(name) ? 'employment' : 'other-income', builtIn: null };
}

/**
 * Dividends that do not arrive on a regular schedule, as a quarterly average of the last 12 months,
 * so they can be chosen as spending money. Uses dividend transactions, or the dividends recorded
 * under Investments when there are no transactions for them.
 */
function averageDividends(ctx: Ctx, cats: ReturnType<typeof categoryMap>, regular: Set<string>): Stream | null {
  const today = ctx.today();
  const since = addDays(addMonths(today, -12), 1);
  const paid = analysisTransactions(ctx, since, today).filter((t) => !t.isTransfer && t.amountCents > 0 && incomeKind(t.categoryId, '', cats).builtIn === 'income.dividends');
  const list = paid.length
    ? paid.filter((t) => !regular.has(`in:${merchantKey(t.description)}`)).map((t) => ({ date: t.date, cents: t.amountCents }))
    : ctx.db.all('SELECT payment_date, cash_cents FROM dividends WHERE payment_date BETWEEN ? AND ? AND cash_cents > 0', [since, today]).map((r) => ({ date: String(r.payment_date), cents: Number(r.cash_cents) }));
  if (!list.length) return null;
  const total = list.reduce((a, x) => a + x.cents, 0);
  const quarterly = roundCents(total / 4);
  if (quarterly <= 0) return null;
  const last = list.map((x) => x.date).sort().at(-1)!;
  let next = addMonths(last, 3);
  while (next <= today) next = addMonths(next, 3);
  return {
    id: DIVIDENDS_ID, name: regular.size && paid.length > list.length ? 'Other dividends (average)' : 'Dividends (average)', direction: 'in', kind: 'investment-income', fromInvestments: true,
    amountCents: quarterly, frequency: 'quarterly', startDate: next,
    source: `${list.length} payment${list.length === 1 ? '' : 's'} totalling ${formatMoney(total)} in the last 12 months, spread evenly over four quarters`,
  };
}

/**
 * Build forecast assumptions from the user's actual data: latest known balances, confirmed
 * recurring income and bills, loans, term deposits, and average everyday spending.
 * Every figure says where it came from.
 */
export function buildAssumptions(ctx: Ctx, months = 12): BuiltAssumptions {
  const s = getSettings(ctx);
  const today = ctx.today();
  const accounts = listAccounts(ctx).filter((a) => a.status === 'active');
  const cashAccounts = accounts.filter((a) => CASH_TYPES.includes(a.type));
  const withBal = cashAccounts.filter((a) => a.balance);
  const warnings: string[] = [];
  const provenance: string[] = [];
  const startingCash = withBal.reduce((a, x) => a + x.balance!.balanceCents, 0);
  const asOf = withBal.length ? minDate(...withBal.map((a) => a.balance!.date)) : null;
  const missing = cashAccounts.filter((a) => !a.balance);
  if (missing.length) warnings.push(`No balance is known for ${missing.map((m) => m.name).join(', ')}, so ${missing.length === 1 ? 'it is' : 'they are'} counted as $0.`);
  if (asOf && diffDays(asOf, today) > 31) warnings.push(`Some starting balances are from ${formatDate(asOf)}. The forecast starts from those figures, not live balances.`);
  const cashNote = withBal.map((a) => `${a.name} ${formatMoney(a.balance!.balanceCents)} (${a.balance!.label})`).join('; ');
  provenance.push(`Starting cash = latest known balances: ${cashNote || 'none'}.`);

  const streams: Stream[] = [];
  const { confirmed, suggested } = recurringList(ctx);
  const incomeSeries = [...confirmed.filter((r) => r.direction === 'in'), ...suggested.filter((r) => r.direction === 'in' && r.confidence === 'high')];
  const categories = categoryMap(ctx);
  const interestStreams = new Set<string>();
  const regularKeys = new Set<string>();
  for (const r of incomeSeries) {
    if (!r.nextExpected) continue;
    const { kind, builtIn } = incomeKind(r.categoryId, r.name, categories);
    regularKeys.add(r.key);
    if (builtIn === 'income.interest') interestStreams.add(`rec-${r.key}`);
    streams.push({
      id: `rec-${r.key}`, name: r.name, direction: 'in', kind, fromInvestments: builtIn === 'income.dividends' || undefined,
      amountCents: r.amountCents, frequency: r.frequency, startDate: r.nextExpected,
      source: `${r.status === 'confirmed' ? 'Confirmed' : 'Detected (not yet confirmed)'} ${r.frequency} deposit, usually ${formatMoney(r.amountCents)} (net, as deposited)`,
    });
  }
  const dividends = averageDividends(ctx, categories, regularKeys);
  if (dividends) streams.push(dividends);
  if (!incomeSeries.length) warnings.push('No regular income has been confirmed yet. Confirm your pay on the Recurring screen, or add income to the forecast.');

  const bills = listBills(ctx).filter((b) => b.active);
  const covered = new Set<string>();
  for (const b of bills) {
    streams.push({ id: `bill-${b.id}`, name: b.name, direction: 'out', kind: 'bill', amountCents: b.amountCents, frequency: b.frequency, startDate: b.nextDue < today ? today : b.nextDue, source: 'Bill you entered' });
    covered.add(merchantKey(b.matchText || b.name));
  }
  // The same payment under the bank's wording: a bill matching "BUPA" is also "BUPA HEALTH INSURANCE".
  const billText = bills.map((b) => (b.matchText || b.name).trim().toUpperCase()).filter((t) => t.length >= 3);
  const isBill = (text: string) => billText.some((t) => ` ${text.toUpperCase()}`.includes(` ${t}`));
  const loans = listLoans(ctx);
  const otherLoans = loans.filter((l) => l.kind !== 'mortgage' && l.repaymentCents);
  const isLoanRepayment = (cents: number, text: string, categoryId: string | null) =>
    /\b(LOAN|FINANCE)\b/i.test(`${text} ${categoryId ? categories.get(categoryId)?.name ?? '' : ''}`.replace(/loans/gi, 'loan'))
    && otherLoans.some((l) => Math.abs(cents) === l.repaymentCents || Math.abs(cents) === l.repaymentCents! + l.extraRepaymentCents);
  for (const r of confirmed.filter((x) => x.direction === 'out' && x.nextExpected)) {
    if (isBill(r.name) || isBill(r.key.replace(/^out:/, '')) || isLoanRepayment(r.amountCents, r.name, r.categoryId)) continue;
    if (covered.has(r.key.replace(/^out:/, '')) || bills.some((b) => b.name.toUpperCase() === r.name.toUpperCase())) continue;
    streams.push({ id: `rec-${r.key}`, name: r.name, direction: 'out', kind: 'bill', amountCents: r.amountCents, frequency: r.frequency, startDate: r.nextExpected!, source: `Confirmed ${r.frequency} payment` });
    covered.add(r.key.replace(/^out:/, ''));
  }

  const mortgage = loans.find((l) => l.kind === 'mortgage');
  let forecastMortgage: ForecastAssumptions['mortgage'] = null;
  if (mortgage) {
    const repayment = mortgage.repaymentCents ?? minimumRepayment(mortgage.balanceCents, mortgage.ratePercent, mortgage.remainingTermMonths ?? 300, mortgage.frequency);
    const first = occurrences({ frequency: mortgage.frequency, anchor: mortgage.asOf }, addDays(today, 1), addMonths(today, 2))[0] ?? addMonths(today, 1);
    const offsetIsCash = !!mortgage.offsetAccountId && cashAccounts.some((a) => a.id === mortgage.offsetAccountId);
    forecastMortgage = { balanceCents: mortgage.balanceCents, annualRatePercent: mortgage.ratePercent, repaymentCents: repayment + mortgage.extraRepaymentCents, frequency: mortgage.frequency, firstRepaymentDate: first, offsetIsCash };
    provenance.push(`Mortgage "${mortgage.name}": ${formatMoney(mortgage.balanceCents)} as at ${formatDate(mortgage.asOf)} at ${mortgage.ratePercent}%.${offsetIsCash ? ' Your cash balance is treated as sitting in the offset account.' : ''}`);
  }
  for (const l of loans.filter((x) => x.kind !== 'mortgage')) {
    const repayment = l.repaymentCents ?? minimumRepayment(l.balanceCents, l.ratePercent, l.remainingTermMonths ?? 60, l.frequency);
    streams.push({ id: `loan-${l.id}`, name: `${l.name} repayment`, direction: 'out', kind: 'loan-repayment', amountCents: repayment, frequency: l.frequency, startDate: addDays(today, 7), growthPercent: 0, source: 'Loan you entered' });
  }

  // Everyday spending: the last six months of spending not already covered above.
  const since = addMonths(today, -6);
  const txs = analysisTransactions(ctx, since, today);
  const cov = dataCoverage(txs, { start: since, end: today });
  const cats = categoryMap(ctx);
  if (cov) {
    let total = 0;
    let count = 0;
    for (const t of txs) {
      if (t.isTransfer || t.isOneOff) continue;
      if (covered.has(merchantKey(t.description)) || (t.amountCents < 0 && (isBill(t.description) || isLoanRepayment(t.amountCents, t.description, t.categoryId)))) continue;
      for (const a of allocations(t)) {
        const kind = a.categoryId ? cats.get(a.categoryId)?.kind : a.amountCents < 0 ? 'expense' : 'income';
        if (kind !== 'expense') continue;
        if (mortgage && a.categoryId === 'housing.mortgage') continue;
        if (a.categoryId?.startsWith('taxes')) continue;
        total -= a.amountCents;
        count++;
      }
    }
    const days = diffDays(cov.start, cov.end) + 1;
    if (days >= 28 && total > 0) {
      const weekly = roundCents((total / days) * 7);
      streams.push({ id: 'living', name: 'Everyday spending (historical average)', direction: 'out', kind: 'living', amountCents: weekly, frequency: 'weekly', startDate: today,
        source: `Average of ${count} transactions from ${formatDate(cov.start)} to ${formatDate(cov.end)} (${days} days), excluding bills, loan repayments, transfers and one-offs already listed` });
    } else {
      warnings.push('Less than four weeks of spending history is available, so everyday spending is not included. Add it manually or import more history.');
    }
  } else {
    warnings.push('No spending history is available for the last six months, so everyday spending is not included.');
  }

  // Interest on savings is worked out from a rate, so interest deposits are not added on top of it.
  const assumesInterest = s.forecast.savingsInterestPercent > 0 && !forecastMortgage?.offsetIsCash;
  if (assumesInterest && interestStreams.size) {
    provenance.push(`Interest you receive (${streams.filter((x) => interestStreams.has(x.id)).map((x) => x.name).join(', ')}) is not listed separately: interest on savings is worked out at ${s.forecast.savingsInterestPercent}% a year on your cash.`);
    for (let i = streams.length - 1; i >= 0; i--) if (interestStreams.has(streams[i].id)) streams.splice(i, 1);
  }

  // Which income counts as spending money; the rest stays in savings or investments.
  const counts = (id: string, kind: IncomeChoice['kind']) => s.cashFlowIncome[id] ?? countsByDefault(kind);
  for (const x of streams) if (x.direction === 'in' && !counts(x.id, x.kind)) x.kept = true;
  const income: IncomeChoice[] = streams.filter((x) => x.direction === 'in').map((x) => ({
    id: x.id, name: x.name, kind: x.kind, amountCents: x.amountCents, frequency: x.frequency, source: x.source ?? '', counted: !x.kept, staysIn: x.fromInvestments ? 'investments' : 'savings',
  }));
  if (assumesInterest && startingCash > 0) {
    income.push({
      id: SAVINGS_INTEREST_ID, name: 'Interest on savings', kind: 'savings-interest', amountCents: roundCents((startingCash * s.forecast.savingsInterestPercent) / 100 / 12), frequency: 'monthly',
      source: `Assumed ${s.forecast.savingsInterestPercent}% a year on ${formatMoney(startingCash)} of cash`, counted: counts(SAVINGS_INTEREST_ID, 'savings-interest'), staysIn: 'savings',
    });
  }

  const deposits = listTermDeposits(ctx);
  const tds = deposits.deposits.filter((t) => t.status === 'active' && t.maturityDate >= today);
  if (deposits.accountsNeedingDetails.length) {
    warnings.push(`${deposits.accountsNeedingDetails.map((a) => a.name).join(', ')}: no maturity date yet, so not included. Add it on the Term deposits screen.`);
  }
  const brokerage = accounts.filter((a) => a.type === 'brokerage' && a.balance);
  for (const b of staleInvestmentBalances(ctx).filter((x) => x.type === 'brokerage')) warnings.push(`${b.message} The forecast starts from that figure.`);
  const planned = plannedWithdrawals(ctx);
  if (planned.onlySuper.length) provenance.push(`Withdrawals planned in ${planned.onlySuper.map((n) => `“${n}”`).join(', ')} are not included, because super is not part of this forecast.`);
  const assumptions: ForecastAssumptions = {
    startDate: today,
    months,
    startingCashCents: startingCash,
    startingCashAsOf: asOf,
    startingCashNote: missing.length ? `${missing.length} cash account(s) have no balance and count as $0.` : '',
    inflationPercent: s.forecast.inflationPercent,
    wageGrowthPercent: s.forecast.wageGrowthPercent,
    savingsInterestPercent: s.forecast.savingsInterestPercent,
    investmentReturnPercent: s.forecast.investmentReturnPercent,
    startingInvestmentsCents: brokerage.reduce((a, x) => a + x.balance!.balanceCents, 0),
    keepSavingsInterest: !counts(SAVINGS_INTEREST_ID, 'savings-interest'),
    streams,
    oneOffs: planned.oneOffs,
    termDeposits: tds.map((t) => ({ id: t.id, label: `${t.institution}${t.name ? ` ${t.name}` : ''}`, maturityDate: t.maturityDate, principalCents: t.principalCents, maturityValueCents: t.schedule.maturityValueCents })),
    mortgage: forecastMortgage,
    lowBalanceThresholdCents: s.forecast.lowBalanceThresholdCents,
  };
  return { assumptions, provenance, warnings, income };
}

/* ------------------------------ scenarios ------------------------------ */

function scenarioFromRow(r: Record<string, unknown>): Scenario & { createdAt: string; updatedAt: string } {
  return { id: String(r.id), name: String(r.name), description: str(r.description), changes: json<ScenarioChange[]>(r.changes, []), overrides: json(r.overrides, {}), createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}

export function listScenarios(ctx: Ctx) {
  const mortgage = listLoans(ctx).find((l) => l.kind === 'mortgage');
  return { scenarios: ctx.db.all('SELECT * FROM scenarios ORDER BY created_at').map(scenarioFromRow), templates: scenarioTemplates(ctx.today(), mortgage?.ratePercent ?? null) };
}

export function saveScenario(ctx: Ctx, s: Scenario): string {
  if (!s.name.trim()) throw new UserError('Give the scenario a name.');
  const id = s.id && !s.id.startsWith('tpl-') ? s.id : ctx.id();
  ctx.db.run(`INSERT INTO scenarios(id, name, description, changes, overrides, created_at, updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, changes=excluded.changes, overrides=excluded.overrides, updated_at=excluded.updated_at`,
    [id, s.name.trim(), s.description ?? null, JSON.stringify(s.changes), JSON.stringify(s.overrides ?? {}), ctx.now(), ctx.now()]);
  ctx.changed('scenarios');
  return id;
}

export function duplicateScenario(ctx: Ctx, id: string): string {
  const r = ctx.db.get('SELECT * FROM scenarios WHERE id = ?', [id]);
  if (!r) throw new UserError('That scenario no longer exists.');
  const s = scenarioFromRow(r);
  return saveScenario(ctx, { ...s, id: '', name: `${s.name} (copy)` });
}

export function deleteScenario(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM scenarios WHERE id = ?', [id]);
  ctx.changed('scenarios');
}

export function runScenarios(ctx: Ctx, base: ForecastAssumptions, scenarioIds: string[], extra: Scenario[] = []) {
  const stored = scenarioIds.map((id) => ctx.db.get('SELECT * FROM scenarios WHERE id = ?', [id])).filter(Boolean).map((r) => scenarioFromRow(r!));
  const all: Scenario[] = [{ id: 'base', name: 'Current path', changes: [] }, ...stored, ...extra];
  const results = all.map((scenario) => ({ scenario, result: runForecast(base, scenario) }));
  return { results, comparison: compareScenarios(results) };
}

/* ------------------------------ snapshots ------------------------------ */

export function saveSnapshot(ctx: Ctx, base: ForecastAssumptions, scenarioId: string | null, name: string) {
  const scenario = scenarioId ? scenarioFromRow(ctx.db.get('SELECT * FROM scenarios WHERE id = ?', [scenarioId]) ?? (() => { throw new UserError('That scenario no longer exists.'); })()) : { id: 'base', name: 'Current path', changes: [] };
  const result = runForecast(base, scenario);
  const summary = {
    endDate: result.endDate, endCashCents: result.end.cashCents, endNetPositionCents: result.end.netPositionCents, lowest: result.lowest,
    firstBelowZero: result.firstBelowZero, mortgagePayoffDate: result.mortgagePayoffDate, summary: result.summary, assumptionsText: result.assumptions,
    points: result.points.filter((_, i) => i % Math.max(1, Math.floor(result.points.length / 60)) === 0),
  };
  const id = ctx.id();
  ctx.db.run('INSERT INTO scenario_snapshots(id, scenario_id, name, created_at, assumptions, changes, summary) VALUES(?,?,?,?,?,?,?)',
    [id, scenarioId, name.trim() || `${scenario.name} — ${formatDate(ctx.today(), { long: true })}`, ctx.now(), JSON.stringify(base), JSON.stringify(scenario.changes), JSON.stringify(summary)]);
  ctx.changed('scenarios');
  return id;
}

export function listSnapshots(ctx: Ctx) {
  return ctx.db.all('SELECT * FROM scenario_snapshots ORDER BY created_at DESC').map((r) => ({
    id: String(r.id), scenarioId: str(r.scenario_id), name: String(r.name), createdAt: String(r.created_at),
    assumptions: json<ForecastAssumptions | null>(r.assumptions, null), changes: json<ScenarioChange[]>(r.changes, []),
    summary: json<{ endDate: ISODate; endCashCents: Cents; endNetPositionCents: Cents; lowest: { date: ISODate; cashCents: Cents }; firstBelowZero: ISODate | null; mortgagePayoffDate: ISODate | null; summary: string; assumptionsText: string[]; points: { date: ISODate; cashCents: Cents }[] } | null>(r.summary, null),
  }));
}

export function deleteSnapshot(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM scenario_snapshots WHERE id = ?', [id]);
  ctx.changed('scenarios');
}

/** What changed between two snapshots: assumptions side by side and outcomes. */
export function compareSnapshots(ctx: Ctx, aId: string, bId: string) {
  const list = listSnapshots(ctx);
  const a = list.find((x) => x.id === aId);
  const b = list.find((x) => x.id === bId);
  if (!a || !b || !a.summary || !b.summary || !a.assumptions || !b.assumptions) throw new UserError('Choose two saved snapshots.');
  const diffs: { label: string; a: string; b: string }[] = [];
  const cmp = (label: string, x: unknown, y: unknown) => {
    if (JSON.stringify(x) !== JSON.stringify(y)) diffs.push({ label, a: String(x), b: String(y) });
  };
  cmp('Starting cash', formatMoney(a.assumptions.startingCashCents), formatMoney(b.assumptions.startingCashCents));
  cmp('Inflation', `${a.assumptions.inflationPercent}%`, `${b.assumptions.inflationPercent}%`);
  cmp('Wage growth', `${a.assumptions.wageGrowthPercent}%`, `${b.assumptions.wageGrowthPercent}%`);
  cmp('Savings interest', `${a.assumptions.savingsInterestPercent}%`, `${b.assumptions.savingsInterestPercent}%`);
  cmp('Investment return', `${a.assumptions.investmentReturnPercent}%`, `${b.assumptions.investmentReturnPercent}%`);
  cmp('Forecast length', `${a.assumptions.months} months`, `${b.assumptions.months} months`);
  const streamText = (s: ForecastAssumptions) => s.streams.map((x) => `${x.name} ${formatMoney(x.amountCents)} ${x.frequency}${x.kept ? ' (kept)' : ''}`).sort().join('; ');
  cmp('Income and spending items', streamText(a.assumptions), streamText(b.assumptions));
  const oneOffText = (s: ForecastAssumptions) => (s.oneOffs ?? []).map((x) => `${x.label} ${formatMoney(x.amountCents)} on ${formatDate(x.date)}`).join('; ') || 'None';
  cmp('Planned one-off amounts', oneOffText(a.assumptions), oneOffText(b.assumptions));
  cmp('Scenario changes', a.changes.length, b.changes.length);
  return {
    a, b, assumptionDifferences: diffs,
    outcome: [
      { label: 'Cash at end', a: a.summary.endCashCents, b: b.summary.endCashCents },
      { label: 'Net position at end', a: a.summary.endNetPositionCents, b: b.summary.endNetPositionCents },
      { label: 'Lowest cash', a: a.summary.lowest.cashCents, b: b.summary.lowest.cashCents },
    ],
  };
}

/* ------------------------------ cash-flow calendar ------------------------------ */

export function cashflowCalendar(ctx: Ctx, days = 90, base?: ForecastAssumptions) {
  const built = base ? { assumptions: base, provenance: [], warnings: [], income: [] } : buildAssumptions(ctx, Math.ceil(days / 30) + 1);
  const a = { ...built.assumptions, months: Math.ceil(days / 30) + 1 };
  const r = runForecast(a);
  const end = addDays(a.startDate, days);
  const events = r.events.filter((e) => e.date <= end);
  const lowWithin = events.reduce<{ date: ISODate; cashCents: Cents } | null>((low, e) => (!low || e.cashAfterCents < low.cashCents ? { date: e.date, cashCents: e.cashAfterCents } : low), null);
  const belowThreshold = events.filter((e) => e.cashAfterCents < a.lowBalanceThresholdCents);
  return {
    startDate: a.startDate,
    endDate: end,
    startingCashCents: a.startingCashCents,
    startingCashAsOf: a.startingCashAsOf,
    events,
    daily: r.points.filter((p) => p.date <= end),
    lowest: lowWithin,
    thresholdCents: a.lowBalanceThresholdCents,
    firstBelowThreshold: belowThreshold[0]?.date ?? null,
    sentence: lowWithin
      ? `Based on currently scheduled items, projected cash balance falls to approximately ${formatMoney(lowWithin.cashCents, { wholeDollars: true })} on ${formatDate(lowWithin.date)}. This is a forecast.`
      : 'No scheduled items in this period.',
    warnings: built.warnings,
    provenance: built.provenance,
    income: built.income,
  };
}
