# Design

`product_invoice_v1` guarda a última visão de cada fatura. O estado avança por precedência: `draft` → `open` → `uncollectible` → `paid` ou
`void`. Falha de pagamento não é estado: é a marca `payment_failed_at`, limpa pelo pagamento.

O vínculo com a assinatura usa `parent.subscription_details.subscription` (API a partir de 2025-03-31) e aceita o campo antigo
`subscription`.

A emissão faz três chamadas (fatura, item e finalização), cada uma com chave derivada do pedido. Uma queda no meio é retomada pela
repetição do pedido em até 24 horas; depois disso exige conferência no provedor.

`automatic_tax` nunca é enviado. A opção `tax` exige jurisdição e registro confirmados pelo produto e, sem eles, é recusada.
