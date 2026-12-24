# Design

## Contrato próprio

`payment-event/v1` tem `additionalProperties: false` e consumidores estritos. O vínculo entre sessão e assinatura não é movimento de
dinheiro, então recebe `checkout-event/v1`. O dinheiro continua vindo só de `payment_intent.*` e `charge.*`.

## Fluxo

1. `beginPurchase` persiste a intenção. `beginCheckout` devolve a sessão aberta, se houver, ou uma tentativa numerada com sua chave
   de idempotência.
2. O produto chama o provedor fora da transação e grava a sessão com `recordCheckout`.
3. `applyCheckoutEvent` confere intenção, cliente e modo, vincula o recurso e grava `payment_status`.

O evento de checkout é aplicado de forma síncrona e idempotente no webhook, sem passar pela inbox: ele só vincula, e a repetição do
provedor é a nova tentativa. Resposta 200 só depois do commit.

## Repetição

O provedor guarda a chave por pelo menos 24 horas, e a sessão vive no máximo 24. Dentro da validade, a mesma tentativa usa a mesma
chave. Uma nova tentativa só começa quando a anterior expirou sem vínculo. Os parâmetros precisam ser idênticos na repetição, por
isso `expires_at` é persistido com a tentativa.

## Acesso

| Situação | Acesso |
| --- | --- |
| Assinatura `active` com sessão `unpaid` | negado até `async_payment_succeeded` |
| Assinatura `active` sem sessão registrada | como hoje |
| Avulsa com pagamento `paid` | concedido |
| Avulsa com pagamento `refunded` | retirado |

A página de sucesso apenas consulta o acesso.

## Fontes

Documentação do Stripe consultada em 2026-12-24: criação e objeto da sessão, fulfillment, portal, idempotência e versionamento.
O fulfillment oficial considera pago tudo que não é `unpaid`. A versão corrente é `2026-12-16.endive`; o adapter aceita fixá-la.
