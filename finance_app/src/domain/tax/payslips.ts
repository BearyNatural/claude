import { readableEntityName } from '../abn';
import { cleanDescription } from '../categorise/clean';
import { ISODate, diffDays, fyRange, formatDate } from '../dates';
import { formatAbn } from '../import/payslip';
import { Cents, formatMoney } from '../money';

/**
 * Payslips hold the gross/taxable figures and tax withheld that a bank deposit (net pay)
 * cannot show. A deposit is linked to its payslip rather than treated as taxable income.
 */
export interface Payslip {
  id: string;
  employer: string;
  payDate: ISODate;
  periodStart?: ISODate | null;
  periodEnd?: ISODate | null;
  /** Total gross pay, including allowances. */
  grossCents: Cents;
  allowancesCents: Cents;
  /** Pre-tax salary sacrifice to super (reduces taxable pay). */
  salarySacrificeCents: Cents;
  /** Defaults to gross − salary sacrifice when not entered. */
  taxableCents?: Cents | null;
  paygCents: Cents;
  employerSuperCents: Cents;
  /** After-tax deductions (e.g. union fees, novated lease post-tax). */
  deductionsCents: Cents;
  netCents: Cents;
  linkedTransactionId?: string | null;
}

const NOT_NAMED = 'Employer not named';

/** What a payslip saved without an employer's name is listed as, until it is given one. */
export const unnamedEmployer = (abn?: string | null) => (abn ? `${NOT_NAMED} (ABN ${formatAbn(abn)})` : NOT_NAMED);

/** For a payslip still without its employer's name: the ABN it was saved with, if any. Null once it has a name. */
export function readUnnamedEmployer(employer: string): { abn: string | null } | null {
  const m = employer.trim().match(/^Employer not named(?: \(ABN ([\d ]+)\))?$/);
  return m ? { abn: m[1]?.replace(/ /g, '') ?? null } : null;
}

export function taxablePay(p: Payslip): Cents {
  return p.taxableCents ?? p.grossCents - p.salarySacrificeCents;
}

export function payslipIssues(p: Payslip): string[] {
  const issues: string[] = [];
  const expectedNet = p.grossCents - p.salarySacrificeCents - p.paygCents - p.deductionsCents;
  if (Math.abs(expectedNet - p.netCents) > 1) {
    issues.push(`Net pay ${formatMoney(p.netCents)} does not equal gross ${formatMoney(p.grossCents)} less salary sacrifice, tax withheld and deductions (${formatMoney(expectedNet)}). Difference: ${formatMoney(Math.abs(expectedNet - p.netCents))}.`);
  }
  if (p.paygCents > p.grossCents) issues.push('Tax withheld is more than gross pay.');
  if (p.periodStart && p.periodEnd && p.periodStart > p.periodEnd) issues.push('The pay period ends before it starts.');
  return issues;
}

/** Find the bank deposit matching a payslip's net pay (same amount within a few days of pay day). */
export function matchPayslipDeposit(p: Payslip, deposits: { id: string; date: ISODate; amountCents: Cents; description: string }[], windowDays = 4): { id: string; exactDate: boolean } | null {
  const cands = deposits
    .filter((d) => d.amountCents === p.netCents && Math.abs(diffDays(p.payDate, d.date)) <= windowDays)
    .sort((a, b) => Math.abs(diffDays(p.payDate, a.date)) - Math.abs(diffDays(p.payDate, b.date)));
  if (!cands.length) return null;
  return { id: cands[0].id, exactDate: cands[0].date === p.payDate };
}

const PAY_WORDS = /^(SALARY|SALARIES|WAGES?|PAYROLL|PAYRUN|PAY|REF|REFERENCE|FORTNIGHTLY|MONTHLY|WEEKLY|(JAN|FEB|MAR|APR|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)|JANUARY|FEBRUARY|MARCH|APRIL|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER)$/;
const BANK_WORDS = new Set(['DIRECT', 'CREDIT', 'DEPOSIT', 'PAYMENT', 'TRANSFER', 'FROM', 'TO', 'BANK', 'ONLINE', 'INTERNET', 'EFT', 'NET', 'FAST', 'OSKO', 'NPP', 'PTY', 'LTD', 'LIMITED', 'THE', 'OF', 'AND', 'FOR', 'YOUR', 'STAFF', 'EMPLOYEE', 'EMPLOYER']);

/** Who paid, from a pay deposit's bank description: pay words, dates and references removed. Null if no name is left. */
export function employerFromDeposit(description: string): string | null {
  const words = cleanDescription(description).split(/[\s/:;,*|]+|\s-\s/).map((w) => w.replace(/^[-.]+|[-.]+$/g, '')).filter((w) => w && !/\d/.test(w) && !PAY_WORDS.test(w.toUpperCase()));
  if (!words.some((w) => /[a-z]{2}/i.test(w) && !BANK_WORDS.has(w.toUpperCase()))) return null;
  return readableEntityName(words.join(' ')).slice(0, 100);
}

export interface PayslipTotals {
  count: number;
  grossCents: Cents;
  taxableCents: Cents;
  allowancesCents: Cents;
  paygCents: Cents;
  employerSuperCents: Cents;
  salarySacrificeCents: Cents;
  netCents: Cents;
  employers: string[];
  firstPayDate: ISODate | null;
  lastPayDate: ISODate | null;
  explanation: string;
}

/** Totals for a financial year, by pay date (the ATO counts income when paid). */
export function payslipTotals(payslips: Payslip[], fy: string): PayslipTotals {
  const { start, end } = fyRange(fy);
  const inYear = payslips.filter((p) => p.payDate >= start && p.payDate <= end).sort((a, b) => a.payDate.localeCompare(b.payDate));
  const sum = (f: (p: Payslip) => number) => inYear.reduce((a, p) => a + f(p), 0);
  const totals = {
    count: inYear.length,
    grossCents: sum((p) => p.grossCents),
    taxableCents: sum(taxablePay),
    allowancesCents: sum((p) => p.allowancesCents),
    paygCents: sum((p) => p.paygCents),
    employerSuperCents: sum((p) => p.employerSuperCents),
    salarySacrificeCents: sum((p) => p.salarySacrificeCents),
    netCents: sum((p) => p.netCents),
    employers: [...new Set(inYear.map((p) => p.employer))],
    firstPayDate: inYear[0]?.payDate ?? null,
    lastPayDate: inYear[inYear.length - 1]?.payDate ?? null,
  };
  return {
    ...totals,
    explanation: inYear.length
      ? `${inYear.length} payslip${inYear.length === 1 ? '' : 's'} paid between ${formatDate(totals.firstPayDate)} and ${formatDate(totals.lastPayDate)}: taxable pay ${formatMoney(totals.taxableCents)}, tax withheld ${formatMoney(totals.paygCents)}.`
      : 'No payslips recorded for this financial year.',
  };
}
