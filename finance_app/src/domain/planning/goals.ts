import { ISODate, addDays, addMonths, diffDays, formatDate, maxDate, minDate } from '../dates';
import { Cents, formatMoney, roundCents } from '../money';
import { Frequency, PERIODS_PER_YEAR, PER_LABEL } from '../periods';
import { nthOccurrence } from '../schedule';
import { INVESTMENT_TYPES, type AccountType } from '../accounts';
import { equivalentPeriodicRate } from './compound';

export type GoalType = 'emergency-fund' | 'property' | 'land' | 'holiday' | 'vehicle' | 'renovation' | 'retirement' | 'custom';

export const GOAL_TYPE_LABEL: Record<GoalType, string> = {
  'emergency-fund': 'Emergency fund',
  property: 'Property',
  land: 'Land',
  holiday: 'Holiday',
  vehicle: 'Vehicle',
  renovation: 'Renovation',
  retirement: 'Retirement',
  custom: 'Custom goal',
};

export interface Goal {
  id: string;
  name: string;
  type: GoalType;
  targetCents: Cents;
  currentCents: Cents;
  targetDate?: ISODate | null;
  contributionCents: Cents;
  contributionFrequency: Frequency;
  /** The expected interest or return on the saved amount (% p.a., compounded monthly). */
  annualRatePercent: number;
  /** Conservative and optimistic returns. Blank follows the expected one (see goalRates). */
  lowRatePercent?: number | null;
  highRatePercent?: number | null;
  /** Yearly increase in the regular contribution, e.g. for expected pay rises (%). */
  contributionIncreasePercent?: number;
  oneOffs?: GoalOneOff[];
  /** The target is in today's prices, so the amount needed rises with inflation. */
  targetInTodaysDollars?: boolean;
  /** Share of the balance taken as income each year once reached (%). Blank follows the goal's type; 0 shows none. */
  incomeRatePercent?: number | null;
}

/** Money added to a goal once, or taken out of it (negative). */
export interface GoalOneOff {
  date: ISODate;
  amountCents: Cents;
  label?: string;
  /** A withdrawal that sells investments instead of using cash, for the forecast. */
  fromInvestments?: boolean;
}

export interface GoalProjection {
  remainingCents: Cents;
  progress: number;
  projectedDate: ISODate | null;
  periodsNeeded: number | null;
  contributionsToTargetCents: Cents;
  interestToTargetCents: Cents;
  requiredContributionCents: Cents | null;
  reachesTargetByDate: boolean | null;
  /** A withdrawal after the target is reached that takes the balance below it again. */
  dropsBelow: { date: ISODate; label: string; backOn: ISODate | null } | null;
  /** Withdrawals that are more than the projected balance on their date. */
  shortfalls: { date: ISODate; label: string; shortByCents: Cents }[];
  explanation: string;
}

/** Accounts people usually save towards something in. */
export const GOAL_ACCOUNT_TYPES: AccountType[] = ['savings', 'high-interest-savings'];

/** Open savings accounts that no goal covers yet. */
export function savingsAccountsWithoutGoal<A extends { id: string; type: AccountType; status: string }>(accounts: A[], goals: { accountIds: string[] }[]): A[] {
  return accounts.filter((a) => GOAL_ACCOUNT_TYPES.includes(a.type) && a.status === 'active' && !goals.some((g) => g.accountIds.includes(a.id)));
}

export interface GoalAccount {
  name: string;
  type?: AccountType;
  interestRate: number | null;
  balance: { balanceCents: Cents } | null;
}

/**
 * The name and assumed interest a goal's accounts suggest: the first account's name, and their
 * rates averaged by balance. Investments and super have no interest rate, so they use the forecast's
 * investment return. With any other rate unknown there is no average to give, so it is 0.
 */
