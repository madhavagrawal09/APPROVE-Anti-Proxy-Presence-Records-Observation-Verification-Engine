import { useEffect, useState } from 'react';
import type { Account, ClassSession } from './api';
import { SemesterExport } from './SemesterExport';

type Closed = ClassSession & { started_at: string; closed_at: string };
type Page = { sessions: Closed[]; next_before_id: number | null };
type Summary = { students: number; above_60: number; above_75: number; no_decisions: number; pending_sessions: number };

function SummaryCard({ account, id }: { account: Account; id: number }) {
  const [data, setData] = useState<Summary>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    account.read<Summary>(`faculty/assignments/${id}/attendance-summary`).then(
      value => { if (active) setData(value); }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [account, id]);
  return <section className="card">
    <h2>Semester attendance</h2>
    {error ? <p role="alert">Could not load the class summary. Reopen the report to retry.</p> :
      !data ? <p>Loading summary…</p> : <>
        <div className="thresholds">
          <div><strong>{data.above_60}</strong> {data.above_60 === 1 ? 'student' : 'students'} above 60%</div>
          <div><strong>{data.above_75}</strong> {data.above_75 === 1 ? 'student' : 'students'} above 75%</div>
        </div>
        <p>{data.students} students on closed class rosters · {data.no_decisions} with no decisions</p>
        <p>{data.pending_sessions} pending attendance records. Percentages use present and absent decisions only.</p>
      </>}
  </section>;
}

function Sessions({ account, path, onReview }: { account: Account; path: string; onReview: (s: Closed) => void }) {
  const [cursors, setCursors] = useState<number[]>([]);
  const cursor = cursors[cursors.length - 1];
  const url = path + (cursor ? '&before_id=' + cursor : '');
  const [result, setResult] = useState<{url: string; page: Page}>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    account.read<Page>(url).then(page => { if (active) setResult({url, page}); },
      () => { if (active) setError('Could not load class history.'); });
    return () => { active = false; };
  }, [account, url, retry]);
  async function download(id: number) {
    try {
      const blob = await account.read<Blob>(`faculty/sessions/${id}/attendance.csv`);
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `attendance-${id}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch { setError('CSV download failed. Please try again.'); }
  }
  const page = result?.url === url ? result.page : undefined;
  return <>
    {error && <p role="alert">{error} <button onClick={() => setRetry(r => r + 1)}>Reload</button></p>}
    {!page && !error && <p>Loading sessions…</p>}
    {page?.sessions.length === 0 && <p>No closed sessions match these dates.</p>}
    {page?.sessions.map(s => <article className="record card" key={s.id}>
      <h3>{s.topic}</h3>
      <p>{new Date(s.started_at).toLocaleString(undefined, {timeZone: 'UTC'})} UTC · Session #{s.id}</p>
      <div className="actions">
        <button onClick={() => onReview(s)}>Review roster</button>
        <button className="secondary" onClick={() => void download(s.id)}>Download CSV</button>
      </div>
    </article>)}
    <div className="actions">
      {cursors.length > 0 && <button onClick={() => setCursors(c => c.slice(0, -1))}>Newer sessions</button>}
      {page?.next_before_id && <button onClick={() => setCursors([...cursors, page.next_before_id!])}>Older sessions</button>}
    </div>
  </>;
}

export function History({ account, onBack, onReview }: {
  account: Account; onBack: () => void; onReview: (s: Closed) => void;
}) {
  const assignments = account.workspace.assignments;
  const [id, setId] = useState(assignments[0]?.id);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const query = new URLSearchParams();
  if (from) query.set('from_date', from);
  if (to) query.set('to_date', to);
  const path = `faculty/assignments/${id}/history?${query}`;
  return <main id="main-content" tabIndex={-1}>
    <div className="page-heading">
      <p className="eyebrow">Reporting</p>
      <h1>Attendance history<span>.</span></h1>
      <p>Review closed sessions or export a full semester across your classes.</p>
      <button className="secondary" onClick={onBack}>Back to classes</button>
    </div>
    <SemesterExport read={account.read} role="faculty" scopes={assignments}/>
    {id === undefined ? <p>No teaching assignments.</p> : <>
      <div className="card history-filter"><label>Class and semester
        <select value={id} onChange={e => setId(Number(e.target.value))}>
          {assignments.map(a => <option key={a.id} value={a.id}>
            {a.code} · {a.subject} · {a.section} · Semester {a.semester} · {a.academic_year}
          </option>)}
        </select>
      </label></div>
      <SummaryCard key={id} account={account} id={id}/>
      <section className="closed-sessions"><h2>Closed sessions</h2>
        <div className="actions"><label>From date (UTC)<input type="date" value={from} onChange={e => setFrom(e.target.value)}/></label>
          <label>Through date (UTC)<input type="date" value={to} onChange={e => setTo(e.target.value)}/></label></div>
        {from && to && from > to ? <p role="alert">Choose an end date on or after the start date.</p> :
          <Sessions key={path} account={account} path={path} onReview={onReview}/>}
      </section>
    </>}
  </main>;
}
