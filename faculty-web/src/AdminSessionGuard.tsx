import { useEffect, useState, type ReactNode } from 'react';
import type { AdminAccount } from './api';

const WARNING_MS = 60_000;
const MIN_ACTIVITY_INTERVAL_MS = 15_000;

export function AdminSessionGuard({session,onTimeout,children}: {
  session:AdminAccount;onTimeout:()=>void;children:ReactNode;
}) {
  const [warning,setWarning] = useState(false);
  useEffect(() => {
    if (session.initialAdminDeadline === undefined) return;
    let timer = 0, removed = false, locked = false, inflight = false;
    let wallDeadline = session.initialAdminDeadline;
    let monotonicDeadline = performance.now() + (wallDeadline - Date.now());
    let lastActivity = Date.now();
    const remaining = () => Math.min(wallDeadline - Date.now(), monotonicDeadline - performance.now());
    function lock() {
      if (removed || locked) return;
      locked = true;
      window.clearTimeout(timer);
      session.discard();
      onTimeout();
    }
    function tick() {
      window.clearTimeout(timer);
      if (removed || locked) return;
      const ms = remaining();
      if (ms <= 0) {lock(); return;}
      setWarning(ms <= WARNING_MS);
      timer = window.setTimeout(tick, ms <= WARNING_MS ? ms : ms - WARNING_MS);
    }
    async function activity(event:Event) {
      if (!event.isTrusted || removed || locked || document.visibilityState !== 'visible') return;
      if (remaining() <= 0) {lock(); return;}
      if (inflight || Date.now() - lastActivity < MIN_ACTIVITY_INTERVAL_MS) return;
      const wall = Date.now(), monotonic = performance.now();
      lastActivity = wall;
      inflight = true;
      try {
        const result = await session.read<{admin_session_expires_in:number}>('auth/admin-activity', {});
        if (removed || locked || !Number.isFinite(result.admin_session_expires_in)) return;
        wallDeadline = wall + result.admin_session_expires_in * 1000;
        monotonicDeadline = monotonic + result.admin_session_expires_in * 1000;
        tick();
      } catch {
        // An offline or failed activity signal does not extend the deadline.
      } finally {inflight = false;}
    }
    const stop = session.onAdminExpiry(lock);
    document.addEventListener('pointerdown', activity, true);
    document.addEventListener('keydown', activity, true);
    document.addEventListener('wheel', activity, {passive:true,capture:true});
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    tick();
    return () => {
      removed = true;
      window.clearTimeout(timer);
      stop();
      document.removeEventListener('pointerdown', activity, true);
      document.removeEventListener('keydown', activity, true);
      document.removeEventListener('wheel', activity, true);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, [session,onTimeout]);
  return <>
    {warning && <p className="notice" role="status">
      Your admin session will expire in less than a minute. Save your work now.
    </p>}
    {children}
  </>;
}