export function goalFieldsFromAccounts(accounts: GoalAccount[], investmentReturnPercent: number | null = null): { name: string; annualRatePercent: number } {
  const name = accounts[0]?.name ?? '';
  const rateOf = (a: GoalAccount) => a.interestRate ?? (a.type && INVESTMENT_TYPES.includes(a.type) ? investmentReturnPercent : null);
  if (!accounts.length || accounts.some((a) => rateOf(a) === null)) return { name, annualRatePercent: 0 };
  const weight = (a: GoalAccount) => Math.max(0, a.balance?.balanceCents ?? 0);
  const total = accounts.reduce((sum, a) => sum + weight(a), 0);
  const rate = total > 0
    ? accounts.reduce((sum, a) => sum + rateOf(a)! * weight(a), 0) / total
    : accounts.reduce((sum, a) => sum + rateOf(a)!, 0) / accounts.length;
  return { name, annualRatePercent: Math.round(rate * 100) / 100 };
}

/** Fills a new goal from its accounts. Anything typed is kept: only blanks and earlier suggestions change. */
export function fillGoalFromAccounts<T extends { name: string; annualRatePercent: number }>(form: T, next: GoalAccount[], previous: GoalAccount[], investmentReturnPercent: number | null = null): T {
  const from = goalFieldsFromAccounts(next, investmentReturnPercent);
  const before = goalFieldsFromAccounts(previous, investmentReturnPercent);
  return {
    ...form,
    name: !form.name.trim() || form.name === before.name ? from.name : form.name,
    annualRatePercent: !form.annualRatePercent || form.annualRatePercent === before.annualRatePercent ? from.annualRatePercent : form.annualRatePercent,
  };
}

/* ------------------------------ projection ------------------------------ */

/** How far below and above the expected return the other two cases sit until they are set. */
export const RETURN_SPREAD = 2;
/** Yearly income as a share of the balance, for a retirement goal that has not set its own. */
export const DEFAULT_INCOME_RATE = 4;

export interface GoalRates { conservative: number; expected: number; optimistic: number }

/** The three yearly returns. Any not chosen follow the expected one; at 0% (money simply put aside) all three are 0%. */
export function goalRates(g: Pick<Goal, 'annualRatePercent' | 'lowRatePercent' | 'highRatePercent'>): GoalRates {
  const expected = g.annualRatePercent;
  const around = (by: number) => (expected === 0 ? 0 : Math.round((expected + by) * 100) / 100);
  return {
    conservative: g.lowRatePercent ?? (expected > 0 ? Math.max(0, around(-RETURN_SPREAD)) : around(-RETURN_SPREAD)),
    expected,
    optimistic: g.highRatePercent ?? around(RETURN_SPREAD),
  };
}

/** The share of the balance taken as income each year once the goal is reached; 0 when income is not shown. */
export function goalIncomeRate(g: Pick<Goal, 'type' | 'incomeRatePercent'>): number {
  return g.incomeRatePercent ?? (g.type === 'retirement' ? DEFAULT_INCOME_RATE : 0);
}

/** What prices are multiplied by between two dates at a yearly inflation rate. */
export function inflationFactor(from: ISODate, to: ISODate, inflationPercent: number): number {
  return Math.pow(1 + inflationPercent / 100, Math.max(0, diffDays(from, to)) / 365.25);
}

export interface GoalOptions {
  /** Yearly inflation, for targets in today's dollars and for purchasing power. */
  inflationPercent?: number;
}

const MAX_YEARS = 100;

interface WalkOptions {
  ratePercent: number;
  inflationPercent: number;
  contributionCents?: Cents;
  startCents?: Cents;
  /** Leave one-off withdrawals out, to compare with and without them. */
  skipWithdrawals?: boolean;
  /** Let the balance go below zero instead of stopping a withdrawal at what is there. */
  unlimited?: boolean;
  /** Extra dates to stop at. Interest builds daily, so stopping does not change the balance. */
  dates?: ISODate[];
  until?: ISODate;
  /** Called on every date something happens, before and after any withdrawal. Return true to stop. */
  visit: (s: WalkState) => boolean | void;
}

interface WalkState {
  date: ISODate;
  stage: 'before-withdrawals' | 'end';
  balance: number;
  /** Contributions made so far, regular and one-off. */
  contributed: number;
  interest: number;
  withdrawn: number;
  payments: number;
  /** What was taken out on this date, and any part of it the balance could not cover. */
  out: { label: string; cents: Cents; shortBy: number }[];
}

