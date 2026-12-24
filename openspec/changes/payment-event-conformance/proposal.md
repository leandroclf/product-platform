# Conformidade executável do payment-event/v1

## Por quê

O kit publica o schema `payment-event/v1`, mas não tem fixtures nem runner. O harness normaliza eventos em
camelCase e nada prova que a forma de transporte respeita o contrato. #102 exige fixtures canônicas.

## O que muda

- Corpus canônico de casos válidos e inválidos no kit e runner sem dependências externas.
- `toPaymentEventWire` e `validatePaymentEventWire` no harness, testados contra o mesmo corpus.

## Fora do escopo

Alterar o schema v1, acrescentar campos ou mudar o adapter Mercado Pago.

## Aceite

- Kit e harness dão o mesmo veredito para todos os casos.
- O runner falha se o schema usar uma palavra-chave que ele não interpreta.
