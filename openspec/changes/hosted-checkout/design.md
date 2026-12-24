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
chave. O relógio local nunca encerra uma tentativa: a próxima só começa depois de `checkout.session.expired` ou de uma consulta que
devolva `expired`. Sem isso, um pagamento feito no fim do prazo seria cobrado duas vezes. Os parâmetros precisam ser idênticos na repetição, por
isso `expires_at` é persistido com a tentativa.

Uma tentativa que nunca recebeu o id da sessão é repetida com a mesma chave até o fim da validade. Depois dela, a sessão não pode mais
ser paga; a tentativa é encerrada como `abandoned` uma hora após o prazo, tempo para o webhook de um pagamento já feito.

## Uma assinatura por conta

`beginCheckout` trava o tenant e recusa assinatura nova se houver outra em `pending`, `active`, `past_due` ou `paused`, ou uma sessão de
assinatura aberta de outra intenção.

## Quando o webhook não chega

`listCheckoutsToVerify` devolve sessões sem desfecho; o worker consulta o provedor e aplica o resultado pelo mesmo caminho do evento.
Uma métrica conta as que passaram da validade sem desfecho. Isto entra nesta etapa, não em C5, porque sem ela um cliente poderia
pagar e ficar sem acesso.

## Ordem dos eventos

`payment_status` só avança: `unpaid` → `failed` → `paid`. Uma falha assíncrona encerra a compra; tentar de novo exige outra intenção.

## Portal

O adapter lê a configuração informada e recusa a sessão se `features.subscription_update.enabled` não for `false`.

## Acesso

| Situação | Acesso |
| --- | --- |
| Assinatura `active` com sessão `unpaid` | negado até `async_payment_succeeded` |
| Assinatura `active` sem sessão registrada | como hoje |
| Avulsa com saldo positivo no ledger | concedido |
| Avulsa com saldo zero (estorno total ou contestação) | retirado |

O avulso usa o ledger, não o status: o status não registra contestação e pode ficar `refunded` depois de um estorno que falhou.

A página de sucesso apenas consulta o acesso.

## Fontes

Documentação do Stripe consultada em 2026-12-24: criação e objeto da sessão, fulfillment, portal, idempotência e versionamento.
O fulfillment oficial considera pago tudo que não é `unpaid`. A versão corrente é `2026-12-16.endive`; o adapter aceita fixá-la.
