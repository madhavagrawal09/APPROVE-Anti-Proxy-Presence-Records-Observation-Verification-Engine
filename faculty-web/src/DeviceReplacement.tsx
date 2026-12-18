import { useRef, useState, type FormEvent } from 'react';
import { ApiError, type AdminAccount } from './api';

type Binding = { student_id: number; enrollment_number: string; full_name: string; device_id: number | null; fingerprint: string | null };

export function DeviceReplacement({ account }: { account: AdminAccount }) {
  const [enrollment, setEnrollment] = useState('');
  const [found, setFound] = useState<Binding | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const lock = useRef(false);
  function reset() {
    setFound(null); setConfirm(false); setReason(''); setNotice(''); setError('');
  }
  async function lookup(event: FormEvent) {
    event.preventDefault();
    if (lock.current || !enrollment.trim()) return;
    lock.current = true; setBusy(true); reset();
    try {
      setFound(await account.read<Binding>('admin/student-device-binding?enrollment_number=' +
        encodeURIComponent(enrollment.trim())));
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'No student matches that enrollment number.' :
        'Could not verify the active binding. Look up the student again.');
    } finally { lock.current = false; setBusy(false); }
  }
  async function revoke(event: FormEvent) {
    event.preventDefault();
    if (lock.current || !found?.device_id || !confirm || !reason.trim()) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const result = await account.read<{id: number; revoked: boolean}>(
        `admin/students/${found.student_id}/devices/revoke-for-replacement`,
        {device_id:found.device_id, reason:reason.trim()});
      if (result.id !== found.device_id || !result.revoked) throw new Error();
      setFound(null);
      setNotice('Old binding revoked. Ask the student to sign in on the replacement phone and submit a new binding request. Verify its public-key fingerprint in Device approvals before approving it.');
    } catch {
      setFound(null);
      setError('Revocation could not be confirmed. Look up the student again before taking another action.');
    } finally { lock.current = false; setBusy(false); setConfirm(false); setReason(''); }
  }
  return <section className="card" aria-labelledby="device-replacement">
    <h2 id="device-replacement">Replace a registered phone</h2>
    <p>Verify the student’s identity first. Revocation disables check-in from the old phone. It does not approve another phone or change past attendance.</p>
    <form onSubmit={lookup}>
      <label>Enrollment number for device replacement
        <input required maxLength={40} autoComplete="off" value={enrollment} disabled={busy}
          onChange={e => {setEnrollment(e.target.value); reset();}}/>
      </label>
      <button disabled={busy || !enrollment.trim()}>Find current binding</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {found && <>
      <h3>{found.full_name} · {found.enrollment_number}</h3>
      {found.device_id === null ? <p>No active binding. Ask the student to submit a request from their new phone, then review it under Device approvals.</p> : <>
        <p>Device #{found.device_id} · Approved public-key fingerprint:
          {' '}<code style={{overflowWrap:'anywhere'}}>{found.fingerprint}</code></p>
        {confirm ? <form onSubmit={revoke}>
          <p>The reason is recorded in the audit log. Do not include passwords or activation codes.</p>
          <label>Reason for revocation
            <textarea required value={reason} maxLength={500} disabled={busy} onChange={e => setReason(e.target.value)}/>
          </label>
          <button disabled={busy || !reason.trim()}>Confirm revocation</button>
          <button className="secondary" type="button" disabled={busy}
            onClick={() => {setConfirm(false); setReason('');}}>Cancel revocation</button>
        </form> : <button disabled={busy} onClick={() => setConfirm(true)}>Review revocation</button>}
      </>}
    </>}
  </section>;
}