/**
 * Steps through a goal one date at a time. Interest builds up daily, so money taken out part-way
 * through a contribution period stops earning on the day it leaves. The yearly contribution
 * increase applies after each full year of payments, as in the compound calculator.
 */
function walk(g: Goal, today: ISODate, o: WalkOptions): void {
  const f = g.contributionFrequency;
  const perYear = PERIODS_PER_YEAR[f];
  const i = equivalentPeriodicRate(o.ratePercent, 'monthly', f);
  const regular = o.contributionCents ?? g.contributionCents;
  const rise = 1 + (g.contributionIncreasePercent ?? 0) / 100;
  const oneOffs = [...(g.oneOffs ?? [])].filter((x) => x.date >= today && x.amountCents !== 0).sort((a, b) => a.date.localeCompare(b.date));
  const stops = [...new Set(o.dates ?? [])].filter((d) => d >= today).sort();
  const until = o.until ?? addMonths(today, MAX_YEARS * 12);

  let periodStart = today;
  let p = 1;
  let periodEnd = nthOccurrence({ frequency: f, anchor: today }, p);
  let at = today;
  let k = 0;
  let s = 0;
  const state: WalkState = { date: today, stage: 'end', balance: o.startCents ?? g.currentCents, contributed: 0, interest: 0, withdrawn: 0, payments: 0, out: [] };
  for (;;) {
    let date = periodEnd;
    if (k < oneOffs.length && oneOffs[k].date < date) date = oneOffs[k].date;
    if (s < stops.length && stops[s] < date) date = stops[s];
    if (date > until) return;

    if (i !== 0 && date > at) {
      const share = diffDays(at, date) / diffDays(periodStart, periodEnd);
      const earned = state.balance * (share === 1 ? i : Math.pow(1 + i, share) - 1);
      state.balance += earned;
      state.interest += earned;
    }
    at = date;
    state.date = date;
    state.out = [];
    if (date === periodEnd) {
      const pay = regular * (rise === 1 ? 1 : Math.pow(rise, Math.floor((p - 1) / perYear)));
      state.balance += pay;
      state.contributed += pay;
      state.payments = p;
      periodStart = periodEnd;
      periodEnd = nthOccurrence({ frequency: f, anchor: today }, ++p);
    }
    const leaving: GoalOneOff[] = [];
    for (; k < oneOffs.length && oneOffs[k].date === date; k++) {
      if (oneOffs[k].amountCents < 0) { leaving.push(oneOffs[k]); continue; }
      state.balance += oneOffs[k].amountCents;
      state.contributed += oneOffs[k].amountCents;
    }
    while (s < stops.length && stops[s] <= date) s++;
    if (leaving.length && !o.skipWithdrawals) {
      state.stage = 'before-withdrawals';
      if (o.visit(state)) return;
      for (const x of leaving) {
        const wanted = -x.amountCents;
        const taken = o.unlimited ? wanted : Math.min(wanted, Math.max(0, state.balance));
        state.balance -= taken;
        state.withdrawn += taken;
        state.out.push({ label: oneOffLabel(x), cents: wanted, shortBy: wanted - taken });
      }
    }
    state.stage = 'end';
    if (o.visit(state)) return;
  }
}

export function oneOffLabel(o: Pick<GoalOneOff, 'label' | 'amountCents'>): string {
  return o.label?.trim() || (o.amountCents < 0 ? 'Withdrawal' : 'One-off contribution');
}

/** The target on a date: the amount entered, raised by inflation when it is in today's dollars. */
export function targetOn(g: Goal, today: ISODate, date: ISODate, inflationPercent: number): number {
  return g.targetInTodaysDollars ? g.targetCents * inflationFactor(today, date, inflationPercent) : g.targetCents;
}

