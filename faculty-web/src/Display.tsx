import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { ApiError, type Account } from './api';

type Code = { scan_payload: string; issued_at: string; expires_at: string };
export function Display({
  account,
  id,
  onClosed,
}: {
  account: Account;
  id: number;
  onClosed: () => void;
}) {
  const [code, setCode] = useState<{ payload: string; deadline: number } | null>(null);
  const [message, setMessage] = useState('Getting classroom code…');
  const [clock, setClock] = useState(() => performance.now());
  useEffect(() => {
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      const current = ++generation;
      clearTimeout(timer);
      setCode(null);
      if (document.hidden) return;
      try {
        const started = performance.now();
        const next = await account.read<Code>(`faculty/sessions/${id}/qr`);
        if (current !== generation) return;
        // Bound the display lifetime using server times and the full round trip.
        const deadline = started + (Date.parse(next.expires_at) - Date.parse(next.issued_at));
        const remaining = deadline - performance.now();
        if (!Number.isFinite(remaining) || remaining <= 0) throw new Error();
        setClock(performance.now());
        setCode({ payload: next.scan_payload, deadline });
        timer = setTimeout(update, remaining);
      } catch (error) {
        if (current !== generation) return;
        if (error instanceof ApiError && error.status === 409) {
          onClosed();
          return;
        }
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          setMessage('Access unavailable. Sign out and sign in again.');
          return;
        }
        setMessage('Code unavailable. Reconnecting…');
        timer = setTimeout(update, 2500);
      }
    }
    void update();
    const tick = setInterval(() => setClock(performance.now()), 250);
    document.addEventListener('visibilitychange', update);
    return () => {
      ++generation;
      clearTimeout(timer);
      clearInterval(tick);
      document.removeEventListener('visibilitychange', update);
    };
  }, [account, id, onClosed]);
  const seconds = code ? Math.ceil((code.deadline - clock) / 1000) : 0;
  return (
    <div className="display">
      <div className="qr">
        {code && seconds > 0 ? (
          <QRCodeSVG value={code.payload} size={350} marginSize={4} title="Student check-in code" />
        ) : (
          <p role="status">{message}</p>
        )}
      </div>
      <p>{seconds > 0 ? `New code in ${seconds}s` : 'Waiting for a current code'}</p>
    </div>
  );
}
