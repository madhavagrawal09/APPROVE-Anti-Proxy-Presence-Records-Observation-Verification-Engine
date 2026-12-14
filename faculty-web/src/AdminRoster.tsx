import { useState, type FormEvent } from 'react';
import { ApiError, type AdminAccount, type RosterSection } from './api';

type Row = { row: number; enrollment_number: string | null; full_name: string | null; email: string | null; errors: string[] };
type Batch = { import_id: number; rows: Row[]; status: 'preview' | 'confirmed' };
type Receipt = { count: number; id: number };

function sectionName(s: RosterSection) {
  return `${s.branch} · Section ${s.name} · Semester ${s.semester} · ${s.academic_year}`;
}

export function AdminRoster({ account }: { account: AdminAccount }) {
  const [sectionId, setSectionId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const section = account.workspace.find(s => String(s.id) === sectionId);
  const invalid = batch?.rows.filter(row => row.errors.length > 0).length || 0;
  function reset() {
    setBatch(null); setReceipt(null); setUncertain(false); setError('');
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
      if (latest.status === 'confirmed') setReceipt({count: latest.rows.length, id: latest.import_id});
      setBatch(latest); setUncertain(false); setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        reset(); setError('Preview unavailable. Preview the workbook again.');
      } else setError('Import status is unavailable. Check again before confirming.');
    } finally { setBusy(false); }
  }
  async function confirm() {
    if (!batch || batch.status !== 'preview' || !batch.rows.length || invalid || busy || uncertain || receipt) return;
    setBusy(true); setError('');
    try {
      const result = await account.read<{import_id: number; created_students: number}>(`admin/roster-imports/${batch.import_id}/confirm`, {});
      setReceipt({count: result.created_students, id: result.import_id});
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 409)) {
        reset(); setError(e.message + '. Preview the workbook again.');
      } else {
        setUncertain(true); setError('Confirmation could not be verified. Check the import status before trying again.');
      }
    } finally { setBusy(false); }
  }

  return <main className="roster">
    <p className="eyebrow">Administrator workspace</p>
    <h1>Roster imports<span>.</span></h1>
    {receipt ? <section className="card" role="status">
      <h2>Import confirmed</h2>
      <p>{section && sectionName(section)}</p>
      <p>Import #{receipt.id} · {receipt.count} student accounts created and enrolled. Activation is pending.</p>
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
          <button disabled={busy || !batch.rows.length || invalid > 0} onClick={confirm}>Confirm import</button>}
      </section>}
    </>}
  </main>;
}
