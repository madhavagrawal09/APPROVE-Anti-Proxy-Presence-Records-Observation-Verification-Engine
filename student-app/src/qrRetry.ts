import type { Scan } from './api';

export type QrRetry = { session: string; proof: string };

// Allow one full display rotation plus a modest wait for refresh/camera detection.
export const qrRetryWaitMs = 20_000;

export function freshRetry(attempt: QrRetry, next: Scan | null): next is Scan {
  return next !== null && next.session === attempt.session && next.proof !== attempt.proof;
}
