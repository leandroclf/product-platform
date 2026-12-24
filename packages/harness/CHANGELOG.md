# Changelog

O formato segue Keep a Changelog, e as versões seguem SemVer. Antes da 1.0, uma versão menor pode quebrar compatibilidade.

## 0.3.0 — candidata, não publicada

### Adicionado

- Runtime durável: inbox e outbox em PostgreSQL, ledger append-only, liquidação, uso com reserva, métricas.
- Checkout hospedado, portal do cliente e venda avulsa (`beginCheckout`, `StripeCheckout`, contrato `checkout-event/v1`).
- Recuperação de compras e pagamentos cujo webhook nunca chegou (`verifyCheckout`, `runReconciliation`).
- Faturas consultáveis e emissão para empresas (`listInvoices`, `issueInvoice`).
- Chaves de API com papéis e rotação, trilha de auditoria e limite de requisições.
- Exportação dos dados de um tenant e conferência antes de encerrar a conta.
- Retenção de mensagens concluídas (`purgeFinished`).
- Papel `offers` no servidor: o cliente escolhe um plano, nunca um preço.

### Mudou

- Normalização de estornos, contestações e estados de assinatura do Stripe. Veja o [guia de atualização](docs/UPGRADE-0.3.md).
- `gatewayFetch` lança `GatewayError`, com o status HTTP. A mensagem é a mesma.

### Limites conhecidos

- As chamadas de checkout, portal e fatura foram escritas pela documentação do Stripe e testadas com respostas simuladas. Falta a prova em sandbox.
- Não há cálculo de tributos, cupom, período de teste nem troca de plano.
- Mercado Pago não é aceito pela inbox nem pelo checkout.
