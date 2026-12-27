# How Geranium calculates things

Every figure in the app has a **"How was this calculated?"** panel with the inputs for that figure. This page describes the methods behind those panels. The code lives in `src/domain/` and each method has unit tests in `tests/domain/`.

## Foundations

- **Money** is stored as integer cents. Rounding is half away from zero, once per step.
- **Periods:** week (starts Monday, or Sunday if chosen), fortnight (anchored to a date you choose, usually a payday), month, quarter, Australian financial year (1 July – 30 June) and calendar year. A period that includes today is labelled *in progress* and figures are "to date".
- **Frequency conversion** uses 52 weeks, 26 fortnights, 13 four-weekly periods, 12 months, 4 quarters, 2 half-years a year. $500 a fortnight = $500 × 26 ÷ 12 = $1,083.33 a month.
- **Transfers** between your own accounts are excluded from income and spending. **Split** transactions count each part in its own category. **One-off** transactions can be flagged so they are reported separately from regular costs.
- **Coverage:** analysis only uses the dates your imported statements actually cover. If you ask about a period with gaps, the result says which part is covered and warns about missing accounts or stale balances, instead of treating missing data as zero.

## Spending, income and averages

- **Period totals:** money in (income-kind categories), spending (expense-kind categories; every approved transaction has a category, so nothing is left out), net cash flow = money in − spending, and *moved to savings & investments* (transfers into savings, offset, term-deposit, brokerage and super accounts, plus savings-kind categories). Money transferred to a savings or investment account and then used there to buy investments counts once.
- **Savings rate** = (money in − spending) ÷ money in, shown only when money in is above zero.
- **Averages:** total ÷ number of days covered = per day; × 7 per week, × 14 per fortnight, × 365.25 ÷ 12 per month, × 365.25 ÷ 4 per quarter, × 365.25 per year. The panel states the transaction count, the dates and the number of weeks.
- **Comparisons** (period vs previous, vs same period last year, financial year vs previous) describe differences in neutral words — *"Groceries was $46.00 above the previous month"* — never "overspent" or "good/bad".

## True cost of living

For each category over the chosen range:

1. Take the total excluding one-offs (one-offs are listed separately).
2. Annualise: if the range is a year (365–366 days) use it as is, otherwise × 365.25 ÷ days in range.
3. Spread: per week = annual ÷ 52, per fortnight = annual ÷ 26, per month = annual ÷ 12.
4. **Regularity:** with at least 3 months in the range, a category with spending in fewer than 60% of months is marked *irregular* (lumpy costs such as registration or insurance).

Example: $960 car registration once a year → $18.46 a week, $36.92 a fortnight, $80.00 a month. These are planning amounts; the real transactions are unchanged.

## Recurring payments and subscriptions

Transactions are grouped by direction and a merchant key (the cleaned first word(s) of the description, e.g. `WOOLWORTHS`, `NETFLIX`). For each group with enough history:

- The **median gap** between payments picks the frequency: weekly 6–8 days, fortnightly 13–15, four-weekly 27–29, monthly 26–35, quarterly 84–98, six-monthly 172–193, annually 350–380.
- At least 3 payments are needed (2 for six-monthly and annual). At least 60% of gaps must fit the frequency (±2 days).
- The **typical amount** is the median; the amount *varies* when the spread exceeds the larger of $1 or 5% of the typical amount.
- A series with no payment for more than 2.5 cycles is treated as stopped and not suggested.
- Confidence is *high* when ≥ 90% of gaps fit, the amount is steady and there are ≥ 4 payments; *medium* at ≥ 75%; otherwise *low*.
- A likely **subscription** is a steady outgoing payment in a subscription category, or a steady monthly/four-weekly/annual payment under $200.

The **category** comes from the latest three payments (the most common, or the latest if all differ), so correcting recent transactions corrects the recurring item too, even after it was confirmed. A category you pick for the item itself is kept.

