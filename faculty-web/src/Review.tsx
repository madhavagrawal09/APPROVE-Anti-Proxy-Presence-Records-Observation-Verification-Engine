import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, type Account, type ClassSession } from './api';

type Status = 'PRESENT' | 'ABSENT' | 'PENDING_REVIEW';
type Decision = {
  student_id: number;
  status: Status;
  version: number;
  reason: string | null;
  reviewer_user_id: number | null;
  reviewed_at: string | null;
};
type Row = Decision & {
  full_name: string;
  enrollment_number: string;
  attempted_at: string | null;
  qr_verified_at: string | null;
  ble_verified_at: string | null;
  device_verified_at: string | null;
};
const labels = { PRESENT: 'Present', ABSENT: 'Absent', PENDING_REVIEW: 'Pending review' };

function evidence(row: Row) {
  if (!row.attempted_at) {
    return row.status === 'ABSENT' && row.version === 0
      ? 'No-show · no check-in attempt recorded'
      : 'No check-in attempt recorded';
  }
  const verified = [
    row.qr_verified_at && 'QR',
    row.ble_verified_at && 'BLE',
    row.device_verified_at && 'device',
  ].filter(Boolean);
  return verified.length
    ? 'Verified evidence: ' + verified.join(', ')
    : 'Check-in attempted · no verified evidence';
}

export function Review({
  account,
  session,
  onBack,
}: {
  account: Account;
  session: ClassSession;
  onBack: () => void;
}) {
  const [filter, setFilter] = useState<Status | 'ALL'>('ALL');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const path = `faculty/sessions/${session.id}/review`;
  const load = useCallback(async () => {
    setBusy(true);
    setRows(null);
    setEditing(null);
    setError('');
    try {
      setRows(await account.read<Row[]>(path));
    } catch {
      setError('Could not load the review roster. Reload or sign in again.');
    } finally {
      setBusy(false);
    }
  }, [account, path]);
  useEffect(() => {
    void load();
  }, [load]);
  async function save(event: FormEvent<HTMLFormElement>, row: Row) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const reason = String(form.get('reason')).trim();
    if (!reason) {
      setError('Enter a reason for the attendance decision.');
      return;
    }
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const receipt = await account.read<Decision>(path + '/' + row.student_id, {
        status: form.get('status'),
        reason,
        expected_version: row.version,
      });
      setRows(
        (old) => old?.map((r) => (r.student_id === row.student_id ? { ...r, ...receipt } : r)) ?? null,
      );
      setEditing(null);
      setMessage('Attendance decision saved.');
    } catch (e) {
      setMessage(
        e instanceof ApiError && e.status === 409
          ? 'The decision changed. Check the latest record before making another edit.'
          : 'Save could not be confirmed. Check the latest record before trying again.',
      );
      await load();
    } finally {
      setBusy(false);
    }
  }
  const visible = rows?.filter(row => filter === 'ALL' || row.status === filter);
  return (
    <main id="main-content" tabIndex={-1}>
      <button className="secondary" onClick={onBack} disabled={busy}>
        ← Class sessions
      </button>
      <p className="eyebrow recent">Private faculty review · Class #{session.id}</p>
      <h1>
        Review attendance<span>.</span>
      </h1>
      <h2>{session.topic}</h2>
      <p className="privacy-note">Private roster. Stop sharing your screen before reviewing student records.</p>
      {rows && rows.length > 0 && <label className="review-filter">Show attendance status
        <select aria-label="Show attendance status" value={filter} disabled={busy || editing !== null}
          onChange={e => setFilter(e.target.value as Status | 'ALL')}>
          <option value="ALL">All students ({rows.length})</option>
          {Object.entries(labels).map(([value, text]) => <option key={value} value={value}>
            {text} ({rows.filter(row => row.status === value).length})
          </option>)}
        </select>
      </label>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {rows === null && (busy ? <p>Loading roster…</p> : <button onClick={load}>Reload roster</button>)}
      {rows?.length === 0 && <p>No students were on this class roster.</p>}
      {!!rows?.length && visible?.length === 0 && <p>No students match this status.</p>}
      <div className="review-list">{visible?.map((row) => (
        <article key={row.student_id} className="card record">
          <div className="record-head">
            <h3>{row.full_name}</h3>
            <strong className={`status-pill status-${row.status.toLowerCase()}`}>{labels[row.status]}</strong>
          </div>
          <p>
            {row.enrollment_number} · {evidence(row)}
          </p>
          {row.attempted_at && <details className="review-evidence">
            <summary>Check-in details</summary>
            <dl>
              <div><dt>First attempt</dt><dd>{new Date(row.attempted_at).toLocaleString()}</dd></div>
              {([
                ['Classroom QR', row.qr_verified_at],
                ['Room Bluetooth', row.ble_verified_at],
                ['Registered device proof', row.device_verified_at],
              ] as const).map(([label, value]) =>
                <div key={label}><dt>{label}</dt><dd>{value ? new Date(value).toLocaleString() : 'Not verified'}</dd></div>
              )}
            </dl>
            <p>“Not verified” means no accepted proof was recorded. The reason may be unknown.</p>
          </details>}
          {row.reviewed_at && (
            <p className="decision">
              Faculty #{row.reviewer_user_id} · {new Date(row.reviewed_at).toLocaleString()}
              <br />
              {row.reason}
            </p>
          )}
          {editing === row.student_id ? (
            <form onSubmit={(e) => save(e, row)}>
              <label>
                Attendance decision
                <select name="status">
                  {(['PRESENT', 'ABSENT'] as const)
                    .filter((s) => s !== row.status)
                    .map((s) => (
                      <option key={s} value={s}>
                        {labels[s]}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Reason
                <textarea name="reason" required maxLength={500} />
              </label>
              <div className="actions">
                <button disabled={busy}>Save decision</button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditing(null);
                    setError('');
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                setEditing(row.student_id);
                setMessage('');
                setError('');
              }}
            >
              Change attendance
            </button>
          )}
        </article>
      ))}</div>
    </main>
  );
}
