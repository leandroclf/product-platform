import { $, api, busy, el, money, say } from '/ui.js';

const query = new URLSearchParams(location.search), kind = location.pathname.split('/').at(-1);
const names = { starter: 'Starter', pro: 'Pro', pack: 'Pacote avulso' };
const action = (text, work, className = '') => { const button = el('button', { textContent: text, className }); button.addEventListener('click', () => busy(button, work).catch(show)); return button; };
const link = (text, href) => el('a', { textContent: text, href, className: 'button quiet' });
const show = error => say(error.data?.reason ? 'O simulador recusou: ' + error.data.reason : 'Não foi possível concluir.', 'bad');

async function checkout() {
  const session = query.get('session'), info = await api('POST', '/simulator/checkout', { session }), send = async (outcome, extra = {}) => api('POST', '/simulator/checkout', { session, outcome, ...extra });
  $('title').textContent = names[info.planId] ?? info.planId; $('detail').textContent = money(info.amountMinor, info.currency) + (info.mode === 'subscription' ? ' por mês' : ', uma vez');
  if (info.status === 'open') $('actions').replaceChildren(
    action('Pagar agora', async () => { await send('paid'); location.assign(info.successUrl); }),
    action('Pagar com meio que demora', async () => { await send('pending'); await checkout(); }, 'quiet'),
    action('Pagar e perder os avisos', async () => { await send('paid', { deliver: false, deliverPayment: false }); location.assign(info.successUrl); }, 'quiet'),
    link('Desistir', info.cancelUrl));
  else if (info.status === 'complete' && info.paymentStatus === 'unpaid' && !info.failed) { say('Pagamento em processamento.'); $('actions').replaceChildren(action('Confirmar pagamento', async () => { await send('confirm'); location.assign(info.successUrl); }), action('Recusar pagamento', async () => { await send('fail'); await checkout(); }, 'quiet'), link('Voltar ao site', info.successUrl)); }
  else { say(info.failed ? 'Pagamento recusado.' : info.status === 'expired' ? 'Esta compra expirou.' : 'Esta compra já foi paga.'); $('actions').replaceChildren(link('Voltar ao site', info.cancelUrl)); }
}
async function portal() {
  const session = query.get('session'), info = await api('POST', '/simulator/portal', { session }), live = info.subscriptions.filter(x => x.status !== 'canceled');
  $('title').textContent = 'Gerenciar assinatura'; $('detail').textContent = live.length ? 'Você tem uma assinatura ativa.' : 'Nenhuma assinatura ativa.';
  $('actions').replaceChildren(...live.map(x => action('Cancelar assinatura', async () => { if (!confirm('Cancelar a assinatura agora?')) return; await api('POST', '/simulator/portal/cancel', { session, subscriptionId: x.id }); await portal(); say('Assinatura cancelada.', 'good'); }, 'danger')), link('Voltar ao site', info.returnUrl));
}
async function invoice() {
  const id = query.get('id'), info = await api('POST', '/simulator/invoice', { id });
  $('title').textContent = 'Fatura'; $('detail').textContent = info.description + ' — ' + money(info.amountMinor, info.currency); if (info.status === 'paid') say('Fatura paga.', 'good');
  $('actions').replaceChildren(...(info.status === 'open' ? [action('Pagar fatura', async () => { await api('POST', '/simulator/invoice', { id, pay: true }); await invoice(); })] : []), link('Voltar ao site', '/'));
}
({ checkout, portal, invoice })[kind]().catch(error => { $('title').textContent = 'Página indisponível'; show(error); $('actions').replaceChildren(link('Voltar ao site', '/')); });
