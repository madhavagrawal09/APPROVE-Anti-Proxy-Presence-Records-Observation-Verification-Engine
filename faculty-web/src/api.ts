export type Assignment = {
  id: number;
  code: string;
  subject: string;
  section: string;
  semester: number;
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
type Tokens = { access_token: string; refresh_token: string; must_change_password: boolean };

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
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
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
  if (response.headers.get("Content-Type")?.startsWith("text/csv")) return response.blob() as Promise<T>;
  return response.json();
}

export async function signIn(username: string, password: string) {
  let tokens = await request<Tokens>('auth/login', undefined, { username, password });
  if (tokens.must_change_password)
    throw new Error('Complete your required password change before opening the faculty workspace.');
  let refreshing: Promise<void> | undefined;
  async function read<T>(path: string, body?: object): Promise<T> {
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
            tokens = next;
          })
          .finally(() => {
            refreshing = undefined;
          });
        await refreshing;
      }
      return request<T>(path, tokens.access_token, body);
    }
  }
  async function signOut() {
    // Refresh first if necessary, then revoke the current refresh token.
    await read('auth/me');
    await request('auth/logout', tokens.access_token, { refresh_token: tokens.refresh_token });
  }
  try {
    const workspace = await read<Workspace>('faculty/workspace');
    return { username, read, signOut, workspace };
  } catch (error) {
    await signOut().catch(() => {});
    throw error;
  }
}
export type Account = Awaited<ReturnType<typeof signIn>>;
