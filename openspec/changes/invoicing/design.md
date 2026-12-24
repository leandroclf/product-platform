# Design

`product_invoice_v1` guarda a última visão de cada fatura. O estado avança por precedência: `draft` → `open` → `uncollectible` → `paid` ou
`void`. Falha de pagamento não é estado: é a marca `payment_failed_at`, limpa pelo pagamento.

O vínculo com a assinatura usa `parent.subscription_details.subscription` (API a partir de 2025-03-31) e aceita o campo antigo
`subscription`.

Os eventos `invoice.*` seguem a rota do checkout: aplicados no webhook, com 200 só após o commit. A inbox não os transporta porque sua
lista de campos é fechada. `invoice.payment_failed` recebido depois de `paid` é ignorado.

A emissão faz três chamadas (fatura, item e finalização), cada uma com chave derivada do pedido. `product_invoice_request_v1` guarda o
pedido e o id da fatura antes da etapa seguinte. Repetir retoma do último passo gravado. Se qualquer passo ficou sem resultado gravado por
mais de 23 horas, a chave pode ter vencido: o resultado é ambíguo e a repetição é recusada até conferência no provedor.

`automatic_tax` nunca é enviado. A opção `tax` exige jurisdição e registro confirmados pelo produto e, sem eles, é recusada.
