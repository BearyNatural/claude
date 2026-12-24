import { Ctx, UserError, addBalance, getSettings, json, str, recordChange, bool, listCategories, returnToInbox } from './core';
import { NEEDS_CATEGORY } from '../../domain/categorise/categories';
import { makeCategoriser, toDTOs } from './transactions';
import { sha256 } from '../crypto/crypto';
import { extractPdfText } from '../import/pdfExtract';
import { ISODate, addDays } from '../../domain/dates';
import { isLiability, AccountType } from '../../domain/accounts';
import { ColumnKind, ColumnMapping, applyMapping, detectMapping, everyAmountIsZero, mappingFromKinds, mappingKinds, readDelimited } from '../../domain/import/csv';
import { DateFormat } from '../../domain/import/dateFormats';
import { isOfx, parseOfx } from '../../domain/import/ofx';
import { isQif, parseQif } from '../../domain/import/qif';
import { readSpreadsheet, SheetTable } from '../../domain/import/spreadsheet';
import { PdfTextPage, parsePdfStatements } from '../../domain/import/pdfStatement';
import { ImportFormat, ParsedStatement, lowestConfidence } from '../../domain/import/types';
import { findDuplicates } from '../../domain/import/duplicates';
import { reconcile } from '../../domain/import/reconcile';
import { cleanDescription, guessPayee } from '../../domain/categorise/clean';
import { findTransferPairs } from '../../domain/transfers';
import { ImportPreviewRow, ImportSession, ReconciliationDTO, TransactionDTO } from '../../shared/types';
import { DocumentStore, addDocument } from './documents';
import { applyLearning, learnFrom, statementDocs } from './learning';
import { BrokerTradeList, readBrokerTrades } from '../../domain/import/brokerTrades';
import { commitBrokerTrades, recordedTrades, undoTradeImport } from './brokerTrades';
import type { Doc } from '../../domain/learning/documentLearning';

/* ------------------------------ sessions ------------------------------ */

interface Session {
  id: string;
  fileName: string;
  bytes: Uint8Array;
  sha256: string;
  format: ImportFormat;
  sheets: SheetTable[];
  selectedSheet: string | null;
  rows: string[][] | null;
  mapping: ColumnMapping | null;
  detection: ReturnType<typeof detectMapping> | null;
  statements: ParsedStatement[];
  pdfPages: PdfTextPage[] | null;
  /** A broker's list of share trades, which is recorded under Investments instead of as transactions. */
  trades: BrokerTradeList | null;
  /** One learning document per statement in a PDF (for learned balances). */
  pdfDocs: Doc[] | null;
  profileId: string | null;
  needsMapping: boolean;
  createdAt: number;
  /** Statements in this file already imported (a file can hold several accounts). */
  committed: Map<number, string>;
  /** The original file, once kept, so a file with several accounts is stored only once. */
  documentId: string | null;
}

const sessions = new Map<string, Session>();
const SESSION_TTL_MS = 60 * 60 * 1000;

function prune() {
  const now = Date.now();
  for (const [k, s] of sessions) if (now - s.createdAt > SESSION_TTL_MS) sessions.delete(k);
}

function session(id: string): Session {
  const s = sessions.get(id);
  if (!s) throw new UserError('This import has expired. Please choose the file again.');
  return s;
}

export function discardImport(id: string): void {
  sessions.delete(id);
}

/** Keep the original statement file (encrypted) as a source record linked to the import. */
export function keepSourceFile(ctx: Ctx, store: DocumentStore, sessionId: string): string {
  const s = session(sessionId);
  s.documentId ??= addDocument(ctx, store, { fileName: s.fileName, bytes: s.bytes, kind: 'bank-statement', notes: 'Original file kept at import' });
  return s.documentId;
}

export function detectFormat(fileName: string, bytes: Uint8Array): ImportFormat {
  const head = Buffer.from(bytes.subarray(0, 2048)).toString('latin1');
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (head.startsWith('%PDF')) return 'pdf';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'xlsx';
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return 'xls';
  if (isOfx(head)) return ext === 'qfx' ? 'qfx' : 'ofx';
  if (isQif(head)) return 'qif';
  if (['xlsx', 'xls'].includes(ext)) return ext as ImportFormat;
  return 'csv';
}

function decodeText(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  // Fall back to Windows-1252 when the file is clearly not UTF-8 (common for older bank exports).
  if (utf8.includes('�')) return new TextDecoder('windows-1252').decode(bytes);
  return utf8;
}

function findProfile(ctx: Ctx, signature: string, format: ImportFormat) {
  const r = ctx.db.get('SELECT * FROM import_profiles WHERE signature = ? AND format IN (?, ?) ORDER BY last_used_at DESC', [signature, format, format === 'csv' ? 'xlsx' : 'csv']);
  return r ? { id: String(r.id), name: String(r.name), mapping: json<ColumnMapping | null>(r.mapping, null), accountId: str(r.account_id) } : null;
}

