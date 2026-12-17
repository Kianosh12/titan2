// api.js — the only place the UI talks to the backend.
// Every number rendered elsewhere comes out of a response this module returned.

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'NETWORK', detail = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

const REQUEST_TIMEOUT_MS = 8000;

/**
 * GET a JSON endpoint. Resolves with the parsed payload or rejects with ApiError.
 * No retries here: retry is an explicit user action rendered by the section states.
 */
export async function getJSON(path, { signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });

  let response;
  try {
    response = await fetch(path, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch (error) {
    clearTimeout(timer);
    if (error && error.name === 'AbortError') {
      throw new ApiError('پاسخی از سرور در زمان مجاز نرسید.', { code: 'TIMEOUT' });
    }
    throw new ApiError('ارتباط با سرور برقرار نشد.', { code: 'NETWORK', detail: String(error?.message ?? error) });
  }
  clearTimeout(timer);

  let payload = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ApiError('پاسخ سرور JSON معتبر نبود.', { status: response.status, code: 'BAD_PAYLOAD' });
    }
  }

  if (!response.ok) {
    const error = payload && payload.error ? payload.error : {};
    throw new ApiError(error.message ?? 'درخواست با خطا برگشت.', {
      status: response.status,
      code: error.code ?? 'HTTP_ERROR',
      detail: error.field ? `field: ${error.field}` : '',
    });
  }

  return payload;
}

export function withRange(path, range) {
  // The path may already carry its own query (e.g. /api/transactions?limit=8),
  // so merge instead of appending a second '?'.
  const [base, existing = ''] = String(path).split('?');
  const params = new URLSearchParams(existing);
  if (range && range.from) params.set('from', range.from);
  if (range && range.to) params.set('to', range.to);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export const endpoints = {
  health: () => getJSON('/api/health'),
  currency: () => getJSON('/api/currency'),
  overview: (range) => getJSON(withRange('/api/overview', range)),
  charts: (range) => getJSON(withRange('/api/charts', range)),
  transactions: (range, limit) =>
    getJSON(withRange(`/api/transactions?limit=${encodeURIComponent(String(limit))}`, range)),
  accounts: () => getJSON('/api/accounts'),
  accountActivity: (id) => getJSON(`/api/accounts/${encodeURIComponent(String(id))}/activity`),
  invoices: () => getJSON('/api/invoices'),
  profitAndLoss: (range) => getJSON(withRange('/api/reports/profit-and-loss', range)),
  cashFlow: (range) => getJSON(withRange('/api/reports/cash-flow', range)),
  breakdown: (range) => getJSON(withRange('/api/reports/breakdown', range)),
  outstanding: () => getJSON('/api/reports/outstanding'),
};
