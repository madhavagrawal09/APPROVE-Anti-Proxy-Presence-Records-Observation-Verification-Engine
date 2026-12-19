import { useRef, useState, type FormEvent } from 'react';
import { ApiError, type AdminAccount } from './api';

export type RosterTarget = { id:number; name:string; sectionId:number; kind:'transfer'|'end' };

export function EnrollmentEdit({account,target,cancel,finish}: {
  account:AdminAccount;target:RosterTarget;cancel:()=>void;finish:(message:string)=>void;
}) {
  const [reason,setReason] = useState(''), [destination,setDestination] = useState('');
  const [confirmed,setConfirmed] = useState(false), [busy,setBusy] = useState(false);
  const [error,setError] = useState(''), [reload,setReload] = useState(false);
  const lock = useRef(false), transfer = target.kind === 'transfer';
  const current = account.workspace.find(s => s.id === target.sectionId);
  const options = account.workspace.filter(s => s.id !== target.sectionId &&
    current && s.semester_id === current.semester_id);
  const ready = !busy && !reload && confirmed && !!reason.trim() && (!transfer || !!destination);
  async function submit(event:FormEvent) {
    event.preventDefault();
    if (!ready || lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      await account.read(`admin/directory/students/${target.id}/enrollment`, {
        from_section_id:target.sectionId, to_section_id:transfer ? Number(destination) : null, reason:reason.trim(),
      });
      finish(transfer ? 'Student transferred.' : 'Student de-enrolled.');
    } catch (e) {
      const uncertain = !(e instanceof ApiError) || e.status === 409 || e.status >= 500;
      setReload(uncertain);
      setError(e instanceof ApiError && e.status < 500 ? e.message :
        'The change could not be confirmed. Reload the directory before trying again.');
    } finally {lock.current = false; setBusy(false);}
  }
  return <form className="card" onSubmit={submit} aria-label={transfer ? 'Transfer student' : 'De-enroll student'}>
    <h3>{transfer ? 'Transfer student' : 'De-enroll student'}</h3>
    <p>{target.name}{current && ` · ${current.branch} · Section ${current.name}`}</p>
    <p>This changes eligibility for future classes only. Open sessions, past attendance, and the student account are kept.</p>
    {transfer && <label>Destination branch and section
      <select aria-label="Destination branch and section" required disabled={busy} value={destination}
        onChange={e => {setDestination(e.target.value);setConfirmed(false);}}>
        <option value="">{options.length ? 'Choose a section in this year and semester' : 'No other sections in this year and semester'}</option>
        {options.map(s => <option key={s.id} value={s.id}>{s.branch} · Section {s.name}</option>)}
      </select>
    </label>}
    <label>Reason<textarea required maxLength={240} value={reason} disabled={busy}
      onChange={e => setReason(e.target.value)}/></label>
    <label className="roster-confirmation">
      <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={busy}/>
      Confirm this {transfer ? 'transfer' : 'de-enrollment'}
    </label>
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <button disabled={!ready}>{busy ? 'Saving…' : transfer ? 'Save transfer' : 'Save de-enrollment'}</button>
      <button type="button" className="secondary" disabled={busy}
        onClick={() => reload ? finish('Directory refreshed. Check the enrollment before retrying.') : cancel()}>
        {reload ? 'Reload directory' : 'Cancel'}
      </button>
    </div>
  </form>;
}
