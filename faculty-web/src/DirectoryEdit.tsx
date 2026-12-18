import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type AdminAccount } from './api';

export type EditTarget = {id:number; name:string; kind:'students'|'faculty'; action:'name'|'assign'};
type Subject = {id:number; code:string; name:string};

export function DirectoryEdit({account,target,cancel,changed}: {
  account:AdminAccount;target:EditTarget;cancel:()=>void;changed:(notice:string)=>void;
}) {
  const [name,setName] = useState(target.name), [reason,setReason] = useState('');
  const [section,setSection] = useState(''), [subject,setSubject] = useState('');
  const [subjects,setSubjects] = useState<Subject[]>([]), [loading,setLoading] = useState(false);
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const [needsReload,setNeedsReload] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null), saving = useRef(false);
  const assign = target.action === 'assign';
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    if (!assign || !section) return;
    let live = true;
    account.read<Subject[]>(`admin/sections/${section}/subjects`)
      .then(rows => { if (live) setSubjects(rows); })
      .catch(() => { if (live) setError('Could not load subjects. Select the section again.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => {live = false;};
  }, [account.read, assign, section]);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || needsReload || !reason.trim() ||
      (assign ? !section || !subject || loading : !name.trim() || name.trim() === target.name)) return;
    saving.current = true; setBusy(true); setError('');
    const path = `admin/directory/${target.kind}/${target.id}`;
    try {
      if (assign) {
        await account.read(path + '/assignments', {section_id:Number(section),subject_id:Number(subject),reason:reason.trim()});
        changed('Teaching assignment added.');
      } else {
        await account.read(path + '/name', {expected_name:target.name,full_name:name.trim(),reason:reason.trim()});
        changed('Name corrected.');
      }
    } catch (e) {
      if (!(e instanceof ApiError) || e.status === 409 || e.status >= 500) {
        setNeedsReload(true);
        setError(e instanceof ApiError && e.status === 409 ? e.message : 'The save could not be confirmed. Reload the directory before trying again.');
      } else setError(e.message);
    } finally { saving.current = false; setBusy(false); }
  }
  return <form onSubmit={submit} className="card" aria-label={assign ? 'Add teaching assignment' : 'Correct name'}>
    <h3 ref={heading} tabIndex={-1}>{assign ? 'Add teaching assignment' : 'Correct name'}</h3>
    <p>{target.name}</p>
    {assign ? <>
      <label>Teaching section<select aria-label="Teaching section" value={section} disabled={busy} required
        onChange={e => {setSection(e.target.value);setSubject('');setSubjects([]);setError('');setLoading(!!e.target.value);}}>
        <option value="">Choose a section</option>
        {account.workspace.map(s => <option key={s.id} value={s.id}>
          {s.branch} · Section {s.name} · Semester {s.semester} · {s.academic_year}
        </option>)}
      </select></label>
      <label>Teaching subject<select aria-label="Teaching subject" value={subject} disabled={busy || loading || !section}
        required onChange={e => setSubject(e.target.value)}>
        <option value="">{loading ? 'Loading subjects…' : 'Choose a subject'}</option>
        {subjects.map(s => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
      </select></label>
    </> : <label>Corrected full name<input value={name} onChange={e => setName(e.target.value)}
      disabled={busy} required maxLength={160}/></label>}
    <label>Reason<textarea value={reason} onChange={e => setReason(e.target.value)} required maxLength={240} disabled={busy}/></label>
    <p>The reason and your account will be recorded. Don’t include passwords or other sensitive information.</p>
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <button type="submit" disabled={busy || needsReload || !reason.trim() ||
        (assign ? !section || !subject || loading : !name.trim() || name.trim() === target.name)}>{busy ? 'Saving…' : 'Save change'}</button>
      <button type="button" className="secondary" disabled={busy}
        onClick={() => needsReload ? changed('Directory refreshed. Check the current value before retrying.') : cancel()}>
        {needsReload ? 'Reload directory' : 'Cancel'}
      </button>
    </div>
  </form>;
}
