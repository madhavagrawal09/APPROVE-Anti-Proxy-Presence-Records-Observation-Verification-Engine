// Retry only the credential-free readiness request, never a login POST.
export async function waitForSignInService(url: string, onWaiting?: () => void) {
  const deadline = Date.now() + 90_000;
  let waiting = false;
  while (Date.now() < deadline) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.min(8_000, deadline - Date.now()));
    try {
      const response = await fetch(url, { credentials: 'omit', signal: controller.signal });
      if (response.ok && (await response.json()).status === 'ready') return;
    } catch {
      // A cold host can return an HTML loading page or drop the request.
    } finally {
      clearTimeout(timeout);
    }
    if (!waiting) { waiting = true; onWaiting?.(); }
    const delay = Math.min(3_000, deadline - Date.now());
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  }
  throw new Error('The attendance service is still unavailable. Try again in a moment.');
}
