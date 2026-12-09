import { useCallback, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/600.css';
import './style.css';
import { signIn, type Account, type ClassSession } from './api';
import { Display } from './Display';

function Login({ onLogin }: { onLogin: (account: Account) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError('');
    try {
      onLogin(await signIn(String(data.get('username')).trim(), String(data.get('password'))));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in unavailable.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <section className="intro">
        <p className="eyebrow">Faculty workspace</p>
        <h1>
          Classroom
          <br />
          check-in<span>.</span>
        </h1>
        <p>Start your class and share its attendance code with students.</p>
        <div className="motif" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => (
            <i key={i} />
          ))}
        </div>
      </section>
      <form onSubmit={submit} className="card">
        <h2>Faculty sign-in</h2>
        <label>
          Username
          <input autoComplete="username" name="username" required autoCapitalize="none" />
        </label>
        <label>
          Password
          <input autoComplete="current-password" name="password" type="password" required />
        </label>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}

function Classroom({ account }: { account: Account }) {
  const [workspace, setWorkspace] = useState(account.workspace);
  const [active, setActive] = useState<ClassSession | null>(null);
  const [closed, setClosed] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState('');
  const finish = useCallback(() => {
    if (!active) return;
    setWorkspace((w) => ({ ...w, sessions: w.sessions.filter((s) => s.id !== active.id) }));
    setClosed(active.topic);
    setActive(null);
    setConfirm(false);
    setError('');
  }, [active]);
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
      setClosed('');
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
      await account.read(`faculty/sessions/${active.id}/close`, {});
      finish();
    } catch {
      setError('Closure could not be confirmed. Retry to confirm the class is closed.');
    } finally {
      setBusy(false);
    }
  }
  const assignment = workspace.assignments.find((a) => a.id === active?.assignment_id);
  const room = workspace.rooms.find((r) => r.id === active?.room_id);
  return (
    <main>
      <p className="eyebrow">Faculty workspace</p>
      <h1>
        {active ? 'Live classroom' : 'Class sessions'}
        <span>.</span>
      </h1>
      {error && <p role="alert">{error}</p>}
      {active ? (
        <div className="grid live">
          <section>
            <h2>{active.topic}</h2>
            <p>
              {assignment?.subject} · {assignment?.section}
            </p>
            <p>{room?.name}</p>
            <hr />
            <p>Students can scan the classroom code in the APPROVE student app.</p>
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
              <button className="secondary" onClick={() => setConfirm(true)}>
                Close class
              </button>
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
          <aside>
            <h2>Open classes</h2>
            {closed && (
              <p role="status" className="notice">
                Class closed · {closed}
              </p>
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
          </aside>
        </div>
      )}
    </main>
  );
}

function App() {
  const [account, setAccount] = useState<Account | null>(null);
  return (
    <>
      <header>
        <div className="brand">
          <i aria-hidden="true">✓</i> APPROVE
        </div>
        {account && (
          <div className="identity">
            {account.username}
            <button
              onClick={() => {
                void account.signOut().catch(() => {});
                setAccount(null);
              }}
            >
              Sign out
            </button>
          </div>
        )}
      </header>
      {account ? <Classroom account={account} /> : <Login onLogin={setAccount} />}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
