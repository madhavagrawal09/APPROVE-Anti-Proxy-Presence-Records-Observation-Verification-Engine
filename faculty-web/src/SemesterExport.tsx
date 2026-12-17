import { useState } from 'react';
import { ApiError, type Account } from './api';

type ScopeRow = {
  semester_id: number; semester: number; academic_year: string;
  section_id: number; section: string; branch: string;
};
type Format = 'csv' | 'xlsx';

export function SemesterExport({ read, role, scopes }: {
  read: Account['read']; role: 'faculty' | 'admin'; scopes: ScopeRow[];
}) {
  const ordered = scopes.filter(row => Number.isInteger(row.semester_id) && row.semester_id > 0)
    .sort((a,b) => b.academic_year.localeCompare(a.academic_year) || b.semester-a.semester);
  const terms = new Map(ordered.map(row => [row.semester_id, row]));
  const [selected, setSelected] = useState<number>();
  const [section, setSection] = useState('');
  const [busy, setBusy] = useState<Format | null>(null);
  const [error, setError] = useState('');
  const term = selected && terms.has(selected) ? selected : ordered[0]?.semester_id;
  const sections = new Map(ordered.filter(row => row.semester_id === term).map(row => [row.section_id, row]));
  const validSection = section && sections.has(Number(section)) ? section : '';
  async function download(format: Format) {
    if (!term || busy) return;
    setError(''); setBusy(format);
    const tail = validSection ? '?section_id=' + validSection : '';
    try {
      const blob = await read<Blob>(`${role}/semesters/${term}/attendance.${format}${tail}`);
      if (!(blob instanceof Blob)) throw new Error('The server did not return an attendance file.');
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `semester-${term}${validSection ? '-section-' + validSection : ''}-attendance.${format}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not download the semester report. Try again.');
    } finally { setBusy(null); }
  }
  return <section className="card" aria-label="Full semester export">
    <h2>Full semester export</h2>
    <p>{role === 'faculty' ? 'Includes closed classes across all your teaching assignments in the selected semester.' :
      'Includes closed classes across all sections in the selected semester.'}
      {' '}Pending reviews are shown separately and do not count toward the percentage.</p>
    {term === undefined ? <p>No semesters available for export.</p> : <>
      <label>Export semester
        <select aria-label="Export semester" value={term} disabled={!!busy} onChange={e => {
          setSelected(Number(e.target.value)); setSection(''); setError('');
        }}>
          {[...terms.values()].map(row => <option key={row.semester_id} value={row.semester_id}>
            {row.academic_year} · Semester {row.semester}
          </option>)}
        </select>
      </label>
      <label>Export section
        <select aria-label="Export section" value={validSection} disabled={!!busy} onChange={e => {
          setSection(e.target.value); setError('');
        }}>
          <option value="">All sections</option>
          {[...sections.values()].map(row => <option key={row.section_id} value={row.section_id}>
            {row.branch} · Section {row.section}
          </option>)}
        </select>
      </label>
      <div className="actions">
        <button disabled={!!busy} onClick={() => void download('csv')}>Download semester CSV</button>
        <button disabled={!!busy} onClick={() => void download('xlsx')}>Download semester Excel</button>
      </div>
    </>}
    {busy && <p role="status">Preparing semester report…</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
