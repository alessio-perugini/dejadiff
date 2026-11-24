// api calls the dejadiff server, which answers JSON under /api. A failed
// call throws an ApiError with the server's message and status.

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(message: string, status: number, data: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function api<T = any>(path: string, { method = 'GET', body, signal }: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const init: RequestInit = { method, headers: {}, signal };
  if (method !== 'GET') (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch('/api' + path, init);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError((data as { error?: string })?.error || `${res.status} ${res.statusText}`, res.status, data);
  return data as T;
}

export const prPath = (pr: { owner: string; repo: string; number: number }) => `/prs/${pr.owner}/${pr.repo}/${pr.number}`;
