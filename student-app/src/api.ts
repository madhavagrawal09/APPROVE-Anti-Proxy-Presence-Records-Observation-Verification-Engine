export type AttendanceTotals = { present: number; absent: number; pending: number; percentage: number | null };
export type SemesterReport = AttendanceTotals & {
  semester_id: number; semester: number; academic_year: string;
  subjects: (AttendanceTotals & {subject_id: number; subject: string; code: string})[];
};
export type Scan = { session: string | null; proof: string };
export type Auth = { username: string; access: string; refresh?: string };
export type CheckIn =
  | { kind: 'pending'; at: string }
  | { kind: 'rescan' }
  | { kind: 'unavailable'; message: string };

const raw = /^qr1\.[a-f0-9]{64}$/;
const wrapped = /^approve:check-in:v1:([1-9][0-9]{0,9}):(qr1\.[a-f0-9]{64})$/;
export function validSession(value: string) {
  return /^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= 2147483647;
}
export function parseScan(value: string): Scan | null {
  if (value.length === 68 && raw.test(value)) return { session: null, proof: value };
  const match = wrapped.exec(value);
  return match && match[0] === value && validSession(match[1]) ? { session: match[1], proof: match[2] } : null;
}

export class SignInRequired extends Error {}
export function studentApi(base: string) {
  const origin = new URL(base);
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '10.0.2.2', '[::1]'].includes(origin.hostname))) {
    throw new Error('Configure an HTTPS API or a local emulator address.');
  }
  const root = base.replace(/\/+$/, '');
  async function request(path: string, access?: string, body?: object) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(root + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(access ? { Authorization: 'Bearer ' + access } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit', signal: controller.signal,
      });
      return { status: response.status, data: await response.json() };
    } catch {
      throw new Error('Could not reach the attendance service. Check your connection and try again.');
    } finally { clearTimeout(timer); }
  }
  async function signOut(auth: Auth) {
    if (auth.refresh) await request('/auth/logout', auth.access, { refresh_token: auth.refresh });
  }
  async function signIn(username: string, password: string): Promise<Auth> {
    const login = await request('/auth/login', undefined, { username, password });
    if (login.status === 401) throw new Error('Check your username and password.');
    if (login.status === 429) throw new Error('Too many sign-in attempts. Wait a minute and try again.');
    if (login.status !== 200) throw new Error('Sign-in is unavailable. Try again.');
    if (login.data.must_change_password) throw new Error('Complete your required password change before signing in here.');
    if (typeof login.data.access_token !== 'string') throw new Error('Sign-in could not be confirmed.');
    const auth = { username, access: login.data.access_token, refresh: login.data.refresh_token };
    const me = await request('/auth/me', auth.access);
    if (me.status !== 200 || !Array.isArray(me.data.roles) || !me.data.roles.includes('student')) {
      await signOut(auth).catch(() => {});
      throw new Error('A student account is required.');
    }
    return { ...auth, username: me.data.username };
  }
  async function checkIn(auth: Auth, session: string, proof: string): Promise<CheckIn> {
    if (!validSession(session)) throw new Error('Enter a valid session number.');
    const { status, data } = await request('/student/sessions/' + session + '/check-in', auth.access, { qr_payload: proof });
    if (status === 401) throw new SignInRequired('Your sign-in expired. Sign in again.');
    if (status === 422 && data.detail === 'Invalid or expired session QR; attempt pending review') return { kind: 'rescan' };
    if (status === 409) return { kind: 'unavailable', message: 'The session is closed. Contact your faculty member.' };
    if (status === 403 || status === 404) return { kind: 'unavailable', message: 'This session is unavailable for your account.' };
    if (status === 429) throw new Error('Too many scans. Wait a minute before trying again.');
    if (status === 200 && String(data.session_id) === session && data.status === 'PENDING_REVIEW' &&
        typeof data.qr_verified_at === 'string' && typeof data.attempted_at === 'string' &&
        Number.isFinite(Date.parse(data.attempted_at))) return { kind: 'pending', at: data.attempted_at };
    throw new Error('Check-in could not be confirmed. Scan the current classroom code to try again.');
  }
  async function attendanceReport(auth: Auth): Promise<SemesterReport[]> {
    const {status, data} = await request('/student/attendance-report', auth.access);
    if (status === 401) throw new SignInRequired('Your sign-in expired. Sign in again.');
    if (status !== 200) throw new Error('Could not load your attendance report.');
    return data;
  }
  return { signIn, signOut, checkIn, attendanceReport };
}