function suggestAccount(ctx: Ctx, st: ParsedStatement, profileAccount: string | null): string | null {
  if (profileAccount && ctx.db.get("SELECT id FROM accounts WHERE id = ? AND status <> 'archived'", [profileAccount])) return profileAccount;
  const num = st.account?.number?.replace(/\D/g, '');
  if (num && num.length >= 4) {
    // Only the last four digits are stored, so a match is used only when it is the only one.
    let matches = ctx.db.all("SELECT id, bsb FROM accounts WHERE number_masked LIKE ? AND status <> 'archived'", [`%${num.slice(-4)}`]);
    const bsb = st.account?.bsb?.replace(/\D/g, '');
    if (matches.length > 1 && bsb) matches = matches.filter((r) => String(r.bsb ?? '').replace(/\D/g, '') === bsb);
    if (matches.length === 1) return String(matches[0].id);
  }
  return null;
}

/** The brokerage account a trade list belongs to: by its number, or the only one there is. */
function brokerageFor(ctx: Ctx, number: string | null): string | null {
  const all = ctx.db.all("SELECT id, number_masked FROM accounts WHERE type = 'brokerage' AND status <> 'archived'");
  const digits = number?.replace(/\D/g, '') ?? '';
  const match = digits.length >= 4 ? all.filter((r) => String(r.number_masked ?? '').endsWith(digits.slice(-4))) : [];
  const pick = match.length === 1 ? match : all;
  return pick.length === 1 ? String(pick[0].id) : null;
}

function summarise(ctx: Ctx, s: Session): ImportSession {
  const profile = s.profileId ? ctx.db.get('SELECT id, name, account_id FROM import_profiles WHERE id = ?', [s.profileId]) : null;
  const prior = ctx.db.get('SELECT id, imported_at, (SELECT COUNT(*) FROM transactions t WHERE t.import_id = imports.id) AS transactions FROM imports WHERE file_sha256 = ? ORDER BY transactions DESC, imported_at DESC', [s.sha256]);
  const recorded = s.trades ? recordedTrades(ctx, s.trades.trades) : [];
  return {
    sessionId: s.id,
    fileName: s.fileName,
    format: s.format,
    sheetNames: s.sheets.map((x) => x.name),
    selectedSheet: s.selectedSheet,
    needsMapping: !!s.rows && !s.trades && (s.needsMapping || s.statements.length === 0),
    mapping: s.mapping,
    mappingQuestions: s.detection?.questions ?? [],
    mappingNotes: s.detection?.notes ?? [],
    headers: s.detection?.headers ?? [],
    sampleRows: s.detection?.sampleRows ?? [],
    profileMatch: profile ? { id: String(profile.id), name: String(profile.name) } : null,
    statements: s.statements.map((st, index) => ({
      index,
      accountHint: st.account ?? null,
      periodStart: st.periodStart ?? null,
      periodEnd: st.periodEnd ?? null,
      openingBalanceCents: st.openingBalanceCents ?? null,
      closingBalanceCents: st.closingBalanceCents ?? null,
      openingBalanceDerived: !!st.openingBalanceDerived,
      warnings: st.warnings,
      rejectedRows: st.rejectedRows,
      ocrRequired: !!st.ocrRequired,
      confidence: st.confidence,
      suggestedAccountId: suggestAccount(ctx, st, profile ? str(profile.account_id) : null),
      transactionCount: st.transactions.length,
      importedInto: s.committed.get(index) ?? null,
    })),
    alreadyImported: prior ? { importId: String(prior.id), importedAt: String(prior.imported_at), transactions: Number(prior.transactions) } : null,
    trades: s.trades && { rows: s.trades.trades.map((t, i) => ({ ...t, recorded: !!recorded[i] })), accountNumber: s.trades.accountNumber, suggestedAccountId: brokerageFor(ctx, s.trades.accountNumber) },
  };
}

function useTable(ctx: Ctx, s: Session, rows: string[][]) {
  s.rows = rows;
  s.trades = readBrokerTrades(rows);
  if (s.trades) {
    Object.assign(s, { statements: [], mapping: null, detection: null, profileId: null, needsMapping: false });
    return;
  }
  s.detection = detectMapping(rows);
  let profile = findProfile(ctx, s.detection.signature, s.format);
  // A saved layout that reads every amount as $0.00 points at the wrong column: work it out afresh.
  if (profile?.mapping && everyAmountIsZero(applyMapping(rows, profile.mapping, s.format))) profile = null;
  // So does one that reads a single column where the file has money out and money in side by side.
  if (profile?.mapping?.amountMode === 'single' && s.detection.mapping?.amountMode === 'debit-credit') profile = null;
  s.statements = [];
  if (profile?.mapping) {
    s.profileId = profile.id;
    s.mapping = profile.mapping;
    s.needsMapping = false;
  } else {
    s.profileId = null;
    s.mapping = s.detection.mapping;
    // Unknown layouts are always shown on the mapping screen when something needs confirming.
    s.needsMapping = !s.mapping || s.detection.questions.length > 0;
  }
  if (s.mapping) s.statements = [applyMapping(rows, s.mapping, s.format)];
  if (s.statements.some(everyAmountIsZero)) s.needsMapping = true;
}

