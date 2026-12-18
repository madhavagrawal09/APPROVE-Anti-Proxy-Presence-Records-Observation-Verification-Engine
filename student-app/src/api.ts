import { waitForSignInService } from './signInReadiness.ts';
import type { AttendanceRange } from './attendanceRange';

export type AttendanceTotals = { present: number; absent: number; pending: number; percentage: number | null };
export type SemesterReport = AttendanceTotals & {
  semester_id: number; semester: number; academic_year: string;
  subjects: (AttendanceTotals & {subject_id: number; subject: string; code: string})[];
};
export type Scan = { session: string | null; proof: string };
export type Auth = { username: string; access: string; refresh?: string };
export type CheckIn =
  | { kind: 'present'; at: string }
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
export class ConnectionUnconfirmed extends Error {}
export type SavedCheckIn = {
  status: 'NO_ATTEMPT' | 'PENDING_REVIEW' | 'PRESENT' | 'ABSENT';
  closed: boolean; at: string | null; qrVerified: boolean;
};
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
      throw new ConnectionUnconfirmed('Could not reach the attendance service. Check your connection and try again.');
    } finally { clearTimeout(timer); }
  }
  async function signOut(auth: Auth) {
    if (auth.refresh) await request('/auth/logout', auth.access, { refresh_token: auth.refresh });
  }
  async function activate(code: string, password: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code) || code.length !== 43)
      throw new Error('Enter the activation code your administrator gave you.');
    if ([...password].length < 12 || [...password].length > 128)
      throw new Error('Choose a password with 12 to 128 characters.');
    const {status, data} = await request('/auth/activate', undefined, {code, new_password: password});
    if (status === 400) throw new Error('This code is invalid, expired, or already used. Ask your administrator for a new one.');
    if (status === 429) throw new Error('Too many activation attempts. Wait a minute before trying again.');
    if (status !== 200 || data?.message !== 'Account activated; sign in')
      throw new Error('Activation could not be confirmed. Try signing in with the password you chose before requesting another code.');
  }
  async function signIn(username: string, password: string, onWaiting?: () => void): Promise<Auth> {
    await waitForSignInService(root + '/auth/ready', onWaiting);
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
        Number.isFinite(Date.parse(data.attempted_at))) {
      if (data.attendance_status === 'PRESENT') return { kind: 'present', at: data.attempted_at };
      if (data.attendance_status === undefined) return { kind: 'pending', at: data.attempted_at };
    }
    throw new Error('Check-in could not be confirmed. Scan the current classroom code to try again.');
  }
  async function checkInStatus(auth: Auth, session: string): Promise<SavedCheckIn> {
    if (!validSession(session)) throw new Error('Invalid session.');
    const {status, data} = await request('/student/sessions/' + session + '/check-in-status', auth.access);
    if (status === 401) throw new SignInRequired('Your sign-in expired. Sign in again.');
    if (status !== 200 || String(data?.session_id) !== session || typeof data.closed !== 'boolean'
        || typeof data.qr_verified !== 'boolean'
        || !['NO_ATTEMPT', 'PENDING_REVIEW', 'PRESENT', 'ABSENT'].includes(data.status)
        || (data.attempted_at !== null && (typeof data.attempted_at !== 'string'
            || !Number.isFinite(Date.parse(data.attempted_at))))
        || (data.status === 'PENDING_REVIEW' && data.attempted_at === null)
        || (data.qr_verified && data.attempted_at === null)) {
      throw new Error('Saved status could not be confirmed.');
    }
    return {status: data.status, closed: data.closed, at: data.attempted_at, qrVerified: data.qr_verified};
  }
  function evidenceError(status: number) {
    if (status === 401) throw new SignInRequired('Your sign-in expired. Sign in again.');
    if (status === 429) throw new Error('Too many requests. Wait a minute and try again.');
    if ([403, 404, 409].includes(status)) throw new Error('Session or device registration unavailable. Contact your faculty member.');
    throw new Error('Evidence could not be confirmed. Your check-in remains recorded.');
  }

  async function requestDeviceEnrollment(auth: Auth, publicKey: string): Promise<{ status: 'PENDING' | 'BOUND'; fingerprint: string }> {
    if (!/^04[0-9a-f]{128}$/.test(publicKey) || publicKey.length !== 130) throw new Error('Device public key unavailable.');
    const {status, data} = await request('/student/device-enrollment', auth.access, {public_key_hex: publicKey});
    if (status === 401) throw new SignInRequired('Your sign-in expired. Sign in again.');
    if (status === 409) throw new Error(typeof data?.detail === 'string' ? data.detail : 'Ask your administrator to review your device.');
    if (status === 429) throw new Error('Wait a minute before checking device enrollment again.');
    if (status !== 200 || !['PENDING','BOUND'].includes(data?.status) || !/^[0-9a-f]{64}$/.test(data?.fingerprint))
      throw new Error('Device enrollment could not be confirmed. Try again or contact your administrator.');
    return {status: data.status, fingerprint: data.fingerprint};
  }

  async function confirmEvidence(auth: Auth, session: string, body: object, field: string) {
    const {status, data} = await request('/student/sessions/' + session + '/check-in', auth.access, body);
    if (status !== 200 || String(data.session_id) !== session || data.status !== 'PENDING_REVIEW' ||
        typeof data[field] !== 'string' || !Number.isFinite(Date.parse(data[field]))) evidenceError(status);
    if (data.attendance_status === 'PRESENT') return 'present' as const;
    if (data.attendance_status === undefined) return 'pending' as const;
    throw new Error('Unexpected attendance decision.');
  }

  async function addRoom(auth: Auth, session: string, payload: string) {
    if (!validSession(session) || !/^[0-9a-f]{32}$/.test(payload) || payload.length !== 32)
      throw new Error('Invalid room signal.');
    return confirmEvidence(auth, session, {ble_payload: payload}, 'ble_verified_at');
  }

  async function addDevice(auth: Auth, session: string, sign: (challenge: string) => Promise<string>) {
    if (!validSession(session)) throw new Error('Invalid session.');
    const {status, data} = await request('/student/sessions/' + session + '/device-challenge', auth.access, {});
    if (status !== 200) evidenceError(status);
    const challenge = data.challenge;
    const match = typeof challenge === 'string' && /^approve:check-in:v1:([1-9][0-9]*):[1-9][0-9]*:[0-9a-f]{64}$/.exec(challenge);
    if (!match || match[0] !== challenge || match[1] !== session) throw new Error('Unexpected device challenge.');
    const signature = await sign(challenge);
    return confirmEvidence(auth, session, {device_proof: {challenge, signature_hex: signature}}, 'device_verified_at');
  }

  async function attendanceReport(auth: Auth, range?: AttendanceRange): Promise<SemesterReport[]> {
    const path = '/student/attendance-report' + (range
      ? '?from_date=' + encodeURIComponent(range.from) + '&to_date=' + encodeURIComponent(range.to) : '');
    const {status, data} = await request(path, auth.access);
    if (status === 401) throw new SignInRequired('Your sign-in expired. Sign in again.');
    if (status !== 200) throw new Error('Could not load your attendance report.');
    return data;
  }
  return { activate, signIn, signOut, checkIn, checkInStatus, addRoom, addDevice, attendanceReport, requestDeviceEnrollment };
}
