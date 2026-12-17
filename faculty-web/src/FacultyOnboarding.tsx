import { useRef, useState, type FormEvent } from 'react';
import { ApiError, type AdminAccount } from './api';

type Faculty = {
  user_id: number; username: string; full_name: string; employee_code: string;
  is_active: boolean; must_change_password: boolean;
};
type Subject = { id: number; code: string; name: string };
type Activation = { code: string; expires_at: string };
type Setup = { sectionId: number; subjects: Subject[]; subjectId: string };

export function FacultyOnboarding({ account }: { account: AdminAccount }) {
  const [open, setOpen] = useState(false);
  return <section className="card" aria-labelledby="faculty-onboarding">
    <h2 id="faculty-onboarding">Faculty onboarding</h2>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? 'Close faculty setup' : 'Set up faculty'}
    </button>
    {open && <SetupForm account={account}/>}
  </section>;
}

function SetupForm({ account }: { account: AdminAccount }) {
  const [username, setUsername] = useState('');
  const [faculty, setFaculty] = useState<Faculty | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState<Activation | null>(null);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState('');
  const lock = useRef(false);
  async function run(action: () => Promise<void>, fallback: string) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { await action(); }
    catch (e) { setError(e instanceof ApiError ? e.message : fallback); }
    finally { lock.current = false; setBusy(false); }
  }
  function reset() { setCode(null); setFaculty(null); setSetup(null); }
  async function findOrCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (lock.current) return;
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    const create = submitter instanceof HTMLButtonElement && submitter.value === 'create';
    const data = new FormData(e.currentTarget);
    const name = username.trim();
    if (!name) { setError('Enter a faculty username.'); return; }
    const employee_code = String(data.get('employee_code')).trim();
    const full_name = String(data.get('full_name')).trim();
    if (create && (!employee_code || !full_name)) { setError('Enter the full name and employee code.'); return; }
    reset();
    await run(async () => {
      if (create) {
        const result = await account.read<{user_id: number; username: string}>('admin/faculty',
          { username: name, employee_code, full_name });
        setFaculty({...result, full_name, employee_code, is_active:true, must_change_password:true});
        setNotice('Faculty account created. Assign a class and issue a one-time code.');
      } else {
        setFaculty(await account.read<Faculty>('admin/faculty?' + new URLSearchParams({username: name})));
      }
    }, create ? 'Account creation could not be confirmed. Use Load existing faculty before trying again.' :
      'Could not load that faculty account. Try again.');
  }
  async function chooseSection(id: number) {
    setSetup(null);
    if (!id) return;
    await run(async () => {
      const subjects = await account.read<Subject[]>(`admin/sections/${id}/subjects`);
      setSetup({sectionId:id, subjects, subjectId:''});
    }, 'Could not load subjects for that section.');
  }
  return <>
    <form onSubmit={findOrCreate}>
      <p>Enter a username to load an existing account, or add a name and employee code to create one.</p>
      <label>Faculty username
        <input required maxLength={80} autoComplete="off" value={username} disabled={busy}
          onChange={e => {setUsername(e.target.value); reset(); setNotice(''); setError('');}}/>
      </label>
      <label>Faculty full name <input name="full_name" maxLength={160} disabled={busy}/></label>
      <label>Employee code <input name="employee_code" maxLength={40} disabled={busy}/></label>
      <div className="actions">
        <button value="lookup" disabled={busy}>Load existing faculty</button>
        <button value="create" disabled={busy}>Create faculty account</button>
      </div>
    </form>
    {faculty && <>
      <h3>{faculty.full_name}</h3>
      <p>{faculty.username} · {faculty.employee_code} · {!faculty.is_active ? 'Disabled' :
        faculty.must_change_password ? 'First sign-in pending' : 'Active'}</p>
      {faculty.is_active && <>
        <label>Teaching section
          <select aria-label="Teaching section" value={setup?.sectionId || ''} disabled={busy} onChange={e => void chooseSection(Number(e.target.value))}>
            <option value="">Choose a section</option>
            {account.workspace.map(s => <option key={s.id} value={s.id}>
              {s.branch} · Section {s.name} · Semester {s.semester} · {s.academic_year}
            </option>)}
          </select>
        </label>
        {setup && <>
          <label>Teaching subject
            <select aria-label="Teaching subject" value={setup.subjectId} disabled={busy} onChange={e => setSetup({...setup, subjectId:e.target.value})}>
              <option value="">{setup.subjects.length ? 'Choose a subject' : 'No subjects in this branch'}</option>
              {setup.subjects.map(s => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
            </select>
          </label>
          <button disabled={busy || !setup.subjectId} onClick={() => void run(async () => {
            await account.read('admin/teaching-assignments', {faculty_user_id:faculty.user_id,
              section_id:setup.sectionId, subject_id:Number(setup.subjectId)});
            setNotice('Teaching assignment saved.');
          }, 'Assignment could not be confirmed. Retrying will not create a duplicate.')}>Assign subject and section</button>
        </>}
        {faculty.must_change_password && <>
          <p>Issuing a new code invalidates any earlier code. Give it privately to this faculty member.</p>
          <button disabled={busy} onClick={() => {
            setCode(null);
            void run(async () => setCode(await account.read<Activation>(
              `admin/users/${faculty.user_id}/activation`, {})),
            'Code issuance could not be confirmed. Generate a new code before sharing it.');
          }}>Generate faculty activation code</button>
        </>}
        {code && <div>
          <label>Faculty one-time activation code <input readOnly value={code.code} autoComplete="off"/></label>
          <p>Expires {new Date(code.expires_at).toLocaleString()}. On the faculty sign-in page, choose Activate faculty account.</p>
          <button className="secondary" disabled={busy} onClick={() => setCode(null)}>Hide faculty code</button>
        </div>}
      </>}
    </>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}