/** Read a chosen file and work out what it contains. Nothing is saved yet. */
export async function openImport(ctx: Ctx, fileName: string, bytes: Uint8Array): Promise<ImportSession> {
  prune();
  if (bytes.byteLength === 0) throw new UserError('This file is empty.');
  if (bytes.byteLength > 50 * 1024 * 1024) throw new UserError('This file is larger than 50 MB. Please split it or export a shorter date range.');
  const format = detectFormat(fileName, bytes);
  const s: Session = {
    id: ctx.id(), fileName, bytes, sha256: sha256(bytes), format, sheets: [], selectedSheet: null, rows: null, mapping: null,
    detection: null, statements: [], pdfPages: null, pdfDocs: null, trades: null, profileId: null, needsMapping: false, createdAt: Date.now(), committed: new Map(), documentId: null,
  };
  switch (format) {
    case 'ofx':
    case 'qfx':
      s.statements = parseOfx(decodeText(bytes), format);
      break;
    case 'qif':
      s.statements = parseQif(decodeText(bytes));
      break;
    case 'pdf': {
      const { pages } = await extractPdfText(bytes);
      s.pdfPages = pages;
      // One statement per account when the PDF lists several accounts.
      s.pdfDocs = statementDocs(pages);
      s.statements = parsePdfStatements(pages).map((st, i) => withLearnedBalances(ctx, st, s.pdfDocs?.[i], false));
      break;
    }
    case 'xlsx':
    case 'xls': {
      s.sheets = readSpreadsheet(bytes);
      if (!s.sheets.length) throw new UserError('No data was found in this spreadsheet.');
      s.selectedSheet = s.sheets[0].name;
      useTable(ctx, s, s.sheets[0].rows);
      break;
    }
    default: {
      const rows = readDelimited(decodeText(bytes));
      if (rows.length < 1) throw new UserError('No rows were found in this file.');
      useTable(ctx, s, rows);
    }
  }
  sessions.set(s.id, s);
  return summarise(ctx, s);
}

/** The current state of an open import (used after importing one account from a multi-account file). */
export function importSession(ctx: Ctx, sessionId: string): ImportSession {
  return summarise(ctx, session(sessionId));
}

/** Record the trades in a broker's file, apart from any rows left out. */
export function commitTrades(ctx: Ctx, input: { sessionId: string; accountId: string; skipRows: number[]; sourceDocumentId?: string | null }) {
  const s = session(input.sessionId);
  if (!s.trades) throw new UserError('This file is not a list of share trades.');
  const r = commitBrokerTrades(ctx, {
    trades: s.trades.trades.filter((t) => !input.skipRows.includes(t.sourceRow)), accountId: input.accountId, fileName: s.fileName, sha256: s.sha256, format: s.format, documentId: input.sourceDocumentId ?? null,
  });
  sessions.delete(s.id);
  return r;
}

export function chooseSheet(ctx: Ctx, sessionId: string, sheet: string): ImportSession {
  const s = session(sessionId);
  const t = s.sheets.find((x) => x.name === sheet);
  if (!t) throw new UserError('That worksheet was not found.');
  s.selectedSheet = sheet;
  useTable(ctx, s, t.rows);
  return summarise(ctx, s);
}

export interface MappingInput {
  kinds: ColumnKind[];
  headerRow: number | null;
  firstDataRow: number;
  dateFormat: DateFormat;
  positiveIsCredit: boolean;
}

/** Apply the column mapping chosen or confirmed on the mapping screen. */
export function applyImportMapping(ctx: Ctx, sessionId: string, input: MappingInput): ImportSession {
  const s = session(sessionId);
  if (!s.rows) throw new UserError('This file does not use a column mapping.');
  const mapping = mappingFromKinds(input.kinds, { headerRow: input.headerRow, firstDataRow: input.firstDataRow, dateFormat: input.dateFormat, positiveIsCredit: input.positiveIsCredit });
  const st = applyMapping(s.rows, mapping, s.format);
  if (st.transactions.length === 0) throw new UserError('No transactions could be read with this mapping. Check the date and amount columns.');
  s.mapping = mapping;
  s.statements = [st];
  s.needsMapping = false;
  return summarise(ctx, s);
}

export function currentMappingKinds(sessionId: string): ColumnKind[] {
  const s = session(sessionId);
  if (!s.mapping || !s.detection) return [];
  return mappingKinds(s.mapping, s.detection.columnCount);
}

/* ------------------------------ preview ------------------------------ */

/**
 * Opening and closing balances from a learned layout or the on-device model (learned from earlier
 * statements that reconciled), in place of the built-in reader's when they are found.
 */
function withLearnedBalances(ctx: Ctx, st: ParsedStatement, doc: Doc | undefined, liability: boolean): ParsedStatement {
  if (!doc) return st;
  const l = applyLearning(ctx, 'statement', doc, { opening: st.openingBalanceCents ?? null, closing: st.closingBalanceCents ?? null });
  const out = { ...st, warnings: [...st.warnings] };
  for (const f of ['opening', 'closing'] as const) {
    const src = l.sources[f];
    if (!src || src === 'rules' || l.values[f] === null) continue;
    const printed = Number(l.values[f]);
    const v = liability ? -printed : printed;
    if (f === 'opening') { out.openingBalanceCents = v; out.openingBalanceDerived = false; } else out.closingBalanceCents = v;
    if (src === 'model') out.warnings.push(`The ${f} balance was suggested by what Geranium has learned from your statements — check it against the statement.`);
  }
  if (out.openingBalanceCents != null && out.closingBalanceCents != null) out.warnings = out.warnings.filter((w) => !w.startsWith('Opening and closing balances were not both found'));
  return out;
}

