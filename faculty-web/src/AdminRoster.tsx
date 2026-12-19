import { useRef, useState, type FormEvent } from 'react';
import { ApiError, type AdminAccount, type RosterSection } from './api';
import { FacultyOnboarding } from './FacultyOnboarding';
import { SemesterExport } from './SemesterExport';
import { AdminDirectory } from './AdminDirectory';
import { AdminAudit } from './AdminAudit';
import { AuditHistory } from './AuditHistory';
import { DeviceReplacement } from './DeviceReplacement';
import { WorkspaceNav } from './WorkspaceNav';

type Row = { row: number; enrollment_number: string | null; full_name: string | null; email: string | null; errors: string[] };
type Batch = { import_id: number; rows: Row[]; status: 'preview' | 'confirmed' };
type ActivationFormat = 'xlsx' | 'csv';
type Receipt = { count: number; id: number; codes?: 'downloaded' | 'not-received' };

function sectionName(s: RosterSection) {
  return `${s.branch} · Section ${s.name} · Semester ${s.semester} · ${s.academic_year}`;
}

function StudentActivation({ account }: { account: AdminAccount }) {
  const [enrollment, setEnrollment] = useState('');
  const [issued, setIssued] = useState<{ enrollment: string; code: string; expires: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  async function generate(event: FormEvent) {
    event.preventDefault();
    const enrollment_number = enrollment.trim();
    if (!enrollment_number || lock.current) return;
    lock.current = true; setBusy(true); setIssued(null); setError('');
    try {
      const result = await account.read<{code: string; expires_at: string}>('admin/student-activations', {enrollment_number});
      if (!/^[A-Za-z0-9_-]{43}$/.test(result.code) || !Number.isFinite(Date.parse(result.expires_at))) {
        throw new Error('Invalid response');
      }
      setIssued({enrollment: enrollment_number, code: result.code, expires: result.expires_at});
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'No pending student account matches that enrollment number.' :
        'Could not confirm activation-code issuance. Generate a new code to replace any earlier one.');
    } finally { lock.current = false; setBusy(false); }
  }
  return <section className="card" aria-labelledby="student-activation">
    <h2 id="student-activation">Activate a student</h2>
    <p>Generate a one-time code for an imported student. Share it privately so they can choose their password. A new code replaces any previous code.</p>
    <form onSubmit={generate}>
      <label>Student enrollment number
        <input value={enrollment} maxLength={80} required disabled={busy} autoComplete="off"
          onChange={e => { setEnrollment(e.target.value); setIssued(null); setError(''); }}/>
      </label>
      <button disabled={busy || !enrollment.trim()}>{busy ? 'Generating…' : 'Generate activation code'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {issued && <>
      <p role="status">Code for {issued.enrollment}. Expires {new Date(issued.expires).toLocaleString()}.</p>
      <label>One-time activation code
        <input value={issued.code} readOnly autoComplete="off" onFocus={event => event.currentTarget.select()}/>
      </label>
      <button onClick={() => setIssued(null)}>Hide code</button>
    </>}
  </section>;
}

type DeviceRequest = { id: number; enrollment_number: string; full_name: string; fingerprint: string; created_at: string };

function DeviceApprovals({ account }: { account: AdminAccount }) {
  const [rows, setRows] = useState<DeviceRequest[] | null>(null);
  const [busy, setBusy] = useState(false), [selected, setSelected] = useState<{id:number; decision:'approve'|'reject'} | null>(null)
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState(''), [error, setError] = useState('');
  const lock = useRef(false);
  async function act(row?: DeviceRequest, decision?: 'approve' | 'reject') {
    if (lock.current || (row && decision && !reason.trim())) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      if (row && decision) {
        const result = await account.read<{status: string}>(`admin/device-enrollments/${row.id}/decision`,
          {fingerprint: row.fingerprint, decision, reason: reason.trim()});
        if (result.status !== (decision === 'approve' ? 'BOUND' : 'REJECTED')) throw new Error();
        setRows(list => list?.filter(item => item.id !== row.id) ?? null);
        setNotice(`${row.enrollment_number}: device request ${decision === 'approve' ? 'approved' : 'rejected'}.`);
      }
      setRows(await account.read<DeviceRequest[]>('admin/device-enrollments'));
    } catch (e) {
      setError(e instanceof ApiError ? e.message + '. Refresh requests before taking another action.' :
        'Could not confirm the latest status. Refresh requests before taking another action.');
      setRows(null);
    } finally { setSelected(null); setReason(''); lock.current = false; setBusy(false); }
  }
  return <section className="card" aria-labelledby="device-approvals">
    <h2 id="device-approvals">Device binding requests</h2>
    <p>Verify the student’s identity and compare the public-key fingerprint with the code shown on their phone. It identifies the public key, not a physical or biometric fingerprint.</p>
    <button disabled={busy} onClick={() => void act()}>Refresh device requests</button>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {rows?.length === 0 && <p>No pending device requests.</p>}
    {rows?.map(row => <div key={row.id}>
      <h3>{row.full_name} · {row.enrollment_number}</h3>
      <p style={{overflowWrap:'anywhere'}}>Fingerprint: <code>{row.fingerprint}</code></p>
      {selected?.id === row.id ? <form onSubmit={event => {event.preventDefault(); void act(row, selected.decision);}}>
        <p>{selected.decision === 'approve' ? 'Approve only if the public-key fingerprint matches the student’s phone.' :
          'Rejecting removes the pending request. It does not revoke any active binding.'}</p>
        <p>The reason is recorded in the audit log. Keep credentials out of it.</p>
        <label>Device decision reason
          <textarea required maxLength={500} value={reason} disabled={busy} onChange={e => setReason(e.target.value)}/>
        </label>
        <button disabled={busy || !reason.trim()}>{selected.decision === 'approve' ?
          'Confirm device approval' : 'Confirm device rejection'}</button>
        <button type="button" disabled={busy} onClick={() => {setSelected(null); setReason('');}}>Cancel</button>
      </form> : <>
        <button disabled={busy} onClick={() => {setReason(''); setSelected({id:row.id,decision:'approve'});}}>Review for approval</button>
        <button disabled={busy} onClick={() => {setReason(''); setSelected({id:row.id,decision:'reject'});}}>Reject request</button>
      </>}
    </div>)}
  </section>;
}