Nothing is treated as recurring until you confirm it. Confirmed items show the next expected date and, if an expected payment was not seen for more than 3 days, *"Not seen on <date>"*.

## Budgets

- **Actually spent:** a new budget lists every category money went to (spending, savings and investments), less refunds. Transfers and one-off purchases are left out; a one-off amount is noted beside its category. By default it covers the latest 12 months of data, counted back from the last transaction rather than from today, so 12 monthly bills are 12 payments. A full year is used exactly as it is; a shorter time is scaled to a year by its number of days, and the screen says so. The yearly amount × days in the budget period ÷ 365.25 gives the amount per period.
- **Suggested amount** = actually spent × (1 + CPI %), rounded **up** to the next $1, $10 or $100. The CPI percentage starts from the forecast's inflation assumption. An amount you type stays as typed when the percentage or rounding changes.
- **No double counting:** a line covers its category and everything under it, except subcategories that have their own line.
- A saved budget keeps the figures it was saved with until you change its dates or choose *Use my latest 12 months*.
- **Showing a budget for a different period length** (e.g. a monthly budget in a week view): amount × days in the viewed period ÷ days in the budget frequency.
- **Allocated to date** (for an in-progress period) = amount × fraction of the period elapsed.
- **Difference** = allocated − actual, described neutrally: *"Takeaway was $21.80 below the amount allocated."*
- **Sinking funds:** remaining = target − saved; per week / fortnight / month = remaining ÷ number of those periods left before the due date.
- **Bills:** annual equivalent = amount × occurrences per year; spread per month/fortnight/week as above. Marking a bill paid moves it to its next due date; a matching payment within 7 days of the due date can be linked.

## Cash-flow forecast and scenarios

A day-by-day projection from today, for up to 50 years:

- **Starting cash:** the latest known balances of cash accounts (transaction, savings, offset), with the date they are known to.
- **Streams:** confirmed recurring income (as deposited — net of tax), bills, confirmed recurring payments, loan repayments, and **everyday spending** = expense spending over the last six months not already covered by a bill or recurring item, averaged per week. A bill's matching text finds the same payment under the bank's wording, and repayments of a loan you entered are matched by amount and name, so neither is counted a second time. Each stream has its source listed.
- **Type of income** comes from its category, looking up through your own subcategories: Salary & wages is pay; contractor, sole trader and business income is business income; dividends and interest are investment income.
- **Which income is spending money** is your choice, saved and used by the cash-flow calendar, forecast and scenarios. By default dividends and interest are not counted and everything else is. Income that is not counted:
  - *Dividends* stay invested. The investment return already includes them, so nothing is added; when they are counted, cash rises and investments fall by the same amount.
  - *Interest and other income* build up in a separate **kept in savings** balance, which earns the savings rate and is part of net position but not of cash.
- **Dividends** that do not arrive on a regular schedule are the total of the last 12 months spread over four quarters. Interest deposits are not listed as well as the assumed savings interest.
- **Growth:** spending grows with the inflation assumption, employment income with the wage-growth assumption, applied on each anniversary of the start date (amount × (1 + rate)^years). Defaults: inflation 3%, wage growth 0%, savings interest 4.2%, investment return 5% — all editable and shown.
- **Savings interest** accrues daily on positive cash that is not sitting in a mortgage offset, and is credited at month end.
- **Mortgage with offset:** when the mortgage has an offset account, the projected cash balance is treated as the offset: interest accrues daily on (loan balance − cash) × rate ÷ 365 and is charged monthly; repayments reduce both cash and the loan.
- **Term deposits** return principal plus interest to cash on maturity.
- **Planned withdrawals** in savings goals are one-off amounts out of cash, or out of investments when the goal says they are sold for it (cash covers anything the investments cannot). Parts of a goal with a date go out the same way, on the day the goal expects to pay for them at its expected return. The same date and amount in two goals that share an account is one withdrawal. A goal that covers only super is left out, because super is not part of the forecast.
- **Investments** grow daily at (1 + return)^(1/365) − 1. The return covers growth and dividends together.
- **Outputs:** cash, kept savings, investments, term deposits, mortgage and net position (cash + kept savings + investments + term deposits − mortgage; property and other assets are excluded), the lowest cash point and date, and the first dates cash falls below zero or below your low-balance marker.
- **Scenarios** are lists of changes on top of the same assumptions: stop or change income (by stream or type), change spending by a percentage, one-off amounts, new streams, mortgage rate or repayment changes, savings rate changes, kept dividends and interest becoming spending money from a date (with what was kept in savings until then), and assumption overrides. Starter scenarios (current path, career break, reduced hours, retirement, property purchase, mortgage rate change, major purchase) are editable examples, not suggestions. **Comparisons** list outcomes side by side and never rank them.
- **Snapshots** save a forecast's result so a later forecast can be compared with what was expected.