function statementFor(ctx: Ctx, s: Session, index: number, accountId: string): ParsedStatement {
  const acc = ctx.db.get('SELECT type FROM accounts WHERE id = ?', [accountId]);
  if (!acc) throw new UserError('Choose which account this statement belongs to.');
  if (s.format === 'pdf' && s.pdfPages) {
    // Card and loan statements print the amount owed as the balance.
    const liability = isLiability(acc.type as AccountType);
    const st = parsePdfStatements(s.pdfPages, { balanceMeaning: liability ? 'liability' : 'asset' })[index];
    if (!st) throw new UserError('That statement was not found in the file.');
    return withLearnedBalances(ctx, st, s.pdfDocs?.[index], liability);
  }
  const st = s.statements[index];
  if (!st) throw new UserError('That statement was not found in the file.');
  return st;
}

export interface PreviewResult {
  /** The statement's balances for the chosen account (cards and loans: amounts owed are negative). */
  balances: { openingCents: number | null; closingCents: number | null; openingDerived: boolean };
  rows: ImportPreviewRow[];
  reconciliation: ReconciliationDTO;
  counts: { total: number; duplicates: number; possibleDuplicates: number; toStage: number; toPost: number; lowConfidence: number };
}

export function previewImport(ctx: Ctx, sessionId: string, statementIndex: number, accountId: string, balances?: { openingCents: number | null; closingCents: number | null }): PreviewResult {
  const s = session(sessionId);
  const st = statementFor(ctx, s, statementIndex, accountId);
  const settings = getSettings(ctx);
  const txs = st.transactions;
  const stBalances = { openingCents: st.openingBalanceDerived ? null : st.openingBalanceCents ?? null, closingCents: st.closingBalanceCents ?? null, openingDerived: !!st.openingBalanceDerived };
  if (!txs.length) {
    return { balances: stBalances, rows: [], reconciliation: reconcile({ openingCents: null, closingCents: null, transactions: [] }), counts: { total: 0, duplicates: 0, possibleDuplicates: 0, toStage: 0, toPost: 0, lowConfidence: 0 } };
  }
  const dates = txs.map((t) => t.date).sort();
  const existing = ctx.db.all('SELECT id, date, processing_date, amount_cents, original_description, external_id, balance_cents, reference FROM transactions WHERE account_id = ? AND date BETWEEN ? AND ?',
    [accountId, addDays(dates[0], -5), addDays(dates[dates.length - 1], 5)]).map((r) => ({
    id: String(r.id), date: String(r.date), processingDate: str(r.processing_date), amountCents: Number(r.amount_cents), description: String(r.original_description),
    externalId: str(r.external_id), balanceCents: r.balance_cents === null ? null : Number(r.balance_cents), reference: str(r.reference),
  }));
  const dups = findDuplicates(txs, existing);
  const categoriser = makeCategoriser(ctx);
  const names = new Map(listCategories(ctx, true).map((c) => [c.id, c.name]));

  // Possible transfers: matching opposite amounts in other accounts around the same dates.
  const others = ctx.db.all('SELECT id, account_id, date, amount_cents, original_description, category_id FROM transactions WHERE account_id <> ? AND is_transfer = 0 AND date BETWEEN ? AND ?',
    [accountId, addDays(dates[0], -4), addDays(dates[dates.length - 1], 4)]);
  const pairs = findTransferPairs([
    ...txs.map((t, i) => ({ id: `new:${i}`, accountId, date: t.date, amountCents: t.amountCents, description: t.description })),
    ...others.map((r) => ({ id: String(r.id), accountId: String(r.account_id), date: String(r.date), amountCents: Number(r.amount_cents), description: String(r.original_description), isTransferCategory: String(r.category_id ?? '').startsWith('transfers') })),
  ]);
  const transferNew = new Set(pairs.flatMap((p) => [p.outId, p.inId]).filter((x) => x.startsWith('new:')));

  const rows: ImportPreviewRow[] = txs.map((t, i) => {
    const cat = categoriser.suggest({ description: t.description, amountCents: t.amountCents, accountId, sourceColumn: t.sourceColumn });
    const d = dups[i];
    const stageReasons: string[] = [];
    if (settings.staging.lowConfidence && t.confidence !== 'high') stageReasons.push(...(t.issues.length ? t.issues : ['The file reader was not fully sure about this row']));
    if (st.ocrRequired) stageReasons.push('Read with text recognition (OCR) — please check');
    if (settings.staging.allPdf && s.format === 'pdf' && !stageReasons.length) stageReasons.push('Read from a PDF statement — please confirm');
    if (settings.staging.duplicates && d.status === 'possible-duplicate') stageReasons.push(`Possible duplicate of a transaction already imported (${d.reasons.join(', ')})`);
    if (settings.staging.transfers && transferNew.has(`new:${i}`)) stageReasons.push('Could be a transfer between your own accounts');
    if (settings.staging.lowConfidence && cat.confidence === 'low') stageReasons.push(cat.alternatives.length > 1 ? 'Could belong to several categories' : 'No confident category');
    return {
      index: i,
      date: t.date,
      processingDate: t.processingDate ?? null,
      amountCents: t.amountCents,
      description: t.description,
      balanceCents: t.balanceCents ?? null,
      confidence: t.confidence,
      issues: t.issues,
      duplicate: { status: d.status, matchId: d.matchId, reasons: d.reasons },
      suggestedCategoryId: cat.categoryId,
      suggestedCategoryName: cat.categoryId ? names.get(cat.categoryId) ?? null : null,
      categoryConfidence: cat.confidence,
      categoryExplanation: cat.explanation,
      include: d.status !== 'duplicate',
      willStage: stageReasons.length > 0,
      stageReasons,
    };
  });
  const rec = reconcile({
    openingCents: balances?.openingCents ?? st.openingBalanceCents,
    closingCents: balances?.closingCents ?? st.closingBalanceCents,
    openingDerived: balances?.openingCents != null ? false : st.openingBalanceDerived,
    transactions: txs,
  });
  return {
    balances: stBalances,
    rows,
    reconciliation: rec,
    counts: {
      total: rows.length,
      duplicates: rows.filter((r) => r.duplicate.status === 'duplicate').length,
      possibleDuplicates: rows.filter((r) => r.duplicate.status === 'possible-duplicate').length,
      toStage: rows.filter((r) => r.include && r.willStage).length,
      toPost: rows.filter((r) => r.include && !r.willStage).length,
      lowConfidence: rows.filter((r) => r.confidence !== 'high').length,
    },
  };
}

