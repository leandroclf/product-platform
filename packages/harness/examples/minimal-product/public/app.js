import { $, api, busy, day, el, moment, money, say } from '/ui.js';

const names = { starter: 'Starter', pro: 'Pro', pack: 'Pacote avulso' };
const invoiceStatus = { open: 'Em aberto', paid: 'Paga', uncollectible: 'Não recebida', void: 'Anulada' };
const actions = { 'account.created': 'Conta criada', 'api_key.issued': 'Chave criada', 'api_key.revoked': 'Chave revogada', 'checkout.started': 'Compra iniciada', 'portal.opened': 'Gerenciamento de assinatura aberto', 'account.exported': 'Dados baixados', 'account.closed': 'Conta encerrada' };
const messages = {
  unauthorized: 'Chave inválida ou revogada.', too_many_requests: 'Muitas tentativas. Aguarde um minuto.', owner_required: 'Só uma chave com papel de dono pode fazer isso.', offer_unavailable: 'Este plano não está à venda.',
  limit_reached: 'Você atingiu o limite de relatórios deste mês.', no_access: 'Escolha um plano para criar relatórios.', confirmation_required: 'O código digitado não confere.', too_many_keys: 'Limite de chaves ativas atingido. Revogue uma antes.',
  account_has_charges: 'Antes de encerrar, cancele a assinatura e resolva compras ou faturas em aberto.',
};
const explain = error => messages[error.data?.error] ?? (error.status ? 'Algo deu errado. Tente de novo em instantes.' : error.message);
const fail = error => say(explain(error), 'bad');
const on = (id, type, work) => $(id).addEventListener(type, event => { event.preventDefault(); const button = event.submitter ?? event.currentTarget; busy(button, () => work(event)).catch(fail); });
let me = null;

function table(headers, rows, empty) {
  if (!rows.length) return el('p', { textContent: empty });
  const head = el('tr', {}, ...headers.map(x => el('th', { scope: 'col', textContent: x })));
  // data-label repeats the header on narrow screens, where rows become blocks.
  const body = rows.map(cells => el('tr', {}, ...cells.map((cell, i) => { const td = el('td', {}, cell); td.dataset.label = headers[i]; return td; })));
  return el('table', {}, el('thead', {}, head), el('tbody', {}, ...body));
}
const perMonth = offer => offer.interval === 'month' ? ' por mês' : offer.interval === 'year' ? ' por ano' : ', uma vez';

async function drawOffers(subscribed) {
  const { offers } = await api('GET', '/offers');
  $('offer-list').replaceChildren(...offers.map(offer => {
    const blocked = subscribed, name = names[offer.planId] ?? offer.planId;
    const button = el('button', { textContent: blocked ? 'Você já tem assinatura' : me ? 'Comprar' : 'Criar conta e comprar', disabled: blocked });
    button.setAttribute('aria-label', button.textContent + ': ' + name);
    button.addEventListener('click', () => busy(button, () => buy(offer.planId)).catch(fail));
    return el('li', {}, el('h2', { textContent: name }), el('p', { className: 'price' }, money(offer.amountMinor, offer.currency), el('small', { textContent: perMonth(offer) })),
      el('p', { textContent: offer.reports === null ? 'Relatórios sem limite' : offer.reports + ' relatórios por mês' }), button);
  }));
}
async function buy(planId) {
  if (!me) { await signup(); if (!me) return; }
  // Kept until the purchase ends: a reload repeats the same purchase instead of starting another one.
  const slot = 'intent:' + me.tenantId + ':' + planId, intentId = sessionStorage.getItem(slot) ?? crypto.randomUUID();
  sessionStorage.setItem(slot, intentId);
  let result;
  try { result = await api('POST', '/checkout', { intentId, planId }); }
  catch (error) {
    const state = error.data?.state;
    if (state === 'checkout_in_progress') {
      if (!confirm('Você tem outra compra aberta. Quer descartá-la e continuar com esta?')) return;
      result = await api('POST', '/checkout', { intentId, planId, replace: true });
    } else if (state === 'subscription_exists') { say('Sua conta já tem uma assinatura. Cancele a atual para escolher outro plano.', 'bad'); return; }
    else if (state === 'failed') { sessionStorage.removeItem(slot); say('O pagamento anterior não foi aprovado. Tente comprar de novo.', 'bad'); return; }
    else throw error;
  }
  if (result.url) { location.assign(result.url); return; }
  // While a slow payment is pending the purchase is kept: a new one could charge the customer twice.
  if (result.state === 'completed' && result.paymentStatus !== 'unpaid') { sessionStorage.removeItem(slot); await buy(planId); return; }
  say('Estamos confirmando sua compra anterior com o provedor. Aguarde alguns minutos.');
}
async function signup() {
  const { apiKey } = await api('POST', '/accounts', {});
  $('secret-value').textContent = apiKey; $('secret').showModal();
  await new Promise(resolve => $('secret').addEventListener('close', resolve, { once: true }));
  $('secret-value').textContent = '';
  await api('POST', '/session', { key: apiKey }); await draw();
}
async function showKey(key) { $('secret-value').textContent = key; $('secret').showModal(); await new Promise(resolve => $('secret').addEventListener('close', resolve, { once: true })); $('secret-value').textContent = ''; }

