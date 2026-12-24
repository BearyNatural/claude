import { ISODate } from '../dates';
import { Cents, parseMoney, roundCents } from '../money';
import { detectDateFormat, parseDateAs } from './dateFormats';

/**
 * Share trades exported by a broker (contract notes, confirmations or trade history).
 *
 * These are not bank statements: there is no running balance, and each row is made up of the
 * shares themselves plus brokerage and GST. A purchase costs shares + fees; a sale pays shares − fees.
 */

export interface BrokerTrade {
  sourceRow: number;
  date: ISODate | null;
  settlementDate: ISODate | null;
  code: string;
  type: 'buy' | 'sell' | null;
  quantity: number;
  /** Price per unit in cents, with fractions of a cent, worked back from the trade's total. */
  unitPriceCents: number;
  /** The shares alone: units × price. */
  valueCents: Cents;
  /** Brokerage and any other fees, without the GST where the file lists it separately. */
  brokerageCents: Cents;
  gstCents: Cents;
  /** What was paid (purchase) or received (sale), fees included. */
  totalCents: Cents;
  /** The broker's confirmation or contract note number. */
  reference: string | null;
  /** Why this row can't be imported; empty when it can. */
  problems: string[];
}

export interface BrokerTradeList {
  trades: BrokerTrade[];
  accountNumber: string | null;
}