interface Reach {
  date: ISODate | null;
  payments: number | null;
  contributed: number;
  interest: number;
  /** A later withdrawal that takes the balance back below the target, and when it is made up again. */
  drop: { date: ISODate; label: string; backOn: ISODate | null } | null;
  shortfalls: { date: ISODate; label: string; shortByCents: Cents }[];
}

function reach(g: Goal, today: ISODate, ratePercent: number, inflationPercent: number, skipWithdrawals = false): Reach {
  const r: Reach = { date: null, payments: null, contributed: 0, interest: 0, drop: null, shortfalls: [] };
  const target = (d: ISODate) => targetOn(g, today, d, inflationPercent);
  const last = skipWithdrawals ? '' : (g.oneOffs ?? []).filter((o) => o.amountCents < 0 && o.date >= today).map((o) => o.date).sort().pop() ?? '';
  const got = (s: WalkState) => Object.assign(r, { date: s.date, payments: s.payments, contributed: s.contributed, interest: s.interest });
  if (g.currentCents >= g.targetCents) Object.assign(r, { date: today, payments: 0 });
  if (r.date && !last) return r;
  walk(g, today, {
    ratePercent, inflationPercent, skipWithdrawals, dates: g.targetDate ? [g.targetDate] : [],
    visit: (s) => {
      const enough = s.balance >= target(s.date);
      for (const x of s.stage === 'end' ? s.out : []) if (x.shortBy >= 1) r.shortfalls.push({ date: s.date, label: x.label, shortByCents: roundCents(x.shortBy) });
      if (!r.date) {
        // The totals are fixed at this moment; the walk goes on only to see what later withdrawals do.
        if (enough) got(s);
      } else if (s.stage === 'end' && s.out.length && !enough && !r.drop) {
        r.drop = { date: s.date, label: s.out.map((x) => x.label).join(' and '), backOn: null };
      } else if (r.drop && enough && s.stage === 'end') {
        r.drop.backOn ??= s.date;
      } else if (r.drop && r.drop.backOn && !enough && s.out.length) {
        r.drop.backOn = null;
      }
      return !!r.date && s.stage === 'end' && s.date >= last && (!r.drop || !!r.drop.backOn);
    },
  });
  return r;
}

/** The balance on a date, at the end of that day. */
function balanceOn(g: Goal, today: ISODate, date: ISODate, o: Omit<WalkOptions, 'visit' | 'dates' | 'until'>): { balance: number; withdrawn: number } {
  let out = { balance: o.startCents ?? g.currentCents, withdrawn: 0 };
  if (date < today) return out;
  walk(g, today, { ...o, dates: [date], until: date, visit: (s) => { if (s.stage === 'end') out = { balance: s.balance, withdrawn: s.withdrawn }; } });
  return out;
}

/**
 * Projects when a goal would be reached with the entered contributions and assumed return,
 * and what regular contribution would reach it by the target date. Arithmetic only.
 */