/* ------------------------------ commit ------------------------------ */

export interface CommitInput {
  sessionId: string;
  statementIndex: number;
  accountId: string;
  rows: { index: number; include: boolean; categoryId?: string | null; amountCents?: number; date?: ISODate; description?: string; forceStage?: boolean }[];
  saveProfileName?: string | null;
  sourceDocumentId?: string | null;
  openingCents?: number | null;
  closingCents?: number | null;
}

export interface CommitResult {
  importId: string;
  added: number;
  staged: number;
  skippedDuplicates: number;
  rejectedRows: number;
  reconciliation: ReconciliationDTO;
  /** Accounts in the same file still waiting to be imported (files that hold several accounts). */
  remaining: number;
}

export function commitImport(ctx: Ctx, input: CommitInput): CommitResult {
  const s = session(input.sessionId);
  if (s.committed.has(input.statementIndex)) throw new UserError('This statement has already been imported from this file.');
  const st = statementFor(ctx, s, input.statementIndex, input.accountId);
  const preview = previewImport(ctx, input.sessionId, input.statementIndex, input.accountId, { openingCents: input.openingCents ?? null, closingCents: input.closingCents ?? null });
  const decisions = new Map(input.rows.map((r) => [r.index, r]));
  const importId = ctx.id();
  const now = ctx.now();
  const categoriser = makeCategoriser(ctx);
  let added = 0, staged = 0, skipped = 0;

  // Corrections made on the review screen are applied before reconciling.
  const finalTx = st.transactions.map((t, i) => {
    const d = decisions.get(i);
    return { ...t, amountCents: d?.amountCents ?? t.amountCents, date: d?.date ?? t.date, description: d?.description ?? t.description };
  });
  const included = finalTx.filter((_, i) => decisions.get(i)?.include ?? preview.rows[i].include);
  const rec = reconcile({
    openingCents: input.openingCents ?? st.openingBalanceCents,
    closingCents: input.closingCents ?? st.closingBalanceCents,
    openingDerived: input.openingCents != null ? false : st.openingBalanceDerived,
    // Reconcile against everything on the statement, including rows already imported earlier.
    transactions: finalTx,
  });

  ctx.db.tx(() => {
    let profileId = s.profileId;
    if (input.saveProfileName && s.mapping) {
      const sig = s.detection?.signature ?? '';
      profileId = profileId ?? ctx.id();
      ctx.db.run(`INSERT INTO import_profiles(id, name, format, signature, mapping, account_id, created_at, last_used_at) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, mapping = excluded.mapping, account_id = excluded.account_id, last_used_at = excluded.last_used_at`,
        [profileId, input.saveProfileName.trim(), s.format === 'xls' || s.format === 'xlsx' ? 'xlsx' : 'csv', sig, JSON.stringify(s.mapping), input.accountId, now, now]);
    } else if (profileId) {
      ctx.db.run('UPDATE import_profiles SET last_used_at = ? WHERE id = ?', [now, profileId]);
    }
    ctx.db.run(`INSERT INTO imports(id, account_id, file_name, file_sha256, format, profile_id, document_id, imported_at, period_start, period_end,
        opening_balance_cents, closing_balance_cents, reconciliation, row_count, rejected_count, rejected, warnings, ocr_required)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [importId, input.accountId, s.fileName, s.sha256, s.format, profileId, input.sourceDocumentId ?? null, now, st.periodStart ?? null, st.periodEnd ?? null,
        rec.openingCents, rec.closingCents, JSON.stringify(rec), st.transactions.length, st.rejectedRows.length, JSON.stringify(st.rejectedRows), JSON.stringify(st.warnings), st.ocrRequired ? 1 : 0]);
    if (input.sourceDocumentId) ctx.db.run("INSERT OR IGNORE INTO document_links(document_id, entity, entity_id) VALUES(?, 'import', ?)", [input.sourceDocumentId, importId]);

    st.transactions.forEach((orig, i) => {
      const p = preview.rows[i];
      const d = decisions.get(i);
      const include = d?.include ?? p.include;
      if (!include) {
        if (p.duplicate.status === 'duplicate') skipped++;
        return;
      }
      const t = finalTx[i];
      const corrected = !!d && (d.amountCents !== undefined || d.date !== undefined || d.description !== undefined);
      const reasons = [...p.stageReasons];
      if (p.duplicate.status === 'duplicate') reasons.push('You chose to keep this even though it matches a transaction already imported');
      if (d?.forceStage && !reasons.length) reasons.push('You chose to review this later');
      const userCat = d?.categoryId !== undefined;
      const categoryId = userCat ? d!.categoryId ?? null : p.suggestedCategoryId;
      // A category chosen on the review screen resolves the "no confident category" reason.
      const finalReasons = userCat && categoryId ? reasons.filter((r) => !/category/i.test(r)) : reasons;
      // Nothing is approved without a category.
      if (!categoryId && !finalReasons.some((r) => /categor/i.test(r))) finalReasons.push(NEEDS_CATEGORY);
      const status = finalReasons.length ? 'staged' : 'posted';
      const cat = categoriser.suggest({ description: t.description, amountCents: t.amountCents, accountId: input.accountId, sourceColumn: t.sourceColumn });
      const id = ctx.id();
      ctx.db.run(`INSERT INTO transactions(id, account_id, date, processing_date, amount_cents, original_description, clean_description, payee, category_id,
          category_source, rule_id, category_explanation, income_type, import_id, source_row, external_id, reference, balance_cents, original_data, status,
          review_reasons, confidence, duplicate_of, user_modified, created_at, updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, input.accountId, t.date, t.processingDate ?? null, t.amountCents, orig.description, cleanDescription(t.description), orig.payee ?? guessPayee(t.description), categoryId,
          userCat ? 'user' : categoryId ? cat.source : null, userCat ? null : cat.ruleId, userCat ? 'Categorised by you during import' : categoryId ? cat.explanation : null,
          userCat ? null : cat.incomeType, importId, orig.sourceRow, orig.externalId ?? null, orig.reference ?? null, orig.balanceCents ?? null,
          JSON.stringify({ row: orig.raw, file: s.fileName, format: s.format }), status, JSON.stringify(finalReasons), t.confidence,
          p.duplicate.matchId, corrected ? 1 : 0, now, now]);
      if (corrected) {
        if (d!.amountCents !== undefined && d!.amountCents !== orig.amountCents) recordChange(ctx, 'transaction', id, 'amountCents', orig.amountCents, d!.amountCents, 'Corrected on the import review screen');
        if (d!.date !== undefined && d!.date !== orig.date) recordChange(ctx, 'transaction', id, 'date', orig.date, d!.date, 'Corrected on the import review screen');
        if (d!.description !== undefined && d!.description !== orig.description) recordChange(ctx, 'transaction', id, 'description', orig.description, d!.description, 'Corrected on the import review screen');
      }
      recordChange(ctx, 'transaction', id, 'categoryId', null, categoryId ? ctx.db.scalar('SELECT name FROM categories WHERE id = ?', [categoryId]) : 'Uncategorised', userCat ? 'Chosen during import' : `Imported as: ${cat.explanation}`);
      if (cat.ruleId && !userCat) ctx.db.run('UPDATE rules SET hit_count = hit_count + 1 WHERE id = ?', [cat.ruleId]);
      if (status === 'staged') staged++;
      else added++;
    });
    if (rec.closingCents !== null && st.periodEnd) {
      addBalance(ctx, input.accountId, st.periodEnd, rec.closingCents, 'imported', rec.status === 'reconciled' ? 'Statement closing balance (reconciled)' : 'Statement closing balance', importId);
    } else {
      const last = everyAmountIsZero({ transactions: included }) ? undefined : [...included].reverse().find((t) => t.balanceCents != null);
      if (last) addBalance(ctx, input.accountId, last.date, last.balanceCents as number, 'imported', 'Running balance on the last imported row', importId);
    }
    ctx.db.run('UPDATE imports SET added_count = ?, staged_count = ?, duplicate_count = ? WHERE id = ?', [added, staged, skipped, importId]);
  });
  // A PDF statement that reconciles confirms its balances: learn where they are printed.
  const doc = s.format === 'pdf' ? s.pdfDocs?.[input.statementIndex] : undefined;
  if (doc && rec.status === 'reconciled') {
    const openingKnown = input.openingCents != null || !st.openingBalanceDerived;
    learnFrom(ctx, 'statement', doc, {
      opening: openingKnown && rec.openingCents !== null ? Math.abs(rec.openingCents) : null,
      closing: rec.closingCents !== null ? Math.abs(rec.closingCents) : null,
    }, String(ctx.db.scalar('SELECT name FROM accounts WHERE id = ?', [input.accountId]) ?? 'Statement'));
  }
  s.committed.set(input.statementIndex, input.accountId);
  // A file with several accounts stays open until every account in it has been imported.
  const remaining = s.statements.filter((x, i) => !s.committed.has(i) && x.transactions.length > 0).length;
  if (remaining === 0) sessions.delete(input.sessionId);
  ctx.changed('transactions');
  ctx.changed('accounts');
  return { importId, added, staged, skippedDuplicates: skipped, rejectedRows: st.rejectedRows.length, reconciliation: rec, remaining };
}