async function drawAccess() {
  const access = await api('GET', '/access');
  $('plan').textContent = access.allowed ? 'Plano ' + (names[access.planId] ?? access.planId) : 'Sem plano ativo';
  $('usage').textContent = access.allowed ? (access.usage.limit === null ? access.usage.reports + (access.usage.reports === 1 ? ' relatório' : ' relatórios') : access.usage.reports + ' de ' + access.usage.limit + ' relatórios') + ' neste mês'
    : { not_confirmed: 'Pagamento ainda não confirmado.', inactive: 'Seu acesso foi encerrado.', grace_expired: 'O pagamento está pendente há mais tempo que o permitido.' }[access.reason] ?? 'Escolha um plano para começar.';
  if (access.reason === 'grace_period') say('Não conseguimos cobrar sua assinatura. Regularize até ' + day(access.graceEndsAt) + ' para não perder o acesso.', 'bad');
  return access;
}
async function drawKeys() {
  const { keys } = await api('GET', '/keys'), active = keys.filter(x => !x.revokedAt);
  $('key-list').replaceChildren(table(['Nome', 'Papel', 'Criada', 'Último uso', 'Ação'], active.map(key => {
    if (key.keyId === me.keyId) return [key.label ?? '—', key.role === 'owner' ? 'Dono' : 'Uso', day(key.createdAt), moment(key.lastUsedAt), 'Em uso nesta sessão'];
    const button = el('button', { className: 'quiet', textContent: 'Revogar' }); button.setAttribute('aria-label', 'Revogar a chave ' + (key.label ?? key.keyId));
    button.addEventListener('click', () => { if (!confirm('Revogar esta chave? Sistemas que a usam param de funcionar na hora.')) return; busy(button, async () => { await api('POST', '/keys/revoke', { keyId: key.keyId }); await drawOwner(); say('Chave revogada.', 'good'); }).catch(error => error.data?.result === 'last_owner' ? say('Esta é a última chave de dono. Crie outra antes.', 'bad') : fail(error)); });
    return [key.label ?? '—', key.role === 'owner' ? 'Dono' : 'Uso', day(key.createdAt), moment(key.lastUsedAt), button];
  }), 'Nenhuma chave.'));
}
async function drawOwner() {
  await drawKeys();
  const { entries } = await api('GET', '/audit');
  $('audit-list').replaceChildren(table(['Quando', 'O quê', 'Item'], entries.slice(0, 10).map(x => [moment(x.occurredAt), actions[x.action] ?? x.action, names[x.target] ?? x.target ?? '—']), 'Nenhuma atividade.'));
}
async function draw() {
  try { me = await api('GET', '/account'); } catch (error) { if (error.status !== 401) throw error; me = null; }
  const owner = me?.role === 'owner';
  $('who').textContent = me ? me.tenantId : ''; $('logout').hidden = !me; $('enter').hidden = Boolean(me);
  for (const id of ['account', 'invoices']) $(id).hidden = !me;
  for (const id of ['keys', 'history', 'data', 'portal']) $(id).hidden = !owner;
  if (!me) { await drawOffers(false); return null; }
  $('close-id').textContent = me.tenantId;
  const access = await drawAccess(), { invoices } = await api('GET', '/invoices');
  $('invoice-list').replaceChildren(table(['Data', 'Número', 'Valor', 'Situação', 'Documento'], invoices.map(x => {
    const link = x.hostedUrl ? el('a', { href: x.hostedUrl, rel: 'noreferrer', textContent: x.status === 'open' ? 'Pagar' : 'Ver' }) : '—';
    return [day(x.issuedAt), x.number ?? '—', money(x.amountDueMinor, x.currency), (invoiceStatus[x.status] ?? x.status) + (x.paymentFailedAt ? ' — cobrança recusada' : ''), link];
  }), 'Nenhuma fatura ainda.'));
  await drawOffers(access.allowed && access.planId !== 'pack');
  if (owner) await drawOwner();
  return access;
}

on('login', 'submit', async event => { await api('POST', '/session', { key: new FormData(event.target).get('key') }); event.target.reset(); say(''); await draw(); $('main').focus(); });
on('signup', 'click', signup);
on('logout', 'click', async () => { await api('POST', '/session/end', {}); say(''); await draw(); });
on('portal', 'click', async () => { location.assign((await api('POST', '/portal', {})).url); });
on('report-form', 'submit', async event => { const { created } = await api('POST', '/reports', { reportId: new FormData(event.target).get('reportId') }); event.target.reset(); await drawAccess(); say(created ? 'Relatório criado.' : 'Este relatório já existia.', 'good'); });
on('new-key', 'submit', async event => { const { key } = await api('POST', '/keys', Object.fromEntries(new FormData(event.target))); event.target.reset(); await showKey(key); await drawOwner(); });
on('close', 'submit', async event => { await api('POST', '/account/close', { confirm: new FormData(event.target).get('confirm') }); await draw(); say('Conta encerrada.', 'good'); });
$('copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('secret-value').textContent); $('copy').textContent = 'Copiada'; } catch { getSelection().selectAllChildren($('secret-value')); } });
$('secret-done').addEventListener('click', () => { $('copy').textContent = 'Copiar'; $('secret').close(); });

const outcome = new URLSearchParams(location.search).get('checkout');
if (outcome) history.replaceState(null, '', '/');
draw().then(async access => {
  if (outcome === 'canceled') say('Compra não concluída. Nada foi cobrado.');
  if (outcome !== 'success' || !me) return;
  // This page proves nothing: access is confirmed by the server, usually within seconds.
  for (let attempt = 0; attempt < 20 && !access?.allowed; attempt++) { say('Confirmando seu pagamento…'); await new Promise(resolve => setTimeout(resolve, 1500)); access = await drawAccess(); }
  if (access?.allowed) { await draw(); say('Pagamento confirmado. Bom trabalho!', 'good'); }
  else say('O pagamento ainda não foi confirmado. Alguns meios levam até dois dias úteis; o acesso é liberado sozinho.');
}).catch(fail);
