// frontend/js/core/api.js
// The ONE place where pages talk to the server.
//   import { api } from '/js/core/api.js';
//   const data = await api.post('/api/auth/login', { identifier, password });
// It adds the CSRF token to every change, sends and reads JSON, and turns
// any problem into an ApiError with a friendly message.

let csrfToken = null;

/** An error from the server (or the network), safe to show to the user. */
export class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;     // 0 = no connection, 400 = invalid input, 401 = not signed in, ...
    this.details = details;   // per-field messages, e.g. { password: 'Password is required.' }
  }
}

/** Gets (once) the CSRF token that must accompany every change. */
async function getCsrfToken(forceNew = false) {
  if (!csrfToken || forceNew) {
    try {
      const res = await fetch('/api/auth/csrf', { credentials: 'same-origin' });
      const data = await res.json();
      csrfToken = data.csrfToken;
    } catch {
      throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
    }
  }
  return csrfToken;
}

const AGREEMENTS_PAGE = '/pages/auth/agreements.html';

async function request(method, path, body, isRetry = false, extraHeaders = {}) {
  const headers = { Accept: 'application/json', ...extraHeaders };
  const options = { method, headers, credentials: 'same-origin' };

  if (body instanceof FormData) {
    options.body = body; // file uploads: the browser sets the content type itself
  } else if (body instanceof Blob) {
    options.body = body; // a single file sent as-is (see api.upload)
    headers['Content-Type'] = body.type || 'application/octet-stream';
  } else if (body !== undefined) {    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  if (method !== 'GET') {
    headers['X-CSRF-Token'] = await getCsrfToken();
  }

  let res;
  try {
    res = await fetch(path, options);
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }

  const data = await res.json().catch(() => ({}));

  // After signing in the server issues a new token; remember it.
  if (data.csrfToken) csrfToken = data.csrfToken;

  // A stale token (e.g. the session expired while the page was open):
  // fetch a fresh token and try once more before giving up.
  if (res.status === 403 && method !== 'GET' && !isRetry && /session has expired/i.test(data.error?.message || '')) {
    await getCsrfToken(true);
    return request(method, path, body, true, extraHeaders);
  }
    // Signed in, but the current Privacy Notice / User Agreement is not
  // accepted yet: every page goes to the Agreements page first.
  if (res.status === 403 && data.error?.details?.agreementsRequired
      && window.location.pathname !== AGREEMENTS_PAGE) {
    window.location.replace(AGREEMENTS_PAGE);
    return new Promise(() => {}); // wait here while the browser leaves
  }
  
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data.error?.message || 'Something went wrong. Please try again.',
      data.error?.details
    );
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}) => request('POST', path, body),
  put: (path, body = {}) => request('PUT', path, body),
  patch: (path, body = {}) => request('PATCH', path, body),
    delete: (path) => request('DELETE', path),
  /** Sends one File as the request body, with its name in X-File-Name. */
  upload: (path, file) => request('POST', path, file, false, { 'X-File-Name': encodeURIComponent(file.name) }),
};