export interface CommitAllResult {
  results: (CommitResult & { statementIndex: number; accountId: string })[];
}

/**
 * Import every account section of a multi-account statement into its matched account in one go.
 * Each section is checked exactly as on the review screen (duplicates, reconciliation, rows that
 * need a look still wait in the Review inbox).
 */
export function commitImportAll(ctx: Ctx, input: { sessionId: string; items: { statementIndex: number; accountId: string }[]; sourceDocumentId?: string | null }): CommitAllResult {
  const s = session(input.sessionId);
  const seen = new Set<number>();
  for (const it of input.items) {
    if (seen.has(it.statementIndex)) throw new UserError('Each statement in the file can only be imported once.');
    seen.add(it.statementIndex);
    if (!s.statements[it.statementIndex]) throw new UserError('That statement was not found in the file.');
    if (s.committed.has(it.statementIndex)) throw new UserError('One of these statements has already been imported from this file.');
    if (!ctx.db.get('SELECT id FROM accounts WHERE id = ?', [it.accountId])) throw new UserError('Choose an account for every statement you want to import.');
  }
  const results: CommitAllResult['results'] = [];
  for (const it of input.items) {
    const preview = previewImport(ctx, input.sessionId, it.statementIndex, it.accountId);
    const r = commitImport(ctx, {
      sessionId: input.sessionId, statementIndex: it.statementIndex, accountId: it.accountId, sourceDocumentId: input.sourceDocumentId ?? null,
      rows: preview.rows.map((x) => ({ index: x.index, include: x.include })),
    });
    results.push({ ...r, statementIndex: it.statementIndex, accountId: it.accountId });
  }
  return { results };
}