const tidy = (h: string) => h.toLowerCase().replace(/[^a-z0-9#/+&]+/g, ' ').trim();

function tradeType(text: string): 'buy' | 'sell' | null {
  const t = text.trim().toLowerCase();
  if (/^b$|^buy|^bought|purchase/.test(t)) return 'buy';
  if (/^s$|^sell|^sold|^sale/.test(t)) return 'sell';
  return null;
}

/** A purchase or sale as a cash account describes it: "Bght 400 XYZ @ 2.0000 AUD 1001". */
export function readTradeDescription(text: string): { type: 'buy' | 'sell'; code: string; quantity: number; unitPriceCents: number; reference: string | null } | null {
  const m = text.match(/\b(bght|bought|buy|sold|sell)\s+([\d,]+(?:\.\d+)?)\s+([A-Z0-9]{2,7})\s+@\s*\$?([\d,]+(?:\.\d+)?)(?:\s*[A-Z]{3}\b)?(?:\s+([A-Z]*\d+))?/i);
  if (!m) return null;
  return { type: /^s/i.test(m[1]) ? 'sell' : 'buy', code: m[3].toUpperCase(), quantity: decimal(m[2]) ?? 0, unitPriceCents: (decimal(m[4]) ?? 0) * 100, reference: m[5] ?? null };
}

/** A plain number that may carry a currency: "1.7367 AUD", "$0.065", "1,200". */
function decimal(text: string | undefined): number | null {
  const s = (text ?? '').replace(/[$,\s]/g, '').replace(/^[A-Z]{3}|[A-Z]{3}$/gi, '');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : null;
}

function columns(header: string[]) {
  const heads = header.map(tidy);
  const used = new Set<number>();
  const pick = (...tries: RegExp[]) => {
    for (const re of tries) {
      const i = heads.findIndex((h, c) => !used.has(c) && re.test(h));
      if (i >= 0) { used.add(i); return i; }
    }
    return -1;
  };
  const pickAll = (re: RegExp) => heads.map((h, c) => (!used.has(c) && re.test(h) ? c : -1)).filter((c) => c >= 0).map((c) => { used.add(c); return c; });
  // The most specific headings first, so a looser pattern can't take them.
  const col = {
    reverses: pick(/revers|cancel/),
    settlement: pick(/settle\w* date|^settlement$/),
    date: pick(/^(trade|transaction|contract|execut\w*|order) date$/, /^date$/, /^(?!as at).*date/),
    account: pick(/^(trading |broker )?account( (no|number|#|id))?$/),
    reference: pick(/confirmation|contract note/, /^(trade|order|transaction) (no|number|id|#|ref\w*)$/, /^ref/),
    brokerage: pick(/brokerage|commission/),
    gst: pick(/\bgst\b/),
    otherFees: pickAll(/stamp ?duty|other ?(charge|fee|cost)|application fee|^(exchange |clearing )?fees?$/),
    discount: pick(/discount|rebate/),
    type: pick(/^((order|trade|transaction) )?(type|side|action)$/, /^(buy|b) ?\/ ?(sell|s)$/, /^(transaction|order)$/),
    code: pick(/^(asx |security |stock |instrument |share )?(code|symbol|ticker)$/, /^(asx ?code|security|stock|instrument)$/),
    quantity: pick(/quantity|\bqty\b|\bunits\b|volume/, /^(no of |number of )?shares$/),
    average: pick(/^av(era)?g/),
    price: pick(/^(unit |trade |execution |share )?price/, /price/),
    rate: pick(/(exch\w*|fx) rate/),
    currency: pick(/^(currency|ccy)$/),
    total: pick(/consideration/, /^(net|total)\b/, /^settlement (amount|value)/, /^(amount|value)$/),
  };
  if (col.price < 0) col.price = col.average;
  return { col, brokerageIncludesGst: col.brokerage >= 0 && /gst/.test(heads[col.brokerage]) };
}

/** The trades in a table, or null when it is not a broker's list of trades. */
export function readBrokerTrades(rows: string[][]): BrokerTradeList | null {
  for (let h = 0; h < Math.min(rows.length - 1, 25); h++) {
    const { col, brokerageIncludesGst } = columns(rows[h]);
    if (col.date < 0 || col.code < 0 || col.type < 0 || col.quantity < 0 || (col.price < 0 && col.total < 0)) continue;
    // Totals and blank lines have neither a security nor a buy/sell.
    const data = rows.map((r, i) => ({ r, sourceRow: i + 1 })).slice(h + 1).filter(({ r }) => (r[col.code] ?? '').trim() && (r[col.type] ?? '').trim());
    if (!data.length || data.filter(({ r }) => tradeType(r[col.type])).length < data.length * 0.8) continue;

    const cell = (r: string[], c: number) => (c >= 0 ? (r[c] ?? '').trim() : '');
    const cents = (r: string[], c: number) => Math.abs(parseMoney(cell(r, c))?.cents ?? 0);
    const format = detectDateFormat(data.map(({ r }) => cell(r, col.date)).filter(Boolean))?.format ?? 'DMY';
    const number = (text: string) => (/[1-9A-Z]/i.test(text) ? text : '');

    const trades = data.map(({ r, sourceRow }): BrokerTrade => {
      const problems: string[] = [];
      const date = parseDateAs(cell(r, col.date), format);
      const type = tradeType(cell(r, col.type));
      const quantity = Math.abs(decimal(cell(r, col.quantity)) ?? 0);
      const price = decimal(cell(r, col.price));
      if (!date) problems.push('no trade date');
      if (!type) problems.push(`“${cell(r, col.type)}” is not a purchase or a sale`);
      if (!quantity) problems.push('no number of units');

      const gstCents = cents(r, col.gst);
      const fees = cents(r, col.brokerage) + col.otherFees.reduce((a, c) => a + cents(r, c), 0) - cents(r, col.discount);
      const brokerageCents = brokerageIncludesGst ? fees - gstCents : fees;
      const costs = brokerageCents + gstCents;
      const sign = type === 'sell' ? -1 : 1;
      const expected = price === null ? null : quantity * Math.abs(price) * 100;
      const printed = parseMoney(cell(r, col.total));
      let mismatch = false;
      let valueCents = expected === null ? 0 : roundCents(expected);
      if (printed) {
        // The total normally includes the fees; some brokers print it before them.
        const total = Math.abs(printed.cents);
        const net = total - sign * costs;
        valueCents = expected !== null && Math.abs(total - expected) < Math.abs(net - expected) ? total : net;
        // Average prices are rounded, so a small difference is normal and the broker's total is used.
        if (expected !== null && Math.abs(valueCents - expected) > Math.max(100, expected * 0.01)) {
          mismatch = true;
          problems.push('the total does not match units × price');
        }
      } else if (price === null) problems.push('no price or total');

      const foreign = [cell(r, col.currency), cell(r, col.price), cell(r, col.average)].map((t) => t.match(/[A-Z]{3}$/i)?.[0].toUpperCase()).find((c) => c && c !== 'AUD');
      const rate = decimal(cell(r, col.rate));
      if (foreign || (rate !== null && rate !== 0 && rate !== 1)) problems.push('not in Australian dollars, so record it by hand');
      const reverses = number(cell(r, col.reverses));
      if (reverses) problems.push(`cancels confirmation ${reverses}`);

      return {
        sourceRow, date, settlementDate: col.settlement >= 0 ? parseDateAs(cell(r, col.settlement), format) : null, code: cell(r, col.code).toUpperCase(), type, quantity,
        unitPriceCents: mismatch ? Math.abs(price ?? 0) * 100 : quantity ? valueCents / quantity : 0, valueCents, brokerageCents, gstCents, totalCents: valueCents + sign * costs,
        reference: number(cell(r, col.reference)) || null, problems,
      };
    });
    // A cancelled trade is left out along with the row that cancels it.
    data.forEach(({ r }) => {
      const reverses = number(cell(r, col.reverses));
      const cancelled = reverses ? trades.find((t) => t.reference === reverses) : undefined;
      if (cancelled && !cancelled.problems.length) cancelled.problems.push('cancelled by a later confirmation');
    });
    const accounts = new Set(data.map(({ r }) => cell(r, col.account)).filter(Boolean));
    return { trades, accountNumber: accounts.size === 1 ? [...accounts][0] : null };
  }
  return null;
}