## Mortgages, loans and debts

- **Interest:** accrues daily on (balance − offset balance, not below zero) × annual rate ÷ 365 and is charged monthly — the common Australian lender method. Repayments are applied on their due dates (weekly, fortnightly or monthly). Extra repayments and dated rate changes are supported.
- **Minimum repayment** for a term: P × i ÷ (1 − (1 + i)^−n), with i = rate ÷ periods per year and n = periods in the term, rounded up to the cent.
- **Offset effect** (headline figure): interest for a year on the loan balance vs on (balance − offset).
- **Comparisons** (with/without offset, with/without extra repayments, different rates) report the difference in total interest and payoff time, neutrally.
- **Several debts:** interest each month = balance × rate ÷ 12; each debt gets its own repayment; any extra amount goes to the first unpaid debt in the order *you* choose (as listed, highest rate first, or smallest balance first), and a cleared debt's repayment rolls to the next. No order is recommended.

## Term deposits

- Interest per period = principal × rate × days ÷ 365 (simple interest on actual days — the usual Australian convention).
- At maturity: one payment. Monthly/quarterly/annual interest can be **paid out** or **added** (compounding); with compounding the next period's interest is on the larger balance.
- The **maturity timeline** lists deposits by maturity date with the total available by each date. Nothing is suggested.
- A deposit can be linked to its *Term deposit* account. The account's latest balance and that balance's date are offered as the principal and start date, so interest is worked out from a known figure. Net worth uses the account's balance only; the forecast uses the deposit's principal and maturity date only, so nothing is counted twice.

### Comparing term deposit offers (calculator)

- Every option is measured from the start date to the day the **longest offer ends**. Keeping the money in savings (or a home loan offset account) is always one of the options.
- Interest that is paid out, and money from a deposit that has ended, goes to the savings or offset account. Interest there is worked out daily (balance × rate × days ÷ 365) and added on the first of each month and on the last day. With *Take the same deposit again*, a shorter deposit is repeated at the same rate for as long as a full term fits, and only then goes to savings.
- **After tax** = interest − interest × the tax rate, assuming the tax is paid from other money. Home loan interest saved by an offset account is not taxed. The suggested rate is the higher of this and last financial year's estimated top rate with the Medicare levy, because a part-year estimate can be too low.
- **Return a year** = (1 + interest ÷ amount)^(365 ÷ days) − 1, over the whole comparison.
- **Order:** by interest after tax. The rate that would change the order is the lowest savings (or home loan) rate, to two decimals, at which that option earns at least as much as every other. For a deposit the rate changes on the day it ends; for money left in savings it applies throughout. The new rate is used for every option, because any of them could have money in savings by then. Nothing is shown when no rate from 0% to 30% would decide it.
- Early withdrawal, fees and changes in the savings rate are not included. No deposit is suggested.

## Savings goals and calculators