/* ------------------------------ import history ------------------------------ */

export function listImports(ctx: Ctx) {
  return ctx.db.all('SELECT i.*, a.name AS account_name, (SELECT COUNT(*) FROM trades t WHERE t.import_id = i.id) AS trade_count FROM imports i JOIN accounts a ON a.id = i.account_id ORDER BY i.imported_at DESC').map((r) => ({
    id: String(r.id),
    accountId: String(r.account_id),
    accountName: String(r.account_name),
    fileName: String(r.file_name),
    format: String(r.format),
    importedAt: String(r.imported_at),
    periodStart: str(r.period_start),
    periodEnd: str(r.period_end),
    added: Number(r.added_count),
    /** How many share trades it added (0 for bank statements). */
    trades: Number(r.trade_count),
    staged: Number(r.staged_count),
    duplicates: Number(r.duplicate_count),
    rejected: Number(r.rejected_count),
    rejectedRows: json<{ sourceRow: number; reason: string; raw: string }[]>(r.rejected, []),
    warnings: json<string[]>(r.warnings, []),
    reconciliation: json<ReconciliationDTO | null>(r.reconciliation, null),
    documentId: str(r.document_id),
    ocrRequired: bool(r.ocr_required),
  }));
}

/** Check an earlier import again, optionally with balances typed from the paper statement. */
export function reReconcile(ctx: Ctx, importId: string, openingCents: number | null, closingCents: number | null): ReconciliationDTO {
  const imp = ctx.db.get('SELECT * FROM imports WHERE id = ?', [importId]);
  if (!imp) throw new UserError('That import no longer exists.');
  const txs = ctx.db.all('SELECT date, amount_cents, original_description, balance_cents FROM transactions WHERE import_id = ? ORDER BY date, source_row', [importId]);
  const rec = reconcile({
    openingCents: openingCents ?? (imp.opening_balance_cents === null ? null : Number(imp.opening_balance_cents)),
    closingCents: closingCents ?? (imp.closing_balance_cents === null ? null : Number(imp.closing_balance_cents)),
    transactions: txs.map((t) => ({ date: String(t.date), amountCents: Number(t.amount_cents), description: String(t.original_description), balanceCents: t.balance_cents === null ? null : Number(t.balance_cents), issues: [] })),
  });
  ctx.db.run('UPDATE imports SET reconciliation = ?, opening_balance_cents = ?, closing_balance_cents = ? WHERE id = ?', [JSON.stringify(rec), rec.openingCents, rec.closingCents, importId]);
  ctx.changed('imports');
  return rec;
}

/** Remove everything an import added (transactions and balances). */
export function undoImport(ctx: Ctx, importId: string): { removed: number } {
  const imp = ctx.db.get('SELECT file_name FROM imports WHERE id = ?', [importId]);
  if (!imp) throw new UserError('That import no longer exists.');
  let removed = 0;
  ctx.db.tx(() => {
    const ids = ctx.db.all('SELECT id, transfer_id FROM transactions WHERE import_id = ?', [importId]);
    for (const t of ids) {
      if (t.transfer_id) {
        // The other side of the transfer (in another import) loses its category, so it goes
        // back to the review inbox.
        for (const other of ctx.db.all('SELECT id FROM transactions WHERE transfer_id = ? AND import_id IS NOT ?', [t.transfer_id, importId])) {
          returnToInbox(ctx, String(other.id), `The other side of this transfer was removed when an import was undone — choose a category`);
        }
        ctx.db.run("UPDATE transactions SET is_transfer = 0, transfer_id = NULL, category_id = NULL, category_source = NULL, category_explanation = 'Transfer link removed — please choose a category' WHERE transfer_id = ? AND import_id IS NOT ?", [t.transfer_id, importId]);
        ctx.db.run('DELETE FROM transfers WHERE id = ?', [t.transfer_id]);
      }
    }
    removed = ids.length + undoTradeImport(ctx, importId);
    ctx.db.run('DELETE FROM transactions WHERE import_id = ?', [importId]);
    ctx.db.run('DELETE FROM balance_snapshots WHERE import_id = ?', [importId]);
    ctx.db.run('DELETE FROM imports WHERE id = ?', [importId]);
    recordChange(ctx, 'import', importId, 'undone', String(imp.file_name), `${removed} ${ids.length ? 'transactions' : 'trades'} removed`, 'Import undone by you');
  });
  ctx.changed('transactions');
  ctx.changed('accounts');
  return { removed };
}

