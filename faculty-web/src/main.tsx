import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/600.css';
import './style.css';
import './design-lab.css';
import { History } from './History';
import { activateAccount, adminSignIn, signIn, type AdminAccount, type Account, type ClassSession } from './api';
import { AdminRoster } from './AdminRoster';
import { Review } from './Review';
import { CheckInProgress } from './CheckInProgress';
import { ReviewNotifications } from './ReviewNotifications';
import { Display } from './Display';
import { AdminSessionGuard } from './AdminSessionGuard';
import { PasswordField } from './PasswordField';
import { WorkspaceNav } from './WorkspaceNav';

const adminPortal = window.location.pathname.replace(/\/$/, '') === '/admin';
document.title = adminPortal ? 'Admin workspace · APPROVE' : 'Faculty workspace · APPROVE';

function Login({ authenticate, timedOut }: { timedOut?: boolean; authenticate: (username: string, password: string, onWaiting: () => void) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [activating, setActivating] = useState(false);
  const [notice, setNotice] = useState('');
  const [warming, setWarming] = useState(false);
  const signInLock = useRef(false);
  async function activate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const password = String(data.get('new-password'));
    setError('');
    if (password !== data.get('confirm-password')) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await activateAccount(String(data.get('activation-code')).trim(), password);
      setActivating(false);
      setNotice('Account activated. Sign in with the username your admin provided and your new password.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Activation could not be confirmed. Try signing in with your new password first.');
    } finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (signInLock.current) return;
    signInLock.current = true;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await authenticate(String(data.get('username')).trim(), String(data.get('password')), () => setWarming(true));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in unavailable.');
    } finally {
      signInLock.current = false;
      setWarming(false);
      setBusy(false);
    }
  }
  return (
    <main className="login" id="main-content" tabIndex={-1}>
      <section className="intro">
        <p className="eyebrow">{adminPortal ? 'Administration' : 'Teaching workspace'}</p>
        <h1>{adminPortal ? 'Set up your campus.' : 'Start class with confidence.'}</h1>
        <p>{adminPortal ? 'Manage your roster, activate accounts, and download attendance reports.' :
          'Open a class, share a rotating QR, and review attendance when the session ends.'}</p>
        <div className="login-preview" aria-hidden="true">
          {(adminPortal ? ['Import a roster', 'Set up accounts', 'Export attendance'] :
            ['Start a class', 'Share the class QR', 'Review attendance']).map((step, index) =>
            <span key={step}><b>0{index + 1}</b>{step}</span>)}
        </div>
      </section>
      {activating ? <form key="activation" onSubmit={activate} className="card">
        <h2>Activate faculty account</h2>
        <label>Activation code
          <input name="activation-code" minLength={1} maxLength={128} required autoComplete="off"
            autoCapitalize="none" spellCheck={false} disabled={busy}/>
        </label>
        <PasswordField label="New password" name="new-password" minLength={12} maxLength={128}
          required autoComplete="new-password" disabled={busy}/>
        <PasswordField label="Confirm new password" name="confirm-password" minLength={12} maxLength={128}
          required autoComplete="new-password" disabled={busy}/>
        <p>Use at least 12 characters. Your activation code is single-use.</p>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy}>{busy ? 'Activating…' : 'Set faculty password'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => {setActivating(false); setError('');}}>Back to sign in</button>
      </form> : <form key="sign-in" onSubmit={submit} className="card">
        <h2>{adminPortal ? 'Administrator sign-in' : 'Faculty sign-in'}</h2>
        {timedOut && <p role="status">Your session timed out. Sign in again.</p>}
        <label>
          Username
          <input autoComplete="username" name="username" required readOnly={busy} autoCapitalize="none" />
        </label>
        <PasswordField label="Password" autoComplete="current-password" name="password" required readOnly={busy}/>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {warming && <p role="status">Starting the attendance service. Your sign-in will continue automatically.</p>}
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {!adminPortal && <button type="button" className="secondary" disabled={busy}
          onClick={() => {setActivating(true); setError(''); setNotice('');}}>Activate faculty account</button>}
        <a className="portal-link" href={adminPortal ? '/' : '/admin'}>{adminPortal ? 'Faculty sign-in' : 'Administrator sign-in'}</a>
      </form>}
    </main>
  );
}

function closureTime(value: string) {
  // SQLite serializes stored UTC timestamps without an offset.
  const utc = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : value + 'Z';
  return new Date(utc).toLocaleString();
}

