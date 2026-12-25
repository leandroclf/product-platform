# Checkout hospedado e portal

## Por quê

O cliente ainda não tem como pagar: o runtime só reage a assinaturas criadas fora dele. Completa a parte offline de #103.

## O que muda

- Contrato `checkout-event/v1` no kit, com corpus.
- Sessão criada a partir da intenção persistida, com preço resolvido no servidor; assinatura ou venda avulsa.
- `checkout.session.*` vincula a compra ao recurso do provedor e registra se o pagamento foi confirmado.
- Catálogo de ofertas no servidor: modo, preço do provedor, valor exibido e se está à venda.
- Consulta de sessões sem desfecho no provedor, para não depender só do webhook.
- Sessão do portal do provedor para o próprio cliente, recusada se a configuração permitir trocar de plano.

## Aceite

- Preço enviado pelo cliente é ignorado; URL de retorno fora da lista é recusada.
- Sessão concluída com pagamento pendente não concede acesso; a confirmação posterior concede.
- Falha na criação seguida de repetição não gera segunda sessão ativa.
- Nova tentativa só depois que o provedor confirma a expiração da anterior.
- Conta com assinatura vigente ou outra sessão de assinatura aberta não abre uma segunda, mesmo em requisições simultâneas.
- Compra paga cujo webhook nunca chegou é vinculada pela consulta periódica.
- Avulso: estorno ou contestação do valor todo retira o acesso; reversão ou estorno que falhou o devolve; valor parcial o mantém.
- Um tenant não vincula nem abre sessão de outro.

## Limite

Sem credencial, nada aqui prova o comportamento do provedor real. O estado máximo é OFFLINE.
