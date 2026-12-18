import { useEffect, useState } from 'react';
import type { Account, ClassSession } from './api';

type PendingSession = ClassSession & { closed_at: string | null; pending: number };

export function ReviewNotifications({account, onReview}: {
  account: Account;
  onReview: (session: ClassSession) => void;
}) {
  const [sessions, setSessions] = useState<PendingSession[]>([]);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let disposed = false, busy = false;
    async function refresh() {
      if (disposed || busy || document.hidden) return;
      busy = true;
      try {
        const next = await account.read<PendingSession[]>('faculty/review-notifications');
        if (!disposed) {
          setSessions(next);
          setUnavailable(false);
        }
      } catch {
        if (!disposed) {
          setSessions([]);
          setUnavailable(true);
        }
      } finally { busy = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [account]);

  // Keep only a short announcement live. Do not re-announce the full list on every refresh.
  const pending = sessions.reduce((sum, session) => sum + session.pending, 0);
  return <section aria-label="Private review notifications">
    <div role="status">
      {unavailable ? <p>Review notifications temporarily unavailable.</p> :
        pending > 0 && <p><strong>{pending} {pending === 1 ? 'check-in needs' : 'check-ins need'} review</strong>
          {sessions.length === 20 ? ' in the latest 20 sessions' : ''}.</p>}
    </div>
    {sessions.length > 0 && <details className="card">
      <summary>Show review notifications</summary>
      <ul>{sessions.map(session => <li key={session.id}>
        <strong>{session.topic}</strong> · Class #{session.id} · {session.pending} pending
        {session.closed_at
          ? <div><button className="secondary" onClick={() => onReview(session)}>Review {session.topic} (#{session.id})</button></div>
          : <div>Class open. Review after class closes if checks are still incomplete.</div>}
      </li>)}</ul>
    </details>}
  </section>;
}
