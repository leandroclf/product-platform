# Registros financeiros duráveis

## Por quê

A inbox garante aceitação e processamento únicos, mas o harness não tem ledger persistido, estado de pagamento
nem reconciliação (#102). A normalização atual também trata `charge.refunded` como pagamento do valor cheio, porque o
objeto `charge` continua com status `succeeded` após o estorno.

## O que muda

- Normalização Stripe de estornos, contestações e estados de assinatura hoje classificados como `unknown`.
- Ledger append-only por movimento, com moeda e unidades mínimas.
- Projeção de estado que não regride com eventos fora de ordem.
- Reconciliação com snapshot do provedor e registro separado de liquidação.

## Fora do escopo

Contabilidade oficial, documento fiscal, conversão de moeda, Mercado Pago durável e chamadas reais ao Stripe.

## Aceite

- Duplicatas, falhas e concorrência não duplicam lançamentos.
- Estorno parcial seguido de total soma exatamente o valor estornado, em qualquer ordem de chegada.
- Pagamento confirmado e saldo liquidado são informados separadamente; tarifa desconhecida é `null`, nunca zero.
