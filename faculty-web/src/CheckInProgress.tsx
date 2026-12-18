import { useEffect, useState } from 'react';
import type { Account } from './api';

type Progress = { eligible: number; attempted: number; present: number };

export function CheckInProgress({ account, id }: { account: Account; id: number }) {
  const [result, setResult] = useState<Progress | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let stopped = false, busy = false;
    async function read() {
      if (document.hidden || busy || stopped) return;
      busy = true;
      try {
        const next = await account.read<Progress>(`faculty/sessions/${id}/check-in-progress`);
        if (!stopped) { setResult(next); setUnavailable(false); }
      } catch {
        if (!stopped) setUnavailable(true);
      } finally { busy = false; }
    }
    void read();
    const timer = window.setInterval(read, 15_000);
    document.addEventListener('visibilitychange', read);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [account, id]);
  return <div aria-label="Private class check-in progress">
    {result ? <p><strong>{result.attempted}/{result.eligible}</strong> attempted check-in · {result.present} marked Present
      {unavailable && ' · Last known count'}</p> :
      <p>{unavailable ? 'Check-in count temporarily unavailable.' : 'Loading check-in count…'}</p>}
  </div>;
}