function Classroom({ account, projected, setProjected }: {
  account: Account; projected: boolean; setProjected: (value: boolean) => void;
}) {
  const [workspace, setWorkspace] = useState(account.workspace);
  const [active, setActive] = useState<ClassSession | null>(null);
  const [closed, setClosed] = useState<ClassSession | null>(null);
  const [review, setReview] = useState<ClassSession | null>(null);
  const [history, setHistory] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState('');
  const finish = useCallback(
    (closedAt?: string) => {
      if (!active) return;
      setWorkspace((w) => ({
        ...w,
        sessions: w.sessions.filter((s) => s.id !== active.id),
        recent_closed: closedAt
          ? [
              { ...active, closed_at: closedAt },
              ...w.recent_closed.filter((s) => s.id !== active.id),
            ].slice(0, 20)
          : w.recent_closed,
      }));
      setClosed(active);
      setActive(null);
      setConfirm(false);
      setProjected(false);
      setError('');
    },
    [active, setProjected],
  );
  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const data = new FormData(event.currentTarget);
    const input = {
      assignment_id: Number(data.get('assignment')),
      room_id: Number(data.get('room')),
      topic: String(data.get('topic')).trim(),
    };
    try {
      const { id } = await account.read<{ id: number }>('faculty/sessions', input);
      const session = { ...input, id };
      setWorkspace((w) => ({ ...w, sessions: [session, ...w.sessions] }));
      setActive(session);
      setClosed(null);
    } catch {
      setUnknown(true);
      setError('Start could not be confirmed. Reload your open classes before trying again.');
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    setBusy(true);
    try {
      setWorkspace(await account.read<typeof workspace>('faculty/workspace'));
      setUnknown(false);
      setError('');
    } catch {
      setError('Could not load classes. Check your connection or sign in again.');
    } finally {
      setBusy(false);
    }
  }
  async function close() {
    if (!active) return;
    setBusy(true);
    setError('');
    try {
      const receipt = await account.read<{ closed_at: string }>(
        `faculty/sessions/${active.id}/close`,
        {},
      );
      finish(receipt.closed_at);
    } catch {
      setError('Closure could not be confirmed. Retry to confirm the class is closed.');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!projected) return;
    const exit = (event: KeyboardEvent) => { if (event.key === 'Escape') setProjected(false); };
    document.addEventListener('keydown', exit);
    return () => document.removeEventListener('keydown', exit);
  }, [projected, setProjected]);
  const assignment = workspace.assignments.find((a) => a.id === active?.assignment_id);
  const room = workspace.rooms.find((r) => r.id === active?.room_id);
  if (active && projected) return <main className="projector" id="main-content" tabIndex={-1}>
    <div className="projector-head">
      <span className="projector-brand">APPROVE</span>
      <button className="secondary" autoFocus onClick={() => setProjected(false)}>Exit projector</button>
    </div>
    <div className="projector-content" aria-label="Projector view">
      <section>
        <p className="eyebrow">Live check-in</p>
        <h1>{active.topic}</h1>
        <p>{assignment?.subject}{assignment && ' · ' + assignment.section}</p>
        <p>Scan the code in the APPROVE student app.</p>
      </section>
      <section className="card codecard"><Display account={account} id={active.id} onClosed={finish}/></section>
    </div>
  </main>;
  return <div className="workspace-shell">
    <WorkspaceNav title="Faculty workspace" current={review ? 'review' : history ? 'reports' : 'classes'} links={[
      {icon:'classes',label:'Classes',select:() => {setReview(null); setHistory(false);}},
      {icon:'reports',label:'Reports',select:() => {setReview(null); setHistory(true);}},
      ...(review ? [{icon:'review' as const,label:'Private review',select:() => {}}] : []),
    ]}/>
    {review ? <Review account={account} session={review} onBack={() => setReview(null)}/> :
      history ? <History account={account} onBack={() => setHistory(false)} onReview={setReview}/> :
    <main id="main-content" tabIndex={-1}>
      <div className="page-heading">
        <p className="eyebrow">{active ? 'Attendance in progress' : 'Teaching overview'}</p>
        <h1>{active ? 'Live classroom' : 'Class sessions'}<span>.</span></h1>
        <p>{active ? 'Manage the current session or switch to a clean view for the projector.' :
          'Open a class, resume check-in, or review a closed session.'}</p>
      </div>
      <ReviewNotifications account={account} onReview={setReview}/>
      {!active && <div className="stats" aria-label="Your classes at a glance">
        <div><span>Teaching assignments</span><strong>{workspace.assignments.length}</strong></div>
        <div><span>Open classes</span><strong>{workspace.sessions.length}</strong></div>
        <div><span>Recent closed classes</span><strong>{workspace.recent_closed.length}</strong></div>
      </div>}
      {error && <p role="alert">{error}</p>}
      {active ? (
        <div className="grid live">
          <section className="card live-details">
            <p className="eyebrow">Session #{active.id}</p>
            <h2>{active.topic}</h2>
            <p>
              {assignment?.subject} · {assignment?.section}
            </p>
            <p>{room?.name}</p>
            <hr />
            <p>Students can scan the classroom code in the APPROVE student app.</p>
            <p>Room Bluetooth comes from a separate Android phone running APPROVE Room Anchor, registered to this classroom.</p>
            {!confirm && <CheckInProgress key={active.id} account={account} id={active.id}/>}
            {confirm ? (
              <>
                <p>Close this class and stop student check-ins?</p>
                <div className="actions">
                  <button disabled={busy} onClick={close}>
                    Confirm close
                  </button>
                  <button className="secondary" disabled={busy} onClick={() => setConfirm(false)}>
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <div className="actions">
                <button onClick={() => setProjected(true)}>Open projector view</button>
                <button className="secondary" onClick={() => setConfirm(true)}>Close class</button>
              </div>
            )}
          </section>
          <section className="card codecard">
            <h2>Student check-in</h2>
            {confirm ? (
              <p>Display paused while closing.</p>
            ) : (
              <Display account={account} id={active.id} onClosed={finish} />
            )}
          </section>
        </div>
      ) : (
        <div className="grid">
          <form className="card" onSubmit={start}>
            <p className="eyebrow">New session</p>
            <h2>Start a class</h2>
            <label>
              Teaching assignment
              <select name="assignment" required>
                {!workspace.assignments.length && <option value="">No teaching assignments</option>}
                {workspace.assignments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} · {a.subject} · {a.section} · Sem {a.semester}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Room
              <select name="room" required>
                {!workspace.rooms.length && <option value="">No rooms available</option>}
                {workspace.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.building && ' · ' + r.building}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Class topic
              <input
                name="topic"
                required
                pattern=".*\S.*"
                maxLength={200}
                placeholder="Enter the topic for this class"
              />
            </label>
            <button
              disabled={busy || unknown || !workspace.assignments.length || !workspace.rooms.length}
            >
              Start class
            </button>
          </form>
          <aside className="card class-list">
            <h2>Open classes</h2>
            {closed && (
              <div className="notice">
                <p role="status">Class closed · {closed.topic}</p>
                <p>Stop sharing your screen before opening student records.</p>
                <button onClick={() => setReview(closed)}>Review attendance</button>
              </div>
            )}
            {!workspace.sessions.length && <p>You have no open classes.</p>}
            {workspace.sessions.map((s) => (
              <button
                className="session"
                key={s.id}
                disabled={busy}
                onClick={() => {
                  setError('');
                  setActive(s);
                }}
              >
                {s.topic} <span>Resume →</span>
              </button>
            ))}
            <button className="secondary" disabled={busy} onClick={reload}>
              Reload classes
            </button>
            <section className="recent">
              <h2>Recent closed classes</h2>
              <button className="secondary" onClick={() => setHistory(true)}>Attendance history and reports</button>
              {workspace.recent_closed.length ? (
                <p>Open a private roster after you stop sharing your screen.</p>
              ) : (
                <p>No recent closed classes.</p>
              )}
              {workspace.recent_closed.map((s) => (
                <button className="session" key={s.id} disabled={busy} onClick={() => setReview(s)}>
                  <strong>{s.topic}</strong>
                  <span>
                    {closureTime(s.closed_at)} · #{s.id}
                  </span>
                </button>
              ))}
            </section>
          </aside>
        </div>
      )}
    </main>}
  </div>;
}

