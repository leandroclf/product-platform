# Capacidades duráveis (candidatas)

O harness fornece SQL e funções; o produto fornece o pool, aplica as migrations e opera o worker. Nada roda em import, e não há
serviço ou banco central. Estas capacidades **não** estão em `harness-v0.2.1`: exigem revisão R2 e nova release imutável.

| Capacidade | Migration | API |
| --- | --- | --- |
| Inbox de pagamentos | `001` | `PostgresPaymentInbox` ([detalhes](POSTGRES-PAYMENT-INBOX.md)) |
| Ledger, estado e liquidação | `002` | `applyPaymentEvent`, `reconcilePaymentState`, `recordSettlement`, `ledgerSummary` |
| Compra e acesso | `003` (requer `002`) | `beginPurchase`, `bindPurchase`, `resolveAccess` |
| Outbox | `004` | `PostgresOutbox` |
| Estorno que falhou e estados normalizados | `006` (requer `002` e `004`) | usada por `applyPaymentEvent` |
| Uso | `005` | `reserveUsage`, `commitUsage`, `releaseUsage`, `readUsage` |
| Checkout | `007` e `010` (requerem `003`) | `beginCheckout`, `applyCheckoutEvent`, `verifyCheckout` ([guia](COMMERCE.md)) |
| Faturas | `008` e `013` | `applyInvoiceEvent`, `listInvoices`, `issueInvoice`, `reconcileInvoices` |
| Chaves e auditoria | `009` | `issueApiKey`, `authenticateApiKey`, `revokeApiKey`, `recordAudit` |
| Limite de requisições | `011` | `consumeRate` |
| Dados do tenant | `001` a `014` | `exportTenant`, `closureBlockers` |
| Reconciliação e retenção | `012` (requer `001`, `002`, `004` e `011`) | `runReconciliation`, `purgeFinished` |
| Métricas | nenhuma | `renderMetrics` |

## Composição

```ts
await inbox.processNext(scope, async (tx, event) => {
  const { statusChanged } = await applyPaymentEvent(tx, scope, event);
  if (statusChanged) await outbox.enqueueProductEvent(tx, outboxScope, 'payment:' + event.externalEventId, productEvent);
});
```

Estado, lançamento, mensagem e marca de processado são confirmados juntos. Exemplo completo: `examples/minimal-product`.

## O que o produto precisa saber

- **Tenant** vem de mapeamento local autenticado, nunca dos metadados do evento.
- **Entrega** é ao menos uma vez. O destinatário deduplica por `messageId`.
- **Commit com confirmação perdida** é ambíguo: releia o estado antes de repetir.
- **Tarifa e líquido** são `null` enquanto a liquidação não cobre todo o confirmado na mesma moeda.
- **`needs_reconciliation`** é resolvido por `runReconciliation`, que o worker precisa chamar. `resolveAccess` exige `008` e `010`.
- **Estorno que falha** (`refund.failed`) gera `refund_reversal` e devolve o status `paid`. A documentação do Stripe não diz se
  `amount_refunded` diminui depois disso; um estorno posterior no mesmo pagamento é sinalizado para reconciliação. A
  sinal só é retirado quando `reconcilePaymentState` recebe `refundedMinor`, conferido no provedor, igual ao do ledger. A
  reconciliação não corrige o ledger nem devolve um pagamento de `refunded` para `paid`: nesse caso confira status e valores
  no provedor.
- **Retenção** é decisão do produto: `purgeFinished` apaga mensagens concluídas, com um papel próprio e no mínimo 30 dias.
- **Limite `null`** é ilimitado. Trate plano desconhecido como erro.
- O papel de runtime não deve ser dono das tabelas: o dono pode desativar o trigger append-only.

## Mudanças para quem usa o adapter Stripe

| Evento | `harness-v0.2.1` | Próxima versão |
| --- | --- | --- |
| `charge.refunded` | recurso `ch_…`, `paid`, valor cheio | recurso `pi_…`, valor estornado acumulado; `refunded` só no estorno total |
| `refund.failed` | recurso `re_…`, `unknown` | recurso `pi_…`, `paid`, valor devolvido |
| `charge.dispute.*` | recurso `dp_…` | recurso `pi_…`, status `unknown` |
| outros objetos (`setup_intent.*`, `refund.*`, `subscription_schedule.*`) | status do objeto, como `paid` ou `active` | `unknown` |
| assinatura `trialing`, `incomplete`, `incomplete_expired`, `paused` | `unknown` | `active`, `pending`, `canceled`, `paused` |

Eventos desses tipos já aceitos pela inbox com a normalização antiga têm outro hash; esvazie a inbox antes de atualizar.

## Validação

`npm run validate` executa tudo em PGlite, que pula os testes de sessões concorrentes. Com `TEST_DATABASE_URL`, a mesma suíte
usa um servidor PostgreSQL real; o deploy do exemplo faz isso automaticamente.
