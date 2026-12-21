import { describe, expect, it } from 'vitest';
import { testCtx, enc } from '../helpers/ctx';
import { listCategories, saveAccount, seedDefaults, updateSettings, getSettings } from '@main/services/core';
import { approveStaged, commitImport, inbox, openImport, previewImport, undoImport } from '@main/services/imports';
import { addManualTransaction, getTransaction, linkTransfer, listTransactions, setSplits, transactionHistory, unlinkTransfer, updateTransaction } from '@main/services/transactions';
import { dataWarnings } from '@main/services/insights';
import { matchesSearch, parseSearch, type SearchableTx } from '@domain/search';

type TestCtx = Awaited<ReturnType<typeof testCtx>>;

function posted(ctx: TestCtx, accountId: string, description: string, amountCents: number, categoryId: string | null): string {
  const t = addManualTransaction(ctx, { accountId, date: '2026-09-01', amountCents, description, categoryId: 'shopping.general' });
  ctx.db.run('UPDATE transactions SET category_id = ? WHERE id = ?', [categoryId, t.id]);
  return t.id;
}

describe('every approved transaction has a category', () => {
  it('removes the old "Uncategorised" category and sends its transactions to the review inbox', async () => {
    const ctx = await testCtx();
    const acc = saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
    // Data from before 0.9.2, when "Other › Uncategorised" existed.
    ctx.db.run("INSERT INTO categories(id, parent_id, name, kind, nature, is_default, sort_order) VALUES('other.uncategorised', 'other', 'Uncategorised', 'expense', 'variable', 1, 999)");
    const tx = posted(ctx, acc, 'MYSTERY SHOP', -1500, 'other.uncategorised');
    const now = ctx.now();
    ctx.db.run("INSERT INTO rules(id, field, match_type, pattern, direction, category_id, source, priority, enabled, created_at) VALUES('r1', 'description', 'contains', 'MYSTERY', 'any', 'other.uncategorised', 'user', 0, 1, ?)", [now]);
    ctx.db.run("INSERT INTO rules(id, field, match_type, pattern, direction, category_id, income_type, source, priority, enabled, created_at) VALUES('r2', 'description', 'contains', 'ODD JOBS', 'in', 'other.uncategorised', 'other', 'user', 0, 1, ?)", [now]);
    ctx.db.run("INSERT INTO budgets(id, name, method, frequency, created_at) VALUES('b1', 'Budget', 'manual', 'monthly', ?)", [now]);
    ctx.db.run("INSERT INTO budget_lines(id, budget_id, category_id, amount_cents) VALUES('bl1', 'b1', 'other.uncategorised', 5000)");
    ctx.db.run("INSERT INTO bills(id, name, amount_cents, frequency, next_due, category_id, created_at) VALUES('bill1', 'Something', 1000, 'monthly', '2026-10-01', 'other.uncategorised', ?)", [now]);

    seedDefaults(ctx);

    expect(listCategories(ctx, true).some((c) => c.id === 'other.uncategorised')).toBe(false);
    expect(getTransaction(ctx, tx)).toMatchObject({ status: 'staged', categoryId: null, reviewReasons: ['Needs a category'] });
    expect(transactionHistory(ctx, tx).map((h) => h.reason)).toEqual(expect.arrayContaining(['The "Uncategorised" category was removed', 'Moved to the review inbox: every approved transaction needs a category']));
    expect(ctx.db.get("SELECT id FROM rules WHERE id = 'r1'")).toBeUndefined(); // did nothing else
    expect(ctx.db.get("SELECT category_id, income_type FROM rules WHERE id = 'r2'")).toEqual({ category_id: null, income_type: 'other' });
    expect(ctx.db.get("SELECT id FROM budget_lines WHERE id = 'bl1'")).toBeUndefined();
    expect(ctx.db.scalar("SELECT category_id FROM bills WHERE id = 'bill1'")).toBeNull();
    expect(inbox(ctx).byReason).toEqual({ 'Needs a category': 1 });
  });

  it('moves approved transactions with no category to the inbox; transfers and split ones stay', async () => {
    const ctx = await testCtx();
    const acc = saveAccount(ctx, { name: 'Household', type: 'transaction' });
    const plain = posted(ctx, acc, 'ONLINE PAYMENT OUT REF:EXAMPLE', -300, null);
    const fine = posted(ctx, acc, 'COLES 4411', -6700, 'food.groceries');
    const split = posted(ctx, acc, 'BIG STORE', -1000, 'shopping.general');
    setSplits(ctx, split, [{ categoryId: 'shopping.general', amountCents: -600 }, { categoryId: 'shopping.household', amountCents: -400 }]);
    ctx.db.run('UPDATE transactions SET category_id = NULL WHERE id = ?', [split]);
    expect(dataWarnings(ctx).some((w) => /no category/.test(w.message))).toBe(true);
    seedDefaults(ctx);
    expect(getTransaction(ctx, plain).status).toBe('staged');
    expect(getTransaction(ctx, fine).status).toBe('posted');
    expect(getTransaction(ctx, split).status).toBe('posted');
    expect(dataWarnings(ctx).some((w) => /no category/.test(w.message))).toBe(false);
  });

  it('cannot approve, clear, split or add a transaction without a category', async () => {
    const ctx = await testCtx();
    const acc = saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
    const id = posted(ctx, acc, 'COLES 4411', -6700, 'food.groceries');
    expect(() => updateTransaction(ctx, id, { categoryId: null })).toThrow(/needs a category/);
    expect(() => setSplits(ctx, id, [{ categoryId: 'food.groceries', amountCents: -6000 }, { categoryId: null, amountCents: -700 }])).toThrow(/each part/);
    expect(() => addManualTransaction(ctx, { accountId: acc, date: '2026-09-02', amountCents: -500, description: 'QWXZ 123' })).toThrow(/Choose a category/);

    ctx.db.run("UPDATE transactions SET status = 'staged', category_id = NULL, review_reasons = '[\"Read from a PDF statement — please confirm\"]' WHERE id = ?", [id]);
    expect(approveStaged(ctx, [id])).toEqual({ approved: 0, needsCategory: 1 });
    expect(approveStaged(ctx, [id], null)).toEqual({ approved: 0, needsCategory: 1 });
    expect(approveStaged(ctx, [id], 'food.groceries')).toEqual({ approved: 1, needsCategory: 0 });
    expect(getTransaction(ctx, id).status).toBe('posted');
  });

  it('imports with no category always wait in the inbox, even with the other review checks off', async () => {
    const ctx = await testCtx();
    const acc = saveAccount(ctx, { name: 'Everyday', type: 'transaction' });
    updateSettings(ctx, { staging: { ...getSettings(ctx).staging, lowConfidence: false, allPdf: false, duplicates: false, transfers: false } });
    const s = await openImport(ctx, 'x.csv', enc('Date,Description,Amount\n01/09/2026,QWXZ 123,-10.00\n02/09/2026,WOOLWORTHS 1234 NORTH LAKES,-55.00'));
    const p = previewImport(ctx, s.sessionId, 0, acc);
    commitImport(ctx, { sessionId: s.sessionId, statementIndex: 0, accountId: acc, rows: p.rows.map((x) => ({ index: x.index, include: true })) });
    expect(listTransactions(ctx, { status: 'posted' }).rows.map((t) => t.cleanDescription)).toEqual([expect.stringMatching(/WOOLWORTHS/)]);
    expect(inbox(ctx).rows).toMatchObject([{ reviewReasons: ['Needs a category'] }]);
  });

  it('a transfer that is unlinked, or loses its other side in an undone import, goes back to the inbox', async () => {
    const ctx = await testCtx();
    const a = saveAccount(ctx, { name: 'Household', type: 'transaction' });
    const b = saveAccount(ctx, { name: 'Savings', type: 'transaction' });
    const out = posted(ctx, a, 'ONLINE PAYMENT OUT REF:SAMPLE', -2500, null);
    const inn = posted(ctx, b, 'ONLINE PAYMENT IN REF:SAMPLE', 2500, null);
    unlinkTransfer(ctx, linkTransfer(ctx, out, inn));
    for (const id of [out, inn]) expect(getTransaction(ctx, id)).toMatchObject({ status: 'staged', categoryId: null, reviewReasons: ['Needs a category'] });

    const kept = posted(ctx, a, 'ONLINE PAYMENT OUT REF:SHARED', -5000, null);
    const s = await openImport(ctx, 'y.csv', enc('Date,Description,Amount\n01/09/2026,ONLINE PAYMENT IN REF:SHARED,50.00'));
    const p = previewImport(ctx, s.sessionId, 0, b);
    commitImport(ctx, { sessionId: s.sessionId, statementIndex: 0, accountId: b, rows: p.rows.map((x) => ({ index: x.index, include: true, categoryId: 'shopping.general' })) });
    const imported = ctx.db.get<{ id: string; import_id: string }>("SELECT id, import_id FROM transactions WHERE original_description = 'ONLINE PAYMENT IN REF:SHARED'")!;
    ctx.db.run("UPDATE transactions SET status = 'posted' WHERE id = ?", [imported.id]);
    linkTransfer(ctx, kept, imported.id);
    undoImport(ctx, imported.import_id);
    expect(getTransaction(ctx, kept)).toMatchObject({ status: 'staged', categoryId: null, isTransfer: false });
  });
});

