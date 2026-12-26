/**
 * The only way the main process talks to the network. It is used for three things: Google Sheets
 * export, which the person starts; when switched on in Settings, a once-a-day look at GitHub's
 * public list of Geranium releases to see if there is a newer version (nothing about the person
 * or their money is sent); and, once the person has saved their own key, looking up an employer's
 * ABN on the Australian Business Register (only the ABN and that key are sent). Requests are limited to those hosts and each one is
 * recorded (time, host, purpose, status — never content) so the Privacy screen can show them.
 */

const ALLOWED_HOSTS = new Set(['oauth2.googleapis.com', 'sheets.googleapis.com', 'www.googleapis.com', 'api.github.com', 'abr.business.gov.au']);

export interface NetworkLogEntry {
  at: string;
  host: string;
  method: string;
  purpose: string;
  status: number | 'failed';
}

const log: NetworkLogEntry[] = [];

export function networkLog(): NetworkLogEntry[] {
  return [...log];
}

export class NetworkBlockedError extends Error {}

export async function guardedFetch(url: string, init: RequestInit & { purpose: string }): Promise<Response> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) {
    throw new NetworkBlockedError(`Blocked a request to ${u.hostname}: Geranium only contacts Google (when you export to Google Sheets), GitHub (to check for a new version) and the Australian Business Register (to look up an ABN).`);
  }
  const entry: NetworkLogEntry = { at: new Date().toISOString(), host: u.hostname, method: init.method ?? 'GET', purpose: init.purpose, status: 'failed' };
  log.push(entry);
  if (log.length > 500) log.shift();
  const { purpose: _purpose, ...rest } = init;
  void _purpose;
  const res = await fetch(url, { ...rest, redirect: 'error' });
  entry.status = res.status;
  return res;
}
