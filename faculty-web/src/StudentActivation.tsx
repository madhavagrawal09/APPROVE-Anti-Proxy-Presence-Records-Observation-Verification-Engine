import { useRef, useState, type FormEvent } from 'react';
import { ApiError, type AdminAccount } from './api';

export function StudentActivation({ account }: { account: AdminAccount }) {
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
    <h2 id="student-activation">Reissue a student code</h2>
    <p>Use this for a pending student whose code was lost, expired, or not downloaded. A new code replaces any previous code. Share it privately.</p>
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
