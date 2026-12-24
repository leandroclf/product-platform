# Checkout hospedado, portal e faturas

**Estado: BLOCKED.** Spec de planejamento; nenhuma implementação.

## Por quê

Completa #103 e #104 sobre a base de [subscription-access](../subscription-access/proposal.md).

## O que mudaria

- Sessão de checkout criada a partir da intenção persistida, com preço resolvido no servidor.
- Vínculo da assinatura por `checkout.session.completed`; acesso só com `payment_status` confirmado.
- Portal e faturas com isolamento por tenant; tributação desligada por padrão.

## Bloqueios

| Bloqueio | Evidência | Desbloqueio |
| --- | --- | --- |
| Contrato | `payment-event/v1` tem `additionalProperties: false` e não carrega o ID da assinatura criada pela sessão | Decidir no kit entre v1.1 e um evento próprio de checkout |
| Sandbox | Não há credencial Stripe de teste | Conta sandbox em mecanismo de secrets |
| Tributos | Cobertura para a entidade brasileira não confirmada (#104) | Consulta oficial e parecer |

## Aceite previsto

- Preço enviado pelo cliente é ignorado; URL de retorno fora da lista é recusada.
- Sessão concluída com pagamento pendente não concede acesso.
- Timeout na criação seguido de repetição não gera segunda sessão.