export function projectGoal(g: Goal, today: ISODate, opts: GoalOptions = {}): GoalProjection {
  const inflation = opts.inflationPercent ?? 0;
  const remaining = Math.max(0, g.targetCents - g.currentCents);
  const progress = g.targetCents > 0 ? Math.min(1, g.currentCents / g.targetCents) : 1;
  const r = reach(g, today, g.annualRatePercent, inflation);

  let required: Cents | null = null;
  let byDate: boolean | null = null;
  if (g.targetDate && g.targetDate > today) {
    // The balance on the target date rises in a straight line with the contribution, so two runs give the answer.
    const rate = { ratePercent: g.annualRatePercent, inflationPercent: inflation, unlimited: true };
    const without = balanceOn(g, today, g.targetDate, { ...rate, contributionCents: 0 }).balance;
    const perCent = balanceOn({ ...g, oneOffs: [] }, today, g.targetDate, { ...rate, contributionCents: 1, startCents: 0 }).balance || 1;
    const shortfall = targetOn(g, today, g.targetDate, inflation) - without;
    // Ignore a difference too small to be a real cent, so exact divisions are not rounded up.
    required = shortfall <= 0 ? 0 : Math.ceil(shortfall / perCent - 1e-6);
    byDate = r.date !== null && r.date <= g.targetDate && !(r.drop && r.drop.date <= g.targetDate && (!r.drop.backOn || r.drop.backOn > g.targetDate));
  }

  const per = PER_LABEL[g.contributionFrequency];
  const rise = g.contributionIncreasePercent ? `, increasing ${g.contributionIncreasePercent}% a year,` : '';
  const target = r.date ? targetOn(g, today, r.date, inflation) : g.targetCents;
  const worth = g.targetInTodaysDollars && inflation ? ` (${formatMoney(g.targetCents)} in today's dollars, with ${inflation}% inflation)` : '';
  let explanation: string;
  if (remaining === 0) explanation = 'The target amount has been reached.';
  else if (!r.date) explanation = `With ${formatMoney(g.contributionCents)} ${per}${rise} and ${g.annualRatePercent}% assumed interest, the target is not reached within ${MAX_YEARS} years.`;
  else explanation = `With ${formatMoney(g.contributionCents)} ${per}${rise} and ${g.annualRatePercent}% assumed interest (compounded monthly), the balance would reach ${formatMoney(roundCents(target))}${worth} around ${formatDate(r.date)}, after ${r.payments} contributions.`;
  if (r.drop) explanation += ` ${r.drop.label} on ${formatDate(r.drop.date)} takes it below the target again${r.drop.backOn ? ` until around ${formatDate(r.drop.backOn)}` : ''}.`;
  if (required !== null && g.targetDate) explanation += ` Reaching it by ${formatDate(g.targetDate)} would take about ${formatMoney(required)} ${per} under the same assumptions${rise ? ', with the same yearly increase' : ''}.`;

  return {
    remainingCents: remaining,
    progress,
    projectedDate: r.date,
    periodsNeeded: r.payments,
    contributionsToTargetCents: roundCents(r.contributed),
    interestToTargetCents: roundCents(r.interest),
    requiredContributionCents: required,
    reachesTargetByDate: byDate,
    dropsBelow: r.drop,
    shortfalls: r.shortfalls,
    explanation,
  };
}

/* ------------------------------ the three cases ------------------------------ */

export interface GoalAmount {
  cents: Cents;
  /** The same amount in today's prices. */
  todayCents: Cents;
}

export interface GoalCase {
  key: keyof GoalRates;
  label: string;
  ratePercent: number;
  projectedDate: ISODate | null;
  dropsBelow: Reach['drop'];
  /** The projected balance on the target date, if there is one ahead. */
  onTargetDate: GoalAmount | null;
  /** The target on the day it is reached, and the yearly income it would give. */
  target: GoalAmount | null;
  yearlyIncome: GoalAmount | null;
  points: { date: ISODate; balanceCents: Cents }[];
}

export interface WithdrawalEffect {
  /** The date the two balances are compared on. */
  date: ISODate;
  withdrawnCents: Cents;
  withCents: Cents;
  withoutCents: Cents;
  /** Growth the withdrawn money would have earned by then. */
  growthLostCents: Cents;
  reachedWithout: ISODate | null;
}

export interface GoalOutlook {
  cases: GoalCase[];
  /** False when the three returns are the same, so there is only one projection to show. */
  hasRange: boolean;
  incomeRatePercent: number;
  inflationPercent: number;
  withdrawals: { date: ISODate; label: string; amountCents: Cents }[];
  /** What the planned withdrawals do to the expected projection. */
  effect: WithdrawalEffect | null;
  /** The target on each charted date. It rises when it is in today's dollars. */
  targetPoints: { date: ISODate; balanceCents: Cents }[];
}

const CASE_LABEL: Record<keyof GoalRates, string> = { conservative: 'Conservative', expected: 'Expected', optimistic: 'Optimistic' };