function App() {
  const [account, setAccount] = useState<({kind: 'faculty'; session: Account} | {kind: 'admin'; session: AdminAccount}) | null>(null);
  const [projected, setProjected] = useState(false);
  const [timedOut,setTimedOut] = useState(false);
  const adminExpired = useCallback(() => {
    setAccount(null);
    setTimedOut(true);
  }, []);
  return (
    <>
      {!projected && <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="topbar">
        <div className="brand">
          <img className="brand-logo" src="/approve-logo.png" width={40} height={40} alt="" />
          <div><strong>APPROVE</strong><span>Attendance workspace</span></div>
        </div>
        {account && (
          <div className="identity">
            <span title={account.session.username}>{account.session.username}</span>
            <button
              onClick={() => {
                void account.session.signOut().catch(() => {});
                setProjected(false);
                setAccount(null);
              }}
            >
              Sign out
            </button>
          </div>
        )}
      </header>
      </>}
      {account?.kind === 'admin' ? <AdminSessionGuard session={account.session} onTimeout={adminExpired}>
        <AdminRoster account={account.session}/>
      </AdminSessionGuard> :
        account?.kind === 'faculty' ? <Classroom account={account.session} projected={projected} setProjected={setProjected}/> :
          <Login timedOut={timedOut} authenticate={async (username, password, onWaiting) => {
            if (adminPortal) {
              const session = await adminSignIn(username, password, onWaiting);
              setTimedOut(false);
              setAccount({kind: 'admin', session});
            }
            else setAccount({kind: 'faculty', session: await signIn(username, password, onWaiting)});
          }}/>}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
