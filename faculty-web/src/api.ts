import { waitForSignInService } from './signInReadiness';

export type Assignment = {
  id: number;
  code: string;
  subject: string;
  section: string;
  section_id: number;
  branch: string;
  semester: number;
  semester_id: number;
  academic_year: string;
};
export type Room = { id: number; name: string; building: string | null };
export type ClassSession = { id: number; topic: string; assignment_id: number; room_id: number };
export type Workspace = {
  assignments: Assignment[];
  rooms: Room[];
  sessions: ClassSession[];
  recent_closed: (ClassSession & { closed_at: string })[];
};
type Tokens = { access_token: string; refresh_token: string; must_change_password: boolean; admin_session_expires_in?: number };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
async function request<T>(path: string, token?: string, body?: object): Promise<T> {
  const response = await fetch('/api/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && !(body instanceof FormData) && { 'Content-Type': 'application/json' }),
    },
    body: body instanceof FormData ? body : body && JSON.stringify(body),
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(
      response.status,
      typeof data.detail === 'string' ? data.detail : 'The request could not be completed.',
    );
  }
  const media = response.headers.get('Content-Type')?.split(';')[0];
  if (media === 'text/csv' || media === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return response.blob() as Promise<T>;
  }
  return response.json();
}

async function openWorkspace<T>(username: string, password: string, path: string, onWaiting?: () => void) {
  await waitForSignInService('/api/v1/auth/ready', onWaiting);
  const sentAt = Date.now();
  let tokens = await request<Tokens>('auth/login', undefined, { username, password });
  const isAdminWorkspace = path === 'admin/sections';
  const initialAdminDeadline = tokens.admin_session_expires_in === undefined ? undefined :
    sentAt + tokens.admin_session_expires_in * 1000;
  const expiryListeners = new Set<() => void>();
  let discarded = false;
  function discard() {
    discarded = true;
    tokens = {access_token:'', refresh_token:'', must_change_password:false};
  }
  function expire() {
    discard();
    expiryListeners.forEach(listener => listener());
  }
  function onAdminExpiry(listener:() => void) {
    expiryListeners.add(listener);
    return () => {expiryListeners.delete(listener);};
  }
  if (tokens.must_change_password)
    throw new Error('Complete your required password change before opening the workspace.');
  let refreshing: Promise<void> | undefined;
  async function read<T>(path: string, body?: object): Promise<T> {
    if (discarded) throw new ApiError(401, 'Your session timed out. Sign in again.');
    const previous = tokens.access_token;
    try {
      return await request<T>(path, previous, body);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      if (previous === tokens.access_token) {
        refreshing ??= request<Tokens>('auth/refresh', undefined, {
          refresh_token: tokens.refresh_token,
        })
          .then((next) => {
            if (!discarded) tokens = next;
          })
          .catch(error => {
            if (isAdminWorkspace && error instanceof ApiError && error.status === 401) expire();
            throw error;
          })
          .finally(() => {
            refreshing = undefined;
          });
        await refreshing;
      }
      if (discarded) throw new ApiError(401, 'Your session timed out. Sign in again.');
      return request<T>(path, tokens.access_token, body).catch(error => {
        if (isAdminWorkspace && error instanceof ApiError && error.status === 401) expire();
        throw error;
      });
    }
  }
  async function signOut() {
    // Refresh first if necessary, then revoke the current refresh token.
    await read('auth/me');
    await request('auth/logout', tokens.access_token, { refresh_token: tokens.refresh_token });
  }
  try {
    const workspace = await read<T>(path);
    return { username, read, signOut, workspace, initialAdminDeadline, discard, onAdminExpiry };
  } catch (error) {
    await signOut().catch(() => {});
    throw error;
  }
}
export function signIn(username: string, password: string, onWaiting?: () => void) {
  return openWorkspace<Workspace>(username, password, 'faculty/workspace', onWaiting);
}
export type RosterSection = { id: number; name: string; branch: string; academic_year: string; semester: number; semester_id: number };
export function adminSignIn(username: string, password: string, onWaiting?: () => void) {
  return openWorkspace<RosterSection[]>(username, password, 'admin/sections', onWaiting);
}
export type AdminAccount = Awaited<ReturnType<typeof adminSignIn>>;
export type Account = Awaited<ReturnType<typeof signIn>>;

export function activateAccount(code: string, new_password: string) {
  return request<{message: string}>('auth/activate', undefined, {code, new_password});
}
