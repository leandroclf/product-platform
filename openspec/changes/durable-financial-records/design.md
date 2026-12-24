# Design

## Movimentos

`product_ledger_entry_v1` guarda valores com sinal: `payment`, `refund_reversal` e `dispute_reversal` positivos; `refund` e
`dispute` negativos. Um trigger rejeita UPDATE e DELETE. A chave é escopo + evento de origem + tipo; um índice parcial admite um
único `payment` por recurso.

A fonte monetária é definida pela ação do evento, não pelo status:

| Ação | Lançamento |
| --- | --- |
| `payment_intent.succeeded` | `payment` |
| `charge.refunded` | `refund` da diferença entre o acumulado do provedor e o já lançado |
| `refund.failed` | `refund_reversal`; o provedor devolve o valor ao saldo |
| `charge.dispute.funds_withdrawn` | `dispute` |
| `charge.dispute.funds_reinstated` | `dispute_reversal` |
| demais, inclusive `invoice.paid` | nenhum; a fatura gera um `payment_intent` e contaria em dobro |

O estorno usa o acumulado (`amount_refunded`) para que a ordem de chegada não importe.

## Estado

Pagamentos avançam por precedência (`pending < failed < authorized < canceled < paid < refunded`). Assinaturas oscilam
entre estados, então prevalece o evento mais recente; `canceled` é terminal. `event.created` tem resolução de um segundo:
empate com status diferente mantém o estado mais restritivo e marca `needs_reconciliation`. A exceção é `pending`, estado
inicial ao qual o provedor não retorna: ele sempre perde o empate, para não negar acesso a quem acabou de pagar.
O horário do snapshot é truncado para o segundo, e um evento divergente até 5 minutos anterior a um snapshot também é
sinalizado, porque o relógio local pode estar adiantado.
`status_since` só muda quando o status muda, para que atualizações repetidas não estendam o período de tolerância.

## Cobertura da liquidação

Um recurso só conta como liquidado quando entradas e saídas brutas das transações de saldo são iguais às confirmadas, cada
uma separadamente e na mesma moeda. Comparar o líquido esconderia movimentos opostos ainda não liquidados.
Se o provedor liquida em moeda diferente da cobrança, a cobertura permanece `partial`: não há conversão implícita.

## Concorrência

Todos os efeitos rodam na transação do handler da inbox, sob o lock consultivo do recurso. Estornos e contestações são
normalizados para o identificador do `payment_intent`, de modo que compartilham esse lock. A reconciliação usa a mesma chave.

## Alternativas rejeitadas

- Saldo mutável por recurso: perde histórico e dificulta auditoria.
- Lançar tarifa como zero até a liquidação: transforma dado ausente em resultado observado.

## Limites da migration 006

- Bloqueia ledger antes de estado, ordem inversa à do código anterior. Uma atualização com eventos em processamento pode sofrer
  deadlock; o PostgreSQL aborta um lado, sem perda, e a operação precisa ser repetida.
- Falha, sem alterar nada, se houver status não normalizado gravado por uma versão candidata anterior.
- Em rollback, o código anterior processa `refund.failed` sem lançar o valor devolvido. O roteiro local recusa voltar a uma versão
  sem a `006` depois de um smoke atual, porque o total estornado calculado por ela é outro.

## Limite do status de pagamento

Se a falha de um estorno chega depois de um evento ou snapshot mais novo, o ledger fica certo, mas o status permanece `refunded`.
Confirmar os valores retira o alerta sem corrigir o status. Para decisões financeiras, use o ledger.

## Rollback

Reverter o código e preservar as tabelas. As migrations são EXPAND.
