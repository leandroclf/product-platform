export const $ = id => document.getElementById(id);
export const money = (minor, currency) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(minor / 100);
export const day = value => value ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short' }).format(new Date(value)) : '—';
export const moment = value => value ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : 'nunca';
/** Text only, so nothing from the server is ever read as markup. */
export function el(tag, properties = {}, ...children) { const node = Object.assign(document.createElement(tag), properties); node.append(...children.filter(x => x !== null && x !== undefined)); return node; }
export async function api(method, path, body) {
  let response;
  try { response = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) }); }
  catch { throw Object.assign(new Error('Sem conexão com o servidor. Tente de novo.'), { status: 0 }); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'erro'), { status: response.status, data });
  return data;
}
export function say(text, kind = '') { const box = $('notice'); box.textContent = text; box.className = text ? 'notice ' + kind : ''; }
/** Disables the button while working, so one click is one request. */
export async function busy(button, work) { button.disabled = true; button.setAttribute('aria-busy', 'true'); try { await work(); } finally { button.disabled = false; button.removeAttribute('aria-busy'); } }
