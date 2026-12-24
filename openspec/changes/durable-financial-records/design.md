# Design

## Movimentos

`product_ledger_entry_v1` guarda valores com sinal: `payment` e `dispute_reversal` positivos; `refund` e `dispute`
negativos. Um trigger rejeita UPDATE e DELETE. A chave é escopo + evento de origem + tipo; um índice parcial admite um
único `payment` por recurso.

A fonte monetária é definida pela ação do evento, não pelo status:

| Ação | Lançamento |
| --- | --- |
| `payment_intent.succeeded` | `payment` |
| `charge.refunded` | `refund` da diferença entre o acumulado do provedor e o já lançado |
| `charge.dispute.funds_withdrawn` | `dispute` |
| `charge.dispute.funds_reinstated` | `dispute_reversal` |
| demais, inclusive `invoice.paid` | nenhum; a fatura gera um `payment_intent` e contaria em dobro |

O estorno usa o acumulado (`amount_refunded`) para que a ordem de chegada não importe.

## Estado

Pagamentos avançam por precedência (`pending < failed < authorized < canceled < paid < refunded`). Assinaturas oscilam
entre estados, então prevalece o evento mais recente; `canceled` é terminal. `event.created` tem resolução de um segundo:
empate com status diferente mantém o estado mais restritivo e marca `needs_reconciliation`.
`status_since` só muda quando o status muda, para que atualizações repetidas não estendam o período de tolerância.

## Cobertura da liquidação

Um recurso só conta como liquidado quando a soma bruta das transações de saldo é igual ao confirmado, na mesma moeda.
Se o provedor liquida em moeda diferente da cobrança, a cobertura permanece `partial`: não há conversão implícita.

## Concorrência

Todos os efeitos rodam na transação do handler da inbox, sob o lock consultivo do recurso. Estornos e contestações são
normalizados para o identificador do `payment_intent`, de modo que compartilham esse lock. A reconciliação usa a mesma chave.

## Alternativas rejeitadas

- Saldo mutável por recurso: perde histórico e dificulta auditoria.
- Lançar tarifa como zero até a liquidação: transforma dado ausente em resultado observado.

## Rollback

Reverter o código e preservar as tabelas. As migrations são EXPAND.
