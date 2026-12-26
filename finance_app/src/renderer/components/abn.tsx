import { useState } from 'react';
import { api, useAction } from '../lib/api';
import { ErrorText, TextField } from './ui';
import { ABN_KEY_PAGE } from '@domain/abn';

/** Where to get the Australian Business Register's free lookup key, and a place to paste it. */
export function AbnKeyForm({ onSaved }: { onSaved: () => void }) {
  const [key, setKey] = useState('');
  const save = useAction(async () => { await api('abnLookup.setKey', { key }); setKey(''); onSaved(); });
  return (
    <div className="stack">
      <p className="small">The key (called an <em>authentication GUID</em>) is free. The Register emails it to you after you <a href={ABN_KEY_PAGE} target="_blank" rel="noreferrer">register for web services</a>, and you only do this once.</p>
      <TextField label="ABN Lookup key" value={key} onChange={setKey} placeholder="01234567-89ab-cdef-0123-456789abcdef" maxLength={100} />
      <div className="row"><button className="btn btn-primary btn-sm" disabled={!key.trim() || save.pending} onClick={() => save.run()}>{save.pending ? 'Checking the key…' : 'Check and save'}</button></div>
      <ErrorText error={save.error} />
    </div>
  );
}
