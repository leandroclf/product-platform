# Vender com o harness

Como um produto usa as peças da 0.3.0 para vender. O exemplo completo está em `examples/minimal-product`.

## Antes de começar

1. Aplique as migrations `001` a `014`, em ordem, com a ferramenta do seu produto.
2. Conecte com um papel que não seja o dono das tabelas. Não conceda DELETE.
3. No Stripe, crie os preços e uma configuração do portal **sem** troca de plano.
4. Assine os eventos `checkout.session.*`, `customer.subscription.*`, `payment_intent.succeeded`, `charge.refunded`, `refund.failed`, `charge.dispute.*` e `invoice.*`.

## Compra

```ts
const decision = await withTransaction(pool, tx => beginCheckout(tx, scope, { intentId, tenantId, offer, successUrl, cancelUrl }));
if (decision.state === 'create') {
  const { state, attempt, ...request } = decision;
  const session = await checkout.createSession({ ...request, customerExternalId });
  await withTransaction(pool, tx => recordCheckout(tx, scope, { intentId, attempt, sessionId: session.id, url: session.url }));
  // Só agora a URL pode ir para o cliente.
}
```

| `state` | O que fazer |
| --- | --- |
| `create` | criar a sessão, gravar e redirecionar |
| `open` | redirecionar para a URL já existente |
| `verifying` | avisar que a compra anterior está em conferência; não criar outra |
| `completed` | já foi comprado |
| `failed` | pagamento recusado; uma nova compra usa outro `intentId` |
| `subscription_exists` | cancelar a assinatura atual antes |
| `checkout_in_progress` | retomar ou expirar a outra sessão |

Se o provedor recusar a criação de forma definitiva (`GatewayError.definitive`), chame `rejectCheckout`. Em qualquer outra falha, repita com os mesmos valores.

## Webhook

Confira a assinatura e identifique o tenant pelo seu mapeamento do cliente. Depois:

- `StripeCheckout.normalize` → `applyCheckoutEvent`, respondendo 200 só após o commit;
- `StripeInvoices.normalize` → `applyInvoiceEvent`, da mesma forma;
- os demais → `PostgresPaymentInbox.ingest`.

## Worker

Além da inbox e da outbox, chame periodicamente `claimCheckoutsToVerify` + `verifyCheckout`, `runReconciliation` e `reconcileInvoices`. Sem isso, um cliente cujo webhook se perdeu paga e fica sem acesso. O worker precisa alcançar a API do provedor.

O pagamento de uma **assinatura** cujo webhook se perdeu não é lançado no ledger automaticamente: o acesso fica certo, mas a receita aparece menor até o evento ser reenviado pelo painel do provedor.

## Acesso

`resolveAccess` responde a partir do estado confirmado. A assinatura tem precedência sobre o avulso; o avulso vale enquanto o saldo do pagamento for positivo.

O harness impede a segunda assinatura, mas não a segunda compra avulsa: comprar dois pacotes é legítimo. Quem repete o mesmo `intentId` nunca paga duas vezes. O exemplo guarda esse id por aba do navegador; com um pagamento avulso ainda pendente, outra aba consegue abrir uma nova compra.