describe('search matches part of a word', () => {
  const base: SearchableTx = { date: '2026-09-01', amountCents: -300, description: 'ONLINE PAYMENT OUT REF:EXAMPLE', accountName: 'Household', tags: ['weekly-shop'], categoryName: null, categoryPath: [], categoryId: null };
  const find = (q: string, t: SearchableTx) => matchesSearch(t, parseSearch(q, '2026-12-21', ['Groceries', 'Food'], ['Household']).filter);
  it('finds transactions with no category from part of "uncategorised"', () => {
    for (const q of ['uncategorised', 'uncategor', 'uncat', 'no category']) expect(find(q, base)).toBe(true);
    expect(find('uncategor', { ...base, categoryId: 'food.groceries', categoryName: 'Groceries', categoryPath: ['Groceries', 'Food'] })).toBe(false);
  });
  it('matches part of a category, its group, the account and tags', () => {
    const groceries = { ...base, description: 'COLES 4411', categoryId: 'food.groceries', categoryName: 'Groceries', categoryPath: ['Groceries', 'Food'] };
    expect(find('groc', groceries)).toBe(true);
    expect(find('foo', groceries)).toBe(true);
    expect(find('househo', groceries)).toBe(true);
    expect(find('weekl', groceries)).toBe(true);
    expect(find('paym', base)).toBe(true);
    expect(find('woolw', groceries)).toBe(false);
  });
});
