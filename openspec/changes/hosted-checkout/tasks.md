# Tarefas

- [ ] Contrato `checkout-event/v1`, corpus e runner no kit.
- [ ] Migration `007_checkout.sql`.
- [ ] `beginCheckout`, `recordCheckout`, `applyCheckoutEvent` e acesso por venda avulsa.
- [ ] Adapter: `createCheckoutSession`, `createPortalSession`, `normalizeCheckout` e versão da API opcional.
- [ ] Catálogo de ofertas e plano retirado de venda sem afetar quem já paga.
- [ ] Criação do cliente no provedor, `claimCheckoutsToVerify`, consulta da sessão no adapter e métrica de sessão sem desfecho.
- [ ] Exemplo com simulador do provedor e smoke do fluxo.
- [ ] BLOCKED: prova em sandbox com receipts sanitizados.
