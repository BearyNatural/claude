import type { z } from 'zod';
import { formatMoney } from '../domain/money';

/**
 * Plain-language versions of the input checks in api.ts. The checks themselves are written for the
 * computer ("Too small: expected string to have >=1 characters"); this says which box to look at
 * and what it needs.
 */

type Issue = z.core.$ZodIssue;

const TRY_AGAIN = 'Something on this screen didn’t come through properly, so nothing was changed. Close it, open it again and have another go.';

/**
 * What the forms call each value a person types in. Anything that is in neither this list nor the
 * next one is filled in by the app itself, so naming it would only confuse.
 */
const LABEL: Record<string, string> = {
  name: 'name', description: 'description', payee: 'payee', institution: 'institution', bsb: 'BSB', number: 'account number', interestDestination: 'account the interest goes to',
  amountCents: 'amount', date: 'date', startDate: 'start date', endDate: 'end date', targetDate: 'target date', maturityDate: 'maturity date', paymentDate: 'payment date', paidOn: 'day it was paid for', firstRepaymentDate: 'first repayment date',
  periodStart: 'start of the pay period', periodEnd: 'end of the pay period',
  employer: 'employer’s name', payDate: 'pay date', paygCents: 'tax withheld', grossCents: 'gross pay', netCents: 'net pay', deductionsCents: 'after-tax deductions',
  allowancesCents: 'allowances', employerSuperCents: 'employer super', salarySacrificeCents: 'salary sacrifice', taxableCents: 'taxable pay',
  taxedUpfrontReductionCents: 'amount at D', taxedUpfrontCents: 'amount at E', deferralCents: 'amount at F', tfnWithheldCents: 'amount at C',
  annualRatePercent: 'yearly rate', ratePercent: 'interest rate', interestRate: 'interest rate', highRatePercent: 'optimistic return', lowRatePercent: 'conservative return',
  incomeRatePercent: 'yearly income percentage', returnPercent: 'return', investmentReturnPercent: 'investment return', savingsInterestPercent: 'interest on cash savings',
  inflationPercent: 'inflation rate', wageGrowthPercent: 'wage growth', growthPercent: 'yearly growth', contributionIncreasePercent: 'yearly contribution rise',
  contributionGrowthPercent: 'yearly contribution rise', contributionsTaxPercent: 'contributions tax', increasePercent: 'increase', percentChange: 'change', businessPercent: 'business share',
  contributionCents: 'regular contribution', currentCents: 'amount saved so far', savedCents: 'amount already set aside', targetCents: 'target amount',
  principalCents: 'principal', balanceCents: 'balance', openingCents: 'opening balance', closingCents: 'closing balance', creditLimitCents: 'credit limit',
  repaymentCents: 'repayment', monthlyPaymentCents: 'total monthly payment', extraMonthlyCents: 'extra amount each month', extraRepaymentCents: 'extra repayment', offsetCents: 'offset balance',
  monthlyChangeCents: 'monthly change', offsetMonthlyChangeCents: 'monthly change in the offset balance', maturityValueCents: 'maturity value', newAmountCents: 'new amount',
  remainingTermMonths: 'remaining term in months', months: 'number of months', years: 'number of years', days: 'number of days', reminderDays: 'number of days for the reminder',
  unitPriceCents: 'price per unit', quantity: 'number of units', brokerageCents: 'brokerage', gstCents: 'GST', cashCents: 'cash received', basisCents: 'cost base',
  frankedCents: 'franked amount', unfrankedCents: 'unfranked amount', frankingCreditsCents: 'franking credit', withholdingCents: 'tax withheld',
  annualConcessionalCents: 'before-tax contributions per year', annualNonConcessionalCents: 'after-tax contributions per year', annualFeesCents: 'yearly fees',
  startingBalanceCents: 'starting balance', startingCashCents: 'starting cash', startingInvestmentsCents: 'starting investments', lowBalanceThresholdCents: 'low-balance marker',
  amountMinCents: 'lowest amount', amountMaxCents: 'highest amount', roundToCents: 'amount to round up to',
  start: 'start date', end: 'end date', from: 'start date', to: 'end date', asOf: 'date', startingCashAsOf: 'date for the starting cash', anchor: 'date', today: 'date',
  dueDate: 'due date', nextDue: 'next due date', nextExpected: 'next date', lastSeen: 'last date', basisStart: 'start date', basisEnd: 'end date',
  password: 'password', secret: 'password', clientId: 'client ID', clientSecret: 'client secret', abn: 'ABN', key: 'key', url: 'web address',
  pattern: 'words to look for', search: 'search words', text: 'text', tags: 'tags', note: 'note', notes: 'notes', label: 'name', code: 'code', saveProfileName: 'profile name',
  cleanDescription: 'description', matchText: 'words to look for', firstDataRow: 'first row of transactions', headerRow: 'heading row',
};

