# Checkout hospedado e portal

## Por quê

O cliente ainda não tem como pagar: o runtime só reage a assinaturas criadas fora dele. Completa a parte offline de #103.

## O que muda

- Contrato `checkout-event/v1` no kit, com corpus.
- Sessão criada a partir da intenção persistida, com preço resolvido no servidor; assinatura ou venda avulsa.
- `checkout.session.*` vincula a compra ao recurso do provedor e registra se o pagamento foi confirmado.
- Sessão do portal do provedor para o próprio cliente.

## Aceite

- Preço enviado pelo cliente é ignorado; URL de retorno fora da lista é recusada.
- Sessão concluída com pagamento pendente não concede acesso; a confirmação posterior concede.
- Falha na criação seguida de repetição não gera segunda sessão ativa.
- Venda avulsa paga concede acesso; estorno total o retira.
- Um tenant não vincula nem abre sessão de outro.

## Limite

Sem credencial, nada aqui prova o comportamento do provedor real. O estado máximo é OFFLINE.
