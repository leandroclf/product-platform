# Tarefas

- [x] Contrato `checkout-event/v1`, corpus de 14 casos e runner no kit.
- [x] Migrations `007_checkout.sql` e `010_checkout_recovery.sql`.
- [x] `beginCheckout`, `recordCheckout`, `applyCheckoutEvent` e acesso por venda avulsa.
- [x] Adapter `StripeCheckout`: `createSession`, `createPortalSession`, `normalize` e versão da API opcional.
- [x] Catálogo de ofertas e plano retirado de venda sem afetar quem já paga.
- [x] Criação do cliente no provedor, `claimCheckoutsToVerify`, consulta da sessão no adapter e métrica de sessão sem desfecho.
- [x] Recuperação sem webhook: `verifyCheckout` consulta a sessão e o recurso, aplica estado e ledger, e `resolved_at` encerra a conferência.
- [x] Primeiro pagamento que falha depois não libera acesso; só um retorno a `active` ou uma fatura paga posterior o libera.
- [x] Migration `014_recheck_unconfirmed_checkouts.sql`, com teste sobre linhas afetadas.
- [x] Exemplo com simulador do provedor e smoke do fluxo.
- [ ] BLOCKED: prova em sandbox com receipts sanitizados. O pagamento de assinatura cujo webhook se perdeu também depende dela
      para entrar no ledger sozinho; hoje o runbook manda reenviar o evento.
