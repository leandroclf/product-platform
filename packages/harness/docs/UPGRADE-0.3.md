# Atualizar da 0.2.1 para a 0.3.0

## Só usa eventos ou o pacote Python

Nada muda além do número da versão.

## Usa o adapter Stripe

A normalização mudou. Confira a tabela em [DURABLE-RUNTIME.md](DURABLE-RUNTIME.md#mudanças-para-quem-usa-o-adapter-stripe) antes de atualizar: estornos e contestações passam a usar o id do pagamento, e `charge.refunded` traz o valor estornado.

## Vai adotar as capacidades com banco

A `0.2.1` não tinha schema, então não há dado do harness para migrar. As tabelas começam com `product_` e nenhuma migration toca em outras tabelas.

1. Faça backup.
2. Aplique `001` a `013` **antes** de o produto usar as tabelas. Com elas vazias, os índices são imediatos; em tabelas grandes, `010` e `012` bloqueariam leituras enquanto rodam.
3. Se você já testou uma candidata com inbox, esvazie-a antes. Este resultado precisa ser zero:

```sql
SELECT count(*) FROM product_payment_inbox_v1 WHERE state = 'pending';
```

## Voltar atrás

Volte o código e deixe o schema. Se o produto já revogou chaves, garanta que a versão antiga não as aceite: o exemplo inutiliza também o hash legado.
