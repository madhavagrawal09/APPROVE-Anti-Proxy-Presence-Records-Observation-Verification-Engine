import { useRef, useState } from 'react';
import type { AdminAccount } from './api';

type Entry = {
  id: number;
  actor_user_id: number | null;
  created_at: string;
  session_id: number | null;
  student_id: number | null;
  previous: string | null;
  status: string | null;
  reason: string | null;
};
type Receipt = { items: Entry[]; before_id: number | null };
const decisionLabel = (value: string | null) =>
  value === 'PRESENT' ? 'Present' : value === 'ABSENT' ? 'Absent' :
  value === 'PENDING_REVIEW' ? 'Pending review' : 'Unavailable';

export function AdminAudit({ account }: { account: AdminAccount }) {
  const [data, setData] = useState<Receipt | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function load(before?: number) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      setData(await account.read<Receipt>('admin/attendance-correction-audit' +
        (before ? '?before_id=' + before : '')));
    } catch {
      setData(null);
      setError('Correction history could not be loaded. Try again.');
    } finally { lock.current = false; setBusy(false); }
  }
  return <section className="card" aria-labelledby="correction-history">
    <h2 id="correction-history">Attendance corrections</h2>
    <p>Read-only history of decisions recorded by faculty. Students are identified by their internal record number.</p>
    <button disabled={busy} onClick={() => void load()}>Load latest corrections</button>
    {error && <p role="alert">{error}</p>}
    {data?.items.length === 0 && <p role="status">No corrections found.</p>}
    {data?.items.map(row => <article key={row.id} className="card">
      <h3>{decisionLabel(row.previous)} → {decisionLabel(row.status)}</h3>
      <p>Class #{row.session_id ?? '—'} · Student record #{row.student_id ?? '—'}</p>
      <p>Actor #{row.actor_user_id ?? '—'} · {new Date(row.created_at).toLocaleString()}</p>
      <p>Reason: {row.reason || 'Not recorded'}</p>
    </article>)}
    {!!data?.before_id && <button disabled={busy} onClick={() => void load(data.before_id!)}>Load older corrections</button>}
  </section>;
}