/** Things picked from a list rather than typed. */
const PICK: Record<string, string> = {
  accountId: 'an account', linkedAccountId: 'an account', offsetAccountId: 'an offset account', accountIds: 'the accounts', categoryId: 'a category', parentId: 'a main category', securityId: 'an investment',
  scenarioId: 'a scenario', budgetId: 'a budget', fy: 'a financial year', quarter: 'a quarter', ids: 'at least one item',
  frequency: 'how often', contributionFrequency: 'how often', repaymentFrequency: 'how often', interestFrequency: 'when interest is paid', interestHandling: 'what happens to the interest', compounding: 'how often interest is added',
  repeat: 'how often it repeats', kind: 'what kind it is', type: 'what type it is', direction: 'money in or money out', status: 'a status', format: 'a file type', dateFormat: 'a date format',
  gstClass: 'a GST type', taxClass: 'a tax type', incomeType: 'an income type', businessUse: 'personal or business', nature: 'what kind of expense it is', matchType: 'how to match', field: 'what to match', order: 'an order', sort: 'an order',
  method: 'a method', mode: 'an option', timing: 'an option', level: 'how much detail to show',
};

/** Boxes that hold a date, going by their name. */
const isDate = (key: string) => /(Date|Start|End)$|^(date|start|end|from|to|asOf|startingCashAsOf|anchor|today|paidOn|nextDue|nextExpected|lastSeen)$/.test(key);

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<PropertyKey, unknown>)[k] : undefined), input);
}

const isBlank = (v: unknown) => v === undefined || v === null || v === '' || Number.isNaN(v);

/** What the check found, in words, or null when it isn't about something the person entered. */
function describe(issue: Issue, input: unknown): string | null {
  const key = issue.path.filter((p): p is string => typeof p === 'string').at(-1);
  if (!key) return null;
  const value = valueAt(input, issue.path);
  if (PICK[key]) return issue.code === 'too_big' && issue.origin === 'array' ? 'That’s too many at once. Choose fewer and try again.' : `Choose ${PICK[key]}.`;
  const label = LABEL[key];
  if (!label) return null;
  const cap = `The ${label}`;
  const amount = (n: number | bigint) => (/Cents$/.test(key) ? formatMoney(Number(n)).replace(/\.00$/, '') : /Percent$|^interestRate$/.test(key) ? `${n}%` : Number(n).toLocaleString('en-AU'));

  if (issue.code === 'too_big') {
    if (issue.origin === 'string') return `Shorten the ${label} to ${Number(issue.maximum).toLocaleString('en-AU')} characters or fewer.`;
    if (issue.origin === 'array') return 'That’s too many at once. Choose fewer and try again.';
    return Number(issue.maximum) >= Number.MAX_SAFE_INTEGER ? `${cap} can’t be that large.` : `${cap} can’t be more than ${amount(issue.maximum)}.`;
  }
  if (issue.code === 'too_small' && !isBlank(value)) {
    if (issue.origin === 'string') return `${cap} must have at least ${issue.minimum} characters.`;
    if (issue.origin === 'array') return 'Choose at least one item.';
    if (issue.inclusive) return `${cap} can’t be less than ${amount(issue.minimum)}.`;
    return `${value === 0 ? `Enter the ${label}. It` : cap} must be more than ${amount(issue.minimum)}.`;
  }
  if (isBlank(value)) return `Enter the ${label}.`;
  if (isDate(key)) return `${cap} isn’t a date Geranium can read. Enter it again.`;
  if (issue.code === 'invalid_type' && issue.expected === 'int' && typeof value === 'number') return /Cents$/.test(key) ? `Enter the ${label} in dollars and whole cents.` : `${cap} must be a whole number.`;
  if (issue.code === 'invalid_type' && /number|int/.test(issue.expected)) return `Enter the ${label} as a number.`;
  if (issue.code === 'invalid_type') return null;
  return `Check the ${label}. Geranium can’t use what was entered.`;
}

/** One message for everything wrong with what was entered (the first three things, in order). */
export function inputErrorMessage(issues: readonly Issue[], input: unknown): string {
  const boxes = new Set<string>();
  const found = new Set<string>();
  for (const issue of issues) {
    const box = issue.path.join('.');
    if (boxes.has(box)) continue; // one message for each box
    boxes.add(box);
    const m = describe(issue, input);
    if (m) found.add(m);
    if (found.size === 3) break;
  }
  return found.size ? [...found].join(' ') : TRY_AGAIN;
}