const adminPages = [
  {icon:'audit',label:'Audit history',heading:'Audit history',summary:'Review roster changes, assignments, and corrections.'},
  {icon:'directory',label:'Directory',heading:'Student and faculty directory',summary:'Find students and see what each faculty member teaches.'},
  {icon:'roster',label:'Roster import',heading:'Roster imports',summary:'Preview Excel rows and fix errors before creating student accounts.'},
  {icon:'student',label:'Student activation',heading:'Student activation',summary:'Issue a one-time sign-in code to an enrolled student.'},
  {icon:'device',label:'Device approvals',heading:'Device approvals',summary:'Review student requests and compare the fingerprint on each phone.'},
  {icon:'faculty',label:'Faculty accounts',heading:'Faculty accounts',summary:'Create an account, assign teaching, and issue a first sign-in code.'},
  {icon:'reports',label:'Semester reports',heading:'Semester reports',summary:'Download CSV or Excel for the whole semester or a single section.'},
  {icon:'review',label:'Correction history',heading:'Correction history',summary:'Review recorded attendance corrections and their reasons.'},
] as const;

export function AdminRoster({ account }: { account: AdminAccount }) {
  const [page, setPage] = useState<(typeof adminPages)[number]['icon']>('roster');
  const selectedPage = adminPages.find(item => item.icon === page)!;
  const [sectionId, setSectionId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [activationFormat, setActivationFormat] = useState<ActivationFormat>('xlsx');
  const confirmLock = useRef(false);
  const requestedCodes = useRef(false);
  const section = account.workspace.find(s => String(s.id) === sectionId);
  const invalid = batch?.rows.filter(row => row.errors.length > 0).length || 0;
  function reset() {
    setBatch(null); setReceipt(null); setUncertain(false); setError(''); requestedCodes.current = false;
  }
  async function preview(event: FormEvent) {
    event.preventDefault();
    if (!file || !section || busy) return;
    reset();
    setBusy(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const result = await account.read<{import_id: number}>(`admin/roster-imports/preview?section_id=${section.id}`, body);
      setBatch(await account.read<Batch>(`admin/roster-imports/${result.import_id}`));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the preview. Try previewing the workbook again.');
    } finally { setBusy(false); }
  }

  async function checkStatus() {
    if (!batch || busy) return;
    setBusy(true);
    try {
      const latest = await account.read<Batch>(`admin/roster-imports/${batch.import_id}`);
      if (latest.status === 'confirmed') setReceipt({count: latest.rows.length, id: latest.import_id,
        codes: requestedCodes.current ? 'not-received' : undefined});
      setBatch(latest); setUncertain(false); setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        reset(); setError('Preview unavailable. Preview the workbook again.');
      } else setError('Import status is unavailable. Check again before confirming.');
    } finally { setBusy(false); }
  }
  async function confirm(format?: ActivationFormat) {
    if (!batch || batch.status !== 'preview' || !batch.rows.length || invalid || busy || uncertain || receipt || confirmLock.current) return;
    confirmLock.current = true;
    requestedCodes.current = Boolean(format);
    setBusy(true); setError('');
    try {
      const path = `admin/roster-imports/${batch.import_id}/confirm`;
      if (format) {
        const blob = await account.read<Blob>(`${path}?activation_format=${format}`, {});
        if (!(blob instanceof Blob) || !blob.size) throw new Error('The activation file was not received.');
        const href = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = href;
        link.download = `roster-${batch.import_id}-activation-codes.${format}`;
        try { link.click(); }
        finally { window.setTimeout(() => URL.revokeObjectURL(href), 1000); }
        setReceipt({count: batch.rows.length, id: batch.import_id, codes: 'downloaded'});
      } else {
        const result = await account.read<{import_id: number; created_students: number}>(path, {});
        setReceipt({count: result.created_students, id: result.import_id});
      }
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 409)) {
        reset(); setError(e.message + '. Preview the workbook again.');
      } else {
        setUncertain(true); setError('Confirmation could not be verified. Check the import status before trying again.');
      }
    } finally { confirmLock.current = false; setBusy(false); }
  }

  return <div className="workspace-shell">
    <WorkspaceNav title="Admin workspace" current={page} links={adminPages.map(item => ({
      icon:item.icon,label:item.label,select:() => setPage(item.icon),
    }))}/>
    <main className="roster" id="main-content" tabIndex={-1}>
      <div className="page-heading">
        <p className="eyebrow">Administrator workspace</p>
        <h1>{selectedPage.heading}<span>.</span></h1>
        <p>{selectedPage.summary}</p>
      </div>
    {page === 'directory' && <AdminDirectory account={account}/>}
    {page === 'roster' && (receipt ? <section className="card" role="status">
      <h2>Import confirmed</h2>
      <p>{section && sectionName(section)}</p>
      <p>Import #{receipt.id} · {receipt.count} student accounts created and enrolled. Activation is pending.</p>
      {receipt.codes === 'downloaded' && <p>Activation-code download started. Treat the file like temporary credentials:
        share each student’s code privately and remove the file once it is no longer needed.</p>}
      {receipt.codes === 'not-received' && <p>The import succeeded, but this page did not receive the code file.
        Use Student activation to replace individual codes if needed. Do not re-import the roster.</p>}
      <button onClick={() => { reset(); setFile(null); setSectionId(''); }}>Preview another workbook</button>
    </section> : <>
      <form className="card" onSubmit={preview}>
        <label>Destination section
          <select required value={sectionId} disabled={busy || uncertain} onChange={e => { reset(); setSectionId(e.target.value); }}>
            <option value="">{account.workspace.length ? 'Choose a section' : 'No sections available'}</option>
            {account.workspace.map(s => <option key={s.id} value={s.id}>{sectionName(s)}</option>)}
          </select>
        </label>
        <label>Excel workbook
          <input type="file" required accept=".xlsx,.xlsm" disabled={busy || uncertain}
            onChange={e => { reset(); setFile(e.target.files?.[0] || null); }}/>
        </label>
        <p>Use enrollment_number and full_name in the header row. Email is optional. Maximum file size is 5 MB.</p>
        <button disabled={!section || !file || busy || uncertain}>Preview workbook</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Processing request…</p>}
      {batch && <section className="card" aria-label="Workbook preview">
        <p className="eyebrow">Preview #{batch.import_id}</p>
        <h2>{file?.name}</h2><p>{section && sectionName(section)}</p>
        <p>{batch.rows.length} rows · {batch.rows.length - invalid} valid · {invalid} invalid</p>
        {batch.rows.length > 0 && <div className="roster-table"><table>
          <thead><tr>{['Row', 'Enrollment number', 'Full name', 'Email', 'Validation'].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>{batch.rows.map(r => <tr key={r.row}><td>{r.row}</td><td>{r.enrollment_number || '—'}</td>
            <td>{r.full_name || '—'}</td><td>{r.email || '—'}</td><td>{r.errors.join('. ') || 'Valid'}</td></tr>)}</tbody>
        </table></div>}
        {!batch.rows.length || invalid ? <p>Correct the workbook and preview it again before importing.</p> :
          <p>Confirm to create the student accounts and enroll them in this section.</p>}
        {uncertain ? <button disabled={busy} onClick={checkStatus}>Check import status</button> :
          <>
            {batch.rows.length > 0 && invalid === 0 && <>
              <label>Activation-code file format
                <select value={activationFormat} disabled={busy} onChange={e => setActivationFormat(e.target.value as ActivationFormat)}>
                  <option value="xlsx">Excel (.xlsx)</option>
                  <option value="csv">CSV (.csv)</option>
                </select>
              </label>
              <p>The file contains expiring, one-time codes for this import only. Students still set their own passwords and request device approval.</p>
              <button disabled={busy} onClick={() => void confirm(activationFormat)}>Import and download activation codes</button>
            </>}
            <button className="secondary" disabled={busy || !batch.rows.length || invalid > 0}
              onClick={() => void confirm()}>Confirm import</button>
          </>}
      </section>}
    </>)}
    {page === 'faculty' && <FacultyOnboarding account={account}/>}
    {page === 'reports' && <SemesterExport read={account.read} role="admin"
      scopes={account.workspace.map(s => ({...s, section_id:s.id, section:s.name}))}/>}
    {page === 'student' && <StudentActivation account={account}/>}
    {page === 'device' && <><DeviceApprovals account={account}/><DeviceReplacement account={account}/></>}
    {page === 'audit' && <AuditHistory account={account}/>}
    {page === 'review' && <AdminAudit account={account}/>}
    </main>
  </div>;
}