/** Conservative, expected and optimistic projections, in future and today's dollars, and the effect of planned withdrawals. */
export function goalOutlook(g: Goal, today: ISODate, opts: GoalOptions = {}): GoalOutlook {
  const inflation = opts.inflationPercent ?? 0;
  const rates = goalRates(g);
  const incomeRate = goalIncomeRate(g);
  const withdrawals = (g.oneOffs ?? []).filter((o) => o.amountCents < 0 && o.date >= today).sort((a, b) => a.date.localeCompare(b.date))
    .map((o) => ({ date: o.date, label: oneOffLabel(o), amountCents: -o.amountCents }));
  const amount = (cents: number, date: ISODate): GoalAmount => ({ cents: roundCents(cents), todayCents: roundCents(cents / inflationFactor(today, date, inflation)) });
  const targetDate = g.targetDate && g.targetDate > today ? g.targetDate : null;
  const keys = Object.keys(rates) as (keyof GoalRates)[];
  const reached = Object.fromEntries(keys.map((key) => [key, reach(g, today, rates[key], inflation)])) as Record<keyof GoalRates, Reach>;

  // Chart far enough to show the target date, the expected result and what happens after the last withdrawal.
  const last = withdrawals[withdrawals.length - 1]?.date;
  const wanted = [targetDate, reached.expected.date, reached.expected.drop?.backOn, last && addMonths(last, 24), addMonths(today, targetDate || reached.expected.date ? 12 : 120)].filter((d): d is ISODate => !!d).sort().pop()!;
  const horizon = minDate(wanted, maxDate(addMonths(today, 480), targetDate ?? today));
  const months = Math.max(12, Math.ceil(diffDays(today, horizon) / 30.44));
  const step = Math.max(1, Math.ceil(months / 80));
  const dates = [today];
  for (let m = step; addMonths(today, m) < horizon; m += step) dates.push(addMonths(today, m));
  dates.push(horizon);
  // The day before and the day of each withdrawal, so the chart shows a drop instead of a slope.
  for (const w of withdrawals) if (w.date <= horizon) dates.push(...[addDays(w.date, -1), w.date].filter((d) => d >= today));
  const chart = [...new Set(dates)].sort();

  const cases = keys.map((key): GoalCase => {
    const ratePercent = rates[key];
    const r = reached[key];
    const seen = new Map<ISODate, number>([[today, g.currentCents]]);
    walk(g, today, { ratePercent, inflationPercent: inflation, dates: targetDate ? [...chart, targetDate] : chart, until: maxDate(horizon, targetDate ?? today), visit: (s) => { if (s.stage === 'end') seen.set(s.date, s.balance); } });
    const target = r.date ? amount(targetOn(g, today, r.date, inflation), r.date) : null;
    return {
      key, label: CASE_LABEL[key], ratePercent, projectedDate: r.date, dropsBelow: r.drop,
      onTargetDate: targetDate ? amount(seen.get(targetDate)!, targetDate) : null,
      target,
      yearlyIncome: target && incomeRate > 0 ? { cents: roundCents((target.cents * incomeRate) / 100), todayCents: roundCents((target.todayCents * incomeRate) / 100) } : null,
      points: chart.map((date) => ({ date, balanceCents: roundCents(seen.get(date)!) })),
    };
  });

  let effect: WithdrawalEffect | null = null;
  if (withdrawals.length) {
    const date = targetDate && withdrawals[0].date <= targetDate ? targetDate : horizon;
    const rate = { ratePercent: rates.expected, inflationPercent: inflation };
    const kept = balanceOn(g, today, date, { ...rate, skipWithdrawals: true });
    const after = balanceOn(g, today, date, rate);
    const [withoutCents, withCents, withdrawnCents] = [roundCents(kept.balance), roundCents(after.balance), roundCents(after.withdrawn)];
    effect = { date, withdrawnCents, withCents, withoutCents, growthLostCents: withoutCents - withCents - withdrawnCents, reachedWithout: reach(g, today, rates.expected, inflation, true).date };
  }

  return {
    cases,
    hasRange: new Set(Object.values(rates)).size > 1,
    incomeRatePercent: incomeRate,
    inflationPercent: inflation,
    withdrawals,
    effect,
    targetPoints: chart.map((date) => ({ date, balanceCents: roundCents(targetOn(g, today, date, inflation)) })),
  };
}