- **Compound growth:** the equivalent rate per contribution period for a nominal annual rate compounded *m* times a year, with contributions *k* times a year, is (1 + r/m)^(m/k) − 1. Contributions can be at the start or end of each period and can increase by a percentage each year. Results separate money contributed from estimated growth.
- **Goal projection:** starting from the saved amount, contributions are added on their schedule with interest at the goal's assumed rate until the target is reached (checked up to 100 years). Interest builds up day by day within each contribution period: a period's rate *i* over *d* of its *D* days gives (1 + i)^(d/D) − 1.
- **Yearly contribution increase:** each contribution is the starting amount × (1 + increase)^(full years of payments already made), the same as the compound growth calculator.
- **One-off amounts** are added or taken out on their own date, after that day's interest and contribution. A withdrawal cannot take out more than is there: the goal shows the shortfall instead.
- **What a withdrawal changes:** the expected projection is run with and without the withdrawals and compared on the target date (or at the end of the chart, if there is no later target date). Growth not earned = balance without − balance with − amount taken out.
- **Parts of a goal** are included in the target, unlike a withdrawal that is paid back. A part with a date is paid for on that date, or on the first contribution or planned date after it when the savings cover it. Parts are paid for in date order, so a later one waits for an earlier one. A part without a date stays in savings; it counts as affordable once the savings cover it as well as every part before it. The goal is reached when the savings, plus the parts paid for by then, meet the target. A part marked as paid for counts at what it cost.
- **Parts and inflation:** when the target is in today's dollars, so are its parts. Each costs more by the day it is paid for, and only the part of the target not yet paid for keeps rising.
- **Contribution to have everything on time:** the largest of the contributions needed for each dated part and for the whole goal by its target date, with every earlier part paid for on its own date.
- **Reached, then below again:** a goal counts as reached on the first day the balance meets the target, before any withdrawal that day. If a later withdrawal takes it below the target, the goal shows that date and when it recovers, and *By the target date* requires it to have recovered by then.
- **Conservative, expected and optimistic:** the same projection with three returns. Until chosen, the outer two are 2 percentage points either side of the expected one (not below 0% for a positive return). At 0% expected there is one projection only.
- **Today's dollars:** a future amount ÷ (1 + inflation)^(days ÷ 365.25), with the forecast's inflation rate. A target in today's dollars is multiplied by the same factor on each date, so the amount needed keeps rising until it is reached.
- **Yearly income once reached:** the target on the day it is reached (less any parts paid for by then) × the income percentage (4% for retirement goals unless changed; not shown for other goals unless entered). It is before tax and does not say how long the money would last.
- **Goals that cover accounts:** the saved amount is the latest known balance of each ticked account, added together. An account ticked for two goals counts in both, and the form says so. The interest rate suggested for a new goal is the accounts' rates averaged by balance, or 0% if any rate is unknown. Investment and super accounts without a rate use the forecast's investment return.
- **Contribution needed by a target date:** the projection to the target date is run with no contributions and with a $0.01 contribution. The balance rises in a straight line with the contribution, so (target − balance with none) ÷ (growth of the $0.01) is the amount needed. This includes yearly increases, one-off amounts and interest up to the date itself.
- **Super projection** (calculator): year by year, starting balance + before-tax contributions less contributions tax (15% by default) + after-tax contributions, less fees, plus an assumed net return; contributions can grow each year. Results are in future dollars. Assumptions are always shown; nothing is a recommendation.

## Net worth

For each account, the latest known value on or before the date (imported statement balance, a value you entered, or an estimate such as a property value — each labelled with its source and date). Liabilities are subtracted as positive amounts owed. The history chart uses month-end values and starts from the first month every account has a known value, so a new account's first value does not appear as a jump.

**How current a balance is:** ordinary accounts go by their latest balance or later transaction, and are marked *Not current* after 31 days. Investment and super accounts go by the last statement or entered value only, because later contributions say nothing about market value; they are flagged after the time chosen in Settings (one month to begin with).

## Tax

See [TAX_RULES.md](TAX_RULES.md).
