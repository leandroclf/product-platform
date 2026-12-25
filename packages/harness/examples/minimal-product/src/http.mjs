import { readFileSync } from 'node:fs';
import { requireIdentifier } from '@leandroclf/product-platform-harness';

export class HttpError extends Error { constructor(status, code, headers = {}) { super(code); this.status = status; this.code = code; this.headers = headers; } }
export const reject = (status, code, headers) => { throw new HttpError(status, code, headers); };
export const identifier = (value, name) => { try { return requireIdentifier(value, name); } catch { return reject(400, 'invalid_' + name); } };

export async function readBody(request) {
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    if ((size += chunk.length) > 262_144) reject(413, 'body_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function readJson(request) {
  let value;
  try { value = JSON.parse(await readBody(request)); } catch (error) { if (error instanceof HttpError) throw error; }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : reject(400, 'invalid_json');
}
export const cookie = (request, name) => (request.headers.cookie ?? '').split(';').map(x => x.trim().split('=')).find(x => x[0] === name)?.[1] ?? '';

/** The address of the connection. A proxy header is read only when the deployment says that a proxy sets it. */
export const clientAddress = request => (process.env.TRUST_PROXY === 'on' && String(request.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim()) || request.socket.remoteAddress || 'unknown';

const asset = (name, type) => ({ type, body: readFileSync(new URL('../public/' + name, import.meta.url)) });
const html = name => asset(name, 'text/html; charset=utf-8');
export const pages = {
  '/': html('index.html'), '/simulator/checkout': html('simulator.html'), '/simulator/portal': html('simulator.html'), '/simulator/invoice': html('simulator.html'),
  '/app.js': asset('app.js', 'text/javascript; charset=utf-8'), '/ui.js': asset('ui.js', 'text/javascript; charset=utf-8'), '/simulator.js': asset('simulator.js', 'text/javascript; charset=utf-8'), '/style.css': asset('style.css', 'text/css; charset=utf-8'),
};
export const securityHeaders = {
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
