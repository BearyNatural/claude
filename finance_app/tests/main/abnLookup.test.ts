import { afterEach, describe, expect, it, vi } from 'vitest';
import { testCtx } from '../helpers/ctx';
import { abnPage, cleanAbn, cleanLookupKey, readAbnAnswer, readableEntityName } from '@domain/abn';
import { abnLookupStatus, lookupEmployer, setAbnLookupKey } from '@main/services/abnLookup';
import { networkLog } from '@main/net';

const ATO = '51824753556'; // the Australian Taxation Office's public ABN
const KEY = '01234567-89ab-cdef-0123-456789abcdef';
const answer = (o: Record<string, unknown>) => `callback(${JSON.stringify({ Abn: '', EntityName: '', BusinessName: [], Message: '', ...o })})`;
const serve = (body: string, status = 200) => {
  const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));
  vi.stubGlobal('fetch', f);
  return f;
};
afterEach(() => vi.unstubAllGlobals());

describe('ABNs and the register’s answers', () => {
  it('checks the digits of an ABN', () => {
    expect(cleanAbn('51 824 753 556')).toBe(ATO);
    expect(cleanAbn('51 824 753 557')).toBeNull();
    expect(cleanAbn('5182475355')).toBeNull();
    expect(abnPage('51 824 753 556')).toBe('https://abr.business.gov.au/ABN/View?abn=51824753556');
  });

  it('recognises a lookup key', () => {
    expect(cleanLookupKey(` {${KEY.toUpperCase()}} `)).toBe(KEY);
    expect(cleanLookupKey('my key')).toBeNull();
    expect(cleanLookupKey(`${KEY}&abn=1`)).toBeNull();
  });

  it('writes registered names readably', () => {
    expect(readableEntityName('EXAMPLE SERVICES AUSTRALIA PTY LTD')).toBe('Example Services Australia Pty Ltd');
    expect(readableEntityName('DEPARTMENT OF  EXAMPLES')).toBe('Department of Examples');
    expect(readableEntityName("BHQ O'SAMPLE-JONES & SONS LIMITED")).toBe("BHQ O'Sample-Jones & Sons Limited");
    expect(readableEntityName('ST SAMPLE 3X PTY. LTD.')).toBe('St Sample 3X Pty. Ltd.');
    expect(readableEntityName("SAMPLE'S BAKERY")).toBe("Sample's Bakery");
    expect(readableEntityName('eXample Co')).toBe('eXample Co');
  });

  it('accepts only an answer about the ABN asked for, and never runs it', () => {
    expect(readAbnAnswer(answer({ Abn: ATO, EntityName: 'SAMPLE OFFICE' }), ATO)).toEqual({ kind: 'found', abn: ATO, name: 'Sample Office' });
    expect(readAbnAnswer(answer({ Abn: '11111111111', EntityName: 'SOMEONE ELSE' }), ATO).kind).toBe('unreadable');
    expect(readAbnAnswer(answer({ Message: 'No records found' }), ATO).kind).toBe('not-found');
    expect(readAbnAnswer(answer({ Message: 'The GUID entered is not recognised as a Registered Party' }), ATO).kind).toBe('bad-key');
    expect(readAbnAnswer('callback((() => { throw new Error("ran") })())', ATO).kind).toBe('unreadable');
    expect(readAbnAnswer('<html>Service unavailable</html>', ATO).kind).toBe('unreadable');
  });
});

describe('looking up an employer', () => {
  it('stays offline until a key is saved', async () => {
    const ctx = await testCtx();
    const f = serve(answer({ Abn: ATO, EntityName: 'SAMPLE OFFICE' }));
    expect(abnLookupStatus(ctx)).toEqual({ hasKey: false });
    await expect(lookupEmployer(ctx, ATO)).rejects.toThrow(/key/);
    expect(f).not.toHaveBeenCalled();
  });

  it('saves a key only when the register accepts it, then sends only the ABN and the key', async () => {
    const ctx = await testCtx();
    await expect(setAbnLookupKey(ctx, 'nope')).rejects.toThrow(/doesn’t look like/);
    serve(answer({ Message: 'The GUID entered is not recognised as a Registered Party' }));
    await expect(setAbnLookupKey(ctx, KEY)).rejects.toThrow(/did not recognise/);
    expect(abnLookupStatus(ctx).hasKey).toBe(false);

    const f = serve(answer({ Abn: ATO, EntityName: 'SAMPLE OFFICE' }));
    expect(await setAbnLookupKey(ctx, KEY)).toEqual({ hasKey: true });
    expect(await lookupEmployer(ctx, '51 824 753 556')).toEqual({ abn: ATO, name: 'Sample Office' });
    const [url, init] = f.mock.calls.at(-1)!;
    expect(url).toBe(`https://abr.business.gov.au/json/AbnDetails.aspx?abn=${ATO}&callback=callback&guid=${KEY}`);
    expect(init?.body).toBeUndefined();
    // The activity list shows the site and purpose, never the ABN or key.
    expect(JSON.stringify(networkLog())).not.toMatch(new RegExp(`${KEY}|${ATO}`));

    expect(await setAbnLookupKey(ctx, null)).toEqual({ hasKey: false });
    await expect(lookupEmployer(ctx, ATO)).rejects.toThrow(/key/);
  });

  it('explains a misread ABN and a failed connection', async () => {
    const ctx = await testCtx();
    const f = serve(answer({ Abn: ATO, EntityName: 'SAMPLE OFFICE' }));
    await setAbnLookupKey(ctx, KEY);
    f.mockClear();
    await expect(lookupEmployer(ctx, '51 824 753 557')).rejects.toThrow(/not valid/);
    expect(f).not.toHaveBeenCalled();
    serve('oops', 503);
    await expect(lookupEmployer(ctx, ATO)).rejects.toThrow(/could not be reached/);
  });
});