export function listProfiles(ctx: Ctx) {
  return ctx.db.all('SELECT p.*, a.name AS account_name FROM import_profiles p LEFT JOIN accounts a ON a.id = p.account_id ORDER BY p.name').map((r) => ({
    id: String(r.id), name: String(r.name), format: String(r.format), accountName: str(r.account_name), createdAt: String(r.created_at), lastUsedAt: str(r.last_used_at),
  }));
}

export function deleteProfile(ctx: Ctx, id: string): void {
  ctx.db.run('DELETE FROM import_profiles WHERE id = ?', [id]);
  ctx.changed('imports');
}

/* ------------------------------ review inbox ------------------------------ */

export function inbox(ctx: Ctx): { rows: TransactionDTO[]; count: number; byReason: Record<string, number> } {
  const rows = toDTOs(ctx, ctx.db.all("SELECT * FROM transactions WHERE status = 'staged' ORDER BY date DESC"));
  const byReason: Record<string, number> = {};
  for (const r of rows) for (const reason of r.reviewReasons) {
    const key = reason.startsWith('Possible duplicate') ? 'Possible duplicate' : reason.split(' (')[0];
    byReason[key] = (byReason[key] ?? 0) + 1;
  }
  return { rows, count: rows.length, byReason };
}

/**
 * Approve staged transactions. Every approved transaction needs a category (or is a transfer, or
 * is split into categorised parts); any without one stay in the inbox and are counted in
 * needsCategory.
 */
export function approveStaged(ctx: Ctx, ids: string[], categoryId?: string | null): { approved: number; needsCategory: number } {
  let approved = 0;
  let needsCategory = 0;
  ctx.db.tx(() => {
    for (const id of ids) {
      const cur = ctx.db.get("SELECT review_reasons, category_id, is_transfer FROM transactions WHERE id = ? AND status = 'staged'", [id]);
      if (!cur) continue;
      const finalCategory = categoryId !== undefined ? categoryId : str(cur.category_id);
      const split = (ctx.db.scalar<number>('SELECT COUNT(*) FROM transaction_splits WHERE transaction_id = ?', [id]) ?? 0) > 0;
      const splitMissing = split && (ctx.db.scalar<number>('SELECT COUNT(*) FROM transaction_splits WHERE transaction_id = ? AND category_id IS NULL', [id]) ?? 0) > 0;
      if ((!finalCategory && !bool(cur.is_transfer) && !split) || splitMissing) {
        needsCategory++;
        continue;
      }
      if (categoryId !== undefined && categoryId !== cur.category_id) {
        recordChange(ctx, 'transaction', id, 'categoryId', ctx.db.scalar('SELECT name FROM categories WHERE id = ?', [str(cur.category_id)]), ctx.db.scalar('SELECT name FROM categories WHERE id = ?', [categoryId]), 'Chosen in the review inbox');
        ctx.db.run("UPDATE transactions SET category_id = ?, category_source = 'user', category_explanation = 'Categorised by you' WHERE id = ?", [categoryId, id]);
      }
      recordChange(ctx, 'transaction', id, 'status', 'staged', 'posted', `Approved in the review inbox (was: ${json<string[]>(cur.review_reasons, []).join('; ')})`);
      ctx.db.run("UPDATE transactions SET status = 'posted', updated_at = ? WHERE id = ?", [ctx.now(), id]);
      approved++;
    }
  });
  ctx.changed('transactions');
  return { approved, needsCategory };
}

/** Approve everything in the inbox whose only question was about the category, where a category is now set. */
export function approveObvious(ctx: Ctx): { approved: number; needsCategory: number } {
  const ids = ctx.db.all("SELECT id, review_reasons, category_id, confidence FROM transactions WHERE status = 'staged'")
    .filter((r) => r.category_id && r.confidence === 'high' && json<string[]>(r.review_reasons, []).every((x) => /category|categories|PDF statement — please confirm/i.test(x)))
    .map((r) => String(r.id));
  return approveStaged(ctx, ids);
}

/** Staged rows the user rejects are removed — they never became part of the financial history. */
export function rejectStaged(ctx: Ctx, ids: string[]): { removed: number } {
  let removed = 0;
  ctx.db.tx(() => {
    for (const id of ids) {
      const r = ctx.db.get("SELECT import_id, original_description FROM transactions WHERE id = ? AND status = 'staged'", [id]);
      if (!r) continue;
      ctx.db.run('DELETE FROM transactions WHERE id = ?', [id]);
      recordChange(ctx, 'import', String(r.import_id ?? ''), 'rejected-row', String(r.original_description), null, 'Rejected in the review inbox');
      removed++;
    }
  });
  ctx.changed('transactions');
  return { removed };
}
