export class ApiError extends Error {
  public status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let cachedAuthGetter: (() => Promise<string | null>) | null = null;

export function registerAuthTokenGetter(getter: () => Promise<string | null>) {
  cachedAuthGetter = getter;
}

async function resolveBearerToken(): Promise<string | null> {
  if (cachedAuthGetter) {
    try {
      const fbToken = await cachedAuthGetter();
      if (fbToken) return fbToken;
    } catch {
      // Fall through to Telegram token
    }
  }
  try {
    const tgToken = localStorage.getItem('nexus_tg_session_token');
    if (tgToken) return tgToken;
  } catch {
    // ignore storage errors
  }
  return null;
}

export async function apiFetch<T = any>(
  url: string,
  options: RequestInit = {},
  requireAuthToken: boolean = true
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };

  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  if (requireAuthToken) {
    const token = await resolveBearerToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  }

  const method = (options.method || 'GET').toUpperCase();
  let response = await fetch(url, {
    ...options,
    headers,
  });

  if (response.status === 429 && method === 'GET') {
    const rawRetry = Number(response.headers.get('retry-after'));
    const waitMs = Math.min(8000, Math.max(2500, (Number.isFinite(rawRetry) && rawRetry > 0 ? rawRetry : 2.5) * 1000));
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    response = await fetch(url, {
      ...options,
      headers,
    });
  }

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : await response.text();

  if (!response.ok) {
    const message =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as any).error)
        : `HTTP ${response.status}`;
    throw new ApiError(message, response.status);
  }

  return data as T;
}
