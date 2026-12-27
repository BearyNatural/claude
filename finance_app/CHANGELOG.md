# Changelog — Geranium

Releases are on the [GitHub releases page](https://github.com/BearyNatural/claude/releases) (tags `finance_app-v<version>-build<n>`, marked as pre-releases while Geranium is at 0.x).

## 0.12.1 — 27 December 2026

- **Compare term deposit offers.** A new *Term deposits* tab in Calculators shows what each offer would earn, next to leaving the money in savings, so it also shows when no offer beats your savings account. **Compare offers** on the Term deposits screen opens it too.
  - Offers of different lengths are measured to the same day, and you choose what a shorter one does when it ends: go to savings, or be taken again.
  - Each option shows its interest, the interest after tax and its return a year. It also shows the savings rate that would change which one comes out highest.
  - The form opens filled in with your next deposit to mature (or an account's balance), your savings rate and your estimated tax rate. Money in a home loan offset account can be compared as well.
  - You enter the rates from each bank's offer. Geranium doesn't look them up.

## 0.12.0 — 27 December 2026

- **Break a savings goal into parts.** Add the things a target will pay for, each with a cost and, if you like, a date. Every part counts towards the one target, before and after you have paid for it. The goal shows when you could afford each part under all three returns, whether that is in time, and how much you would be short.
- **Choose whether money taken out will be paid back.** "No" makes it a part of the target. "Yes" keeps it on top of the target, as before. Withdrawals you have already entered stay as they are until you choose **Count towards the target**.
- **Mark a part as paid for** and it still counts towards the goal once the money has left your savings. If it cost more than the target has room for, the target goes up to fit, and Geranium says so.
- **One contribution that has everything ready on time.** The goal says how much to put away so that every part, and the whole goal, is ready on its date, and which part needs the most.
- Another goal that uses the same savings can be made a part of this one with a click.
- The cash-flow forecast takes each dated part out on the day the goal expects to pay for it. Spreadsheet and CSV exports list the parts.
- **A payslip can be saved without the employer's name.** Leave it blank and the payslip is listed as "Employer not named" with its ABN. Open it from the list to add the name later. Naming one payslip also names any others waiting with the same ABN, and the name is filled in on that employer's next payslip.
- **Correcting an employer's name on a saved payslip** also corrects the name used for that employer's next payslip. Before, only a correction made while importing was remembered.
- **Error messages in plain words.** Every form now says which box needs attention and what it needs, such as "Enter the gross pay. It must be more than $0.", instead of a technical message. If several boxes need fixing, up to three are listed at once.

## 0.11.1 — 26 December 2026

- **Employer names filled in with no setup.** When a payslip's employer can't be read, Geranium finds the matching pay deposit in your bank transactions (same amount, within four days of the pay date) and fills in the name from there for you to check. Nothing is sent anywhere.
- **Automatic ABN lookup can be set up on the payslip form.** Add the free key there and the name is looked up straight away. A looked-up name replaces the bank's shortened version, but never one you typed.
- A payslip is no longer matched to a transfer between your own accounts, or to a bank transaction you rejected on import.

## 0.11.0 — 26 December 2026

- **Employer names from the ABN on a payslip.** Some payslips show the employer's name only as a logo, which Geranium can't read. The payslip form now links straight to that ABN on the Australian Government's ABN Lookup site.
- **Optional: have the name filled in for you.** Add a free ABN Lookup key in Settings › Imports & learning, and Geranium looks up the registered name when a payslip gives only an ABN. This is off until you add a key. Only the ABN and your key are sent, never your pay or the payslip.
- The message about a missing employer name now says it may be part of a logo.

## 0.10.1 — 26 December 2026

- Maintenance: the desktop packaging tools use fixed releases of `tar` (8.1.12), `minimatch` (11.0.21) and `semver` (7.8.6), clearing new security advisories (development only — not part of the app).
- Fixed the weekly maintenance check, which had stopped at "Install dependencies" since 7 December because npm 11 rejected the lockfile.

## 0.10.0 — 25 December 2026

- **Plan money coming out of a goal**, such as buying land. On a savings goal, add an amount, a date and what it is for. It stops earning from the day it leaves, and the goal shows what the withdrawal changes: the growth that money would have earned, the balance with and without it, and the new date for reaching the target. If a withdrawal takes the goal back below its target, or is more than the balance will be by then, the goal says so.
- **The forecast includes planned withdrawals.** They are listed on the Forecast screen, where each can be switched off to compare. Money can come from cash and savings, or from investments sold for it. The same withdrawal in two goals that share an account is counted once.
- **Conservative, expected and optimistic returns for each goal,** shown side by side in a table and a chart. The outer two start 2 percentage points either side of the expected return, and all three can be changed.
- **Contributions that rise each year,** for expected pay rises. New goals start at 2.5% a year, or your forecast's wage growth if you have set one. Goals you already have stay at 0% until you change them.
- **Today's dollars.** Goals more than two years away show what the money would buy at today's prices. A target can also be entered in today's dollars, so the amount needed rises with inflation. The inflation rate is shared with the forecast.
- **Yearly income once a retirement goal is reached,** worked out as 4% of the target unless you choose another percentage, and shown in today's dollars too. Other types of goal can show it as well.
- **Investment and super balances that are out of date are flagged** on the dashboard, the goal, and the Investments and Super screens, with an **Update balance** button. Choose how old is too old in Settings (one month to begin with).
- Fixed: an investment or super balance looked up to date whenever a newer contribution was imported, even if its value had not been updated for months.
- A goal that covers investment or super accounts now starts with your forecast's investment return, instead of 0%.
- One-off amounts in a goal count from their own date instead of the next contribution date, and can have a name. The contribution needed to reach a target now includes interest up to the target date, so it can be slightly lower than before.

## 0.9.6 — 24 December 2026

- **Share trades from your broker import properly.** Choose a trade history or confirmations file (CSV or Excel) on the Import screen. Geranium recognises it as trades instead of a bank statement, and records the purchases and sales under Investments.
- **Every trade is split into shares, brokerage, GST and total.** The import shows purchases, sales, purchases less sales, and total fees. The Trades list under Investments shows the same parts and totals.
- Prices keep fractions of a cent, and the broker's own total is used for the cost base. Identical trades on the same day are both kept, and importing a newer file adds only the new trades. Cancelled and foreign-currency trades are left out with the reason shown.
- **Your broker's cash account links to the trades.** Each share purchase or sale on the cash account shows its shares, brokerage and GST, and each trade shows when it was paid. It doesn't matter which file you import first.
- **Fixed: money going out was missing from files with "Debit $" and "Credit $" columns.** Only the money coming in was imported. Undo and import again any file where this happened. Opening and closing balance rows are now used to check the statement.
- Share purchases, share sales, dividends and trust distributions on a cash account get their category automatically. There is a new category, Share & fund sales.
- **Review inbox:** find transactions by their description, select all that are shown, and give them one category together. Clear transfer matches can be linked in one go, however old they are.
- Fixed: money moved to a broker's cash account and then used to buy shares was counted twice in "Moved to savings & investments".
- If the same file was imported earlier as bank transactions, Geranium says so and offers to undo that import.
- **Fixed: an account number used as the balance.** Account and reference numbers are never read as an amount or a balance, and a number that never changes no longer makes a statement look reconciled.
- Share and super files no longer count when Geranium works out how much of your spending history has been imported.

## 0.9.5 — 24 December 2026

- **Budgets start from what you actually spent.** A new budget lists every category money went to, with the actual amount beside an editable budget amount. There is no need to pick categories one by one. Remove any you don't want, put them back with one click, or add any other category.
- **CPI increase and rounding.** Budget amounts are your actual spending plus a CPI percentage you set, rounded up to the next $1, $10 or $100. Changing either updates every amount except those you typed yourself. Works for every budget period, including annual.
- Actual spending comes from the latest 12 months of your data unless you choose another time. Fixed: with less history than the time chosen, averages came out too low; spending could be counted twice when a category and its subcategory both had transactions; money put into savings or investments never showed as spent against its budget line; and an annual budget could not be viewed by financial year after switching away.
- **Fixed: pay shown as "Investment income" in the cash flow.** A recurring item kept the category it had when you confirmed it. It now follows the category of its latest transactions. Confirmed recurring items also have an **Edit** button.
- **Choose which income is spending money.** On the Cash-flow calendar and Forecast screens, tick the income you live on. Dividends and interest are no longer counted unless you tick them: they stay in your investments and savings, and still count towards your net position. The choice is saved and used by the calendar, forecast and scenarios.
- **Retirement scenario:** pay stops, and the dividends and interest you were keeping become spending money from the date you set. The dates of any scenario change can now be edited.
- Fixed: a bill, or a repayment on a loan you had entered, could be counted again as a recurring payment or as everyday spending, making projected spending too high.

## 0.9.4 — 23 December 2026

- **Term deposit accounts now appear on the Term deposits screen.** An account whose type is Term deposit is listed there with its balance, ready for its rate and maturity date. Its institution, name, balance and date are filled in for you.
- **Choose the account when adding or editing a term deposit.** The deposit then shows its account and latest balance. Deposits you had already added can be linked the same way. Net worth counts the account once.
- The account's own panel has a **Rate and maturity date** button. When a deposit is marked as matured, its account is listed again for the next term.
- **Savings accounts now appear on the Savings goals screen.** Savings and high-interest savings accounts without a goal are listed with their balance. **Set a goal** fills in the account, its name and its interest rate, and the goal then follows the account's balance. The account's own panel has a **Savings goal** button.
- **One goal can cover several accounts.** Tick the accounts that count towards it, including term deposits and investments, and their balances are added together. The goal lists each account's share. Goals that already followed an account keep it.
- A new term deposit no longer starts with a made-up rate and maturity date, and the forecast says when a term deposit account is left out because it has no maturity date.
- **Next maturity** on that screen no longer shows a deposit that has already matured.

## 0.9.3 — 23 December 2026

- **Fixed: super fund transaction exports (CSV) imported as $0.00.** Geranium did not recognise a "Total Amount" column and picked two columns of zeros instead, leaving out fee and tax rows. It now reads the total, and every row is imported.
- **Full details on each row.** Files with a Title and a Description column now use both, e.g. "Contribution - Employer – EXAMPLE PTY LTD", and the employer is recorded as the payee. Super rows are categorised from the title and from the contribution columns (Super Guarantee, employer additional, salary sacrifice, member additional). A payment that covers several types becomes one transaction for each.
- **Columns of zeros are never used as the amount.** If every amount in a file reads as $0.00, Geranium says so and asks which column to use, never reports the file as reconciled, and does not record a $0.00 balance. A saved column layout that reads that way is ignored.
- Geranium asks before using an amount column that is blank on many rows, and no longer treats an unrelated number column as the balance.

## 0.9.2 — 21 December 2026

- **Every approved transaction now has a category.** A transaction can't be approved in the Review inbox until you choose one. Transfers between your own accounts go under Transfers, and a split transaction needs a category for each part. *Approve selected* approves the ones that have a category and leaves the rest. Imports with no category always wait in the inbox, even with the other review checks switched off. Adding a transaction by hand needs a category if Geranium can't suggest one.
- **"Other › Uncategorised" has been removed.** Transactions in it, and any approved transaction without a category, are moved back to the Review inbox marked *Needs a category* (recorded in each transaction's history). Budget lines for it are removed, and rules that only set it are deleted.
- **Unlinking a transfer** (or undoing an import that held one side of a transfer) sends the other side back to the Review inbox to be given a category, instead of leaving it uncategorised.
- **Dashboard:** "N transactions need a category" opens the Review inbox showing just those.
- **Accepting a suggested rule** also fills in matching transactions waiting in the Review inbox (you still approve them).
- **Search matches part of a word** in the description, payee, notes, category and its group, account and tags — e.g. "groc", "transf", "uncategor".

## 0.9.1 — 21 December 2026

- **Fixed: category lists out of order after an update.** New built-in categories (such as Licences & ID) could appear mixed in with another group, e.g. Travel between Licences & ID and its subcategories. Category lists now always show each category followed by its own subcategories, and the built-in order is restored when Geranium opens.
- **Your own categories appear under their parent** in category lists, after the built-in ones, rather than at the end of the list.

## 0.9.0 — 21 December 2026

- **New spending categories: Licences & ID** — Driver's licence, Passport, Proof of age & ID cards (such as an 18+ card), and Other licences, permits & checks. They are added to existing data automatically. Payments to the Australian Passport Office are categorised as Passport. A passport lasts ten years, so mark it *one-off* if you don't want it counted in a single year's cost of living.

## 0.8.6 — 19 November 2026

- Security: the test runner is upgraded to Vitest 4.1.12, fixing the Vitest and Tinypool advisories (development only — not part of the app). `minimatch` in the desktop packaging tools is moved to 11.0.9. OSV-Scanner is clean again.
- The weekly maintenance check now uses npm 11 for Geranium, because npm 10 crashes while updating Vitest 4.

## 0.8.1 — 23 October 2026

- The version number is also shown in the window's title bar (and in the browser tab).
- Release builds use GitHub Actions versions that run on Node.js 24 (no more deprecation warnings).

## 0.8.0 — 23 October 2026

- **Version number and update banner.** The version is shown at the foot of the sidebar and in Settings › Preferences › About & updates.
  - When a newer version is available, a banner says so, with *What's new*, *Download* (desktop) or *Reload to update* (browser), and a button to dismiss it. Once dismissed, it stays hidden until a newer version comes out.
  - Geranium checks at most once a day. The desktop app asks GitHub's public list of Geranium releases, and the browser version asks its own website. Nothing about you or your money is sent.
  - The check can be switched off, and *Check now* is there too. Each desktop check is listed in the network log.
  - Updates are never installed by themselves.
- Release notes on GitHub now include this change log's section for each version (they showed "What's new in undefined").

## 0.7.0 — 12 October 2026

- **Businesses that share a first word are told apart.** Categorising used to group transactions by their first word, so a company's pay deposits and purchases from a different business with the same first word looked like the same payee. Now:
  - Earlier choices for the same name (for example "BIGRIVER H G") come before ones that only share the first word.
  - Money in and money out are kept apart, so pay never teaches a category for purchases.
  - A match on the first word alone goes to the Review inbox for you to check.
  - Learned rules use the shared part of the name ("BIGRIVER H G", "CORNER BUTCHER") and apply only to money in or only to money out.
  - Rules learned before this release now apply only in their category's direction, and purchases they caught by mistake are re-categorised (never ones you categorised yourself).
  - New built-in rules: Amazon Web Services → Software, Amazon Prime → Streaming.
  - Bank wording such as "ePayment From:", "Auto Payment From:" and "PAYW" is ignored when reading the name.
- **Tax-deductible expense categories.** A new *Tax-deductible expenses* group, following the tax return's labels:
  - The categories: work car (D1); work travel (D2); work clothing, uniforms and laundry (D3); self-education (D4); working from home, phone and internet work share, stationery and office supplies, tools and equipment, union and professional memberships, work subscriptions, and other work-related expenses (D5); donations to registered charities (D9); and tax agent and managing tax affairs (D10).
  - Spending in them counts towards the tax estimate's deductions automatically.
  - On a transaction, the Tax setting "Automatic (from its category)" shows when it counts; set "Not tax-related" to leave one out.
  - Split a partly private bill to claim only the work share.
  - The tax-agent package now includes `deductions.csv` with each item's label.

## 0.6.0 — 11 October 2026

- **Geranium learns from your own documents, on your own device.** Two parts, both on by default, each with its own switch in Settings › Imports & learning (renamed from "Import review"):
  - **Learned layouts.** When you save a payslip read from a PDF, or import a PDF statement that balances, Geranium remembers where each figure was printed. The next document with the same layout is read the same way, so a correction made once is remembered.
  - **Machine learning trained on your documents.** A small model (logistic regression) learns from every document you confirm which numbers and dates are gross pay, tax, super, net pay, dates and balances. After 5 confirmed documents it helps with layouts Geranium hasn't learned yet. It never uses anyone else's data and isn't an AI service.
  - Figures on the payslip form say when they came from a learned layout or the model. Settings lists every learned layout (delete any of them), what the model has learned, and a button to make it forget.
- **Fix:** reviewing a loan or credit-card section of a statement on its own showed its balances with the wrong sign, so the check reported a difference. The review screen now uses the balances for the account you choose, unless you type your own.

## 0.5.1 — 11 October 2026

- **Linux: the panel and menu icon now really shows.** The package only installed a 1024×1024 icon, a size desktop icon themes don't look in, so Cinnamon and others found no icon at all. It now installs the standard sizes (16 to 512 pixels).
- **Payslip import is much more accurate:**
  - Year-to-date figures are recognised in more layouts: a "Year To Date | This Period" summary side by side, a separate year-to-date table further down the page, and a "Year to Date Totals" section. Only this pay's figures are read, and a year-to-date table no longer hides the summary above it.
  - Labels are read wherever they sit on a line, not only at the start.
  - A super contributions table ("Nett | Tax | Gross") is read as employer super, not as gross pay and tax.
  - Employer super is recognised in more wordings, such as "EmpER SGC" or a fund name next to its amount.
  - Pay dates and periods are read from column headings, "Banked:" dates and dates like "08-JUN-2026".
  - Section headings like "Employer message" or "Company Superannuation Contributions" are no longer taken for the employer's name.
- When a payslip doesn't print the employer's name (only the ABN), the name you type is remembered for that ABN and filled in on that employer's next payslip.

## 0.5.0 — 10 October 2026

- **Statements with several accounts.** A PDF statement that covers several accounts (as some banks send them) is split into one statement per account. Each is matched to your account with the same account number; the import screen lists them with their matches, lets you change a match or add a missing account (name, type and account number filled in from the statement), and imports them all at once or one at a time — each reconciled on its own.
- **More bank layouts read correctly:** shaded rows printed twice, amounts that wrap onto the line below, "REF:" lines, dates split over two lines, mailing codes in the margin, and notes such as "INT SAVED BY BALANCE OFFSET" or "RATE CHANGED" are no longer misread.
- **Import a payslip (PDF)** on Income & payslips: gross pay, tax withheld, net pay, super, salary sacrifice, allowances, pay date, period and employer fill in the payslip form for you to check (year-to-date columns are ignored). A copy of the payslip can be kept.
- **Employee share schemes.** Import the ATO-format employee share scheme statement on Tax › Deductions & other records (labels D, E, F and C). The discounts go into the tax estimate, with the up-to-$1,000 reduction for label D when income is $180,000 or less, and TFN amounts withheld count as tax already paid. The TFN on the statement is not read.
- **A background picture:** geraniums in a soft field behind the content (cards stay solid so figures are always clear), drawn for light and dark themes. Choose *Geraniums in a field*, *A quiet field* or *Plain* in Settings › Appearance; it is hidden in high contrast and when printing.
- **Linux: the icon now shows in the panel/taskbar and app switcher.** The window now carries the Geranium icon, and its window class matches the installed desktop entry.
- The content area now scrolls on its own: the top bar and sidebar stay in place, and each screen opens at the top.

## 0.4.0 — 10 October 2026

- **Superannuation kept separate.** New *Superannuation* categories: employer contributions (Super Guarantee), employer additional & salary sacrifice, personal contributions before and after tax, government contributions, investment returns, fees, insurance, tax in the fund, rollovers and withdrawals. Transactions in super accounts are no longer counted as household income or spending, in recurring payments or forecasts, or in the personal tax estimate (tax paid inside a fund is not PAYG, and fund earnings aren't personal income).
- **Super fund statements import properly.** "Opening/Closing account balance" rows are read as balances, not transactions; amounts in the Total column keep their signs (investment returns are money in); fee and tax lines printed without dates are imported; and contributions are categorised from the statement's own columns (Employer SG, Employer additional, Member before-tax, Member after-tax). Imported super transactions feed the Super screen (contribution caps, fees, returns, tax in the fund, balance history).
- Corrections in super accounts no longer teach rules that would affect bank accounts (an employer's name means salary in a bank account but a contribution in a super fund).
- The built-in Centrelink rule no longer matches company names containing "Services Australia" (e.g. "Example Web Services Australia Pty Ltd").
- **Accounts:** a stored account number can be removed; editing an account no longer clears its BSB; a newly added account now appears straight away in the import screen's account list.
- **Automatic learning** explained in set-up as data analytics and rules-based learning (not AI), with the switch right there.

## 0.3.0 — 1 October 2026

- **Recovery key for a forgotten password.** At set-up (or any time in Settings › Privacy & security), Geranium makes a one-off recovery key. Keep it by saving a file, printing it, or **Email it to myself** (opens a draft in your own email app — Geranium sends nothing). If you forget your password, choose "Forgotten your password?" on the lock screen, enter the key and pick a new password. It also helps when moving to a new computer.
- Download page: plainer explanation of the optional SHA256SUMS.txt file.

## 0.2.0 — 1 October 2026

- **New name: Geranium** (first released as Paperbark). Existing data carries over automatically the first time Geranium opens: the old Paperbark data folder is copied across and its database file renamed. Old `.pbbackup` backups can still be restored; new backups are `.geranium-backup` files. On Windows, uninstall the old Paperbark app separately.
- **Geranium in your browser** at https://daydreaminginthecloud.bearynatural.dev/geranium/ — the same app, with your data encrypted in your browser on that device (nothing is uploaded). Backups move data between the website and the desktop app in either direction.
- **Works on narrow windows and phones**: the menu slides out from a button, and layouts stack.
- **Add an account while importing**, so a first import no longer needs a detour to Accounts.
- **Google Sheets** can be built in (no client set-up) for the desktop app and the website; a privacy page and a desktop download page are published with the website.
- New icon: a geranium flower.
- Fix: the weekly maintenance job could not install Geranium's dependencies.

## 0.1.0 — 27 September 2026

First version.

- **Import** CSV, OFX, QFX, QIF, XLS, XLSX and text-based PDF statements, with a mapping wizard, saved profiles, duplicate detection, statement reconciliation, a review inbox for anything uncertain, and undo. Scanned and password-protected PDFs are detected and explained.
- **Understand** spending with editable rules (learning only with consent), splits, tags, change history, transfer matching, recurring payments and subscriptions, true cost of living, neutral period comparisons, income by source, net worth and plain-English search.
- **Budget** from history, by hand or both; bills, sinking funds and reminders.
- **Plan** with a cash-flow calendar, forecasts and scenarios, snapshots, savings goals, mortgage and offset modelling, debt payoff, term-deposit ladders and calculators.
- **Tax** estimates for 2024–25 to 2027–28 with ATO sources and review dates, payslips, deductions, franking credits, CGT records, study-loan repayments, and GST/BAS preparation summaries.
- **Records** for documents, investments, dividends and super.
- **Export** to Excel (live formulas), CSV and Google Sheets; 17 reports and an accountant package.
- **Privacy and security:** encrypted database and documents, OS keychain or password protection, auto-lock, privacy mode, encrypted backups, network log, no analytics and no bank connections. Hardened Electron build with a packaged self-test.
- Demo household to explore without your own data.
