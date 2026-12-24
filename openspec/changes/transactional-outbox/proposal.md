# Outbox transacional

## Por quê

A inbox proíbe efeitos externos no handler e remete a uma outbox que não existe. `CompositeProductEventSink` descarta
falhas: um sink indisponível perde o evento.

## O que muda

- Gravação da mensagem na mesma transação do efeito de domínio.
- Entrega fora da transação, com lease, tentativas limitadas, dead-letter e replay auditado.
- Atalho que valida `ProductEvent` antes de gravar.

## Fora do escopo

Broker, adapter de CRM, ordenação global e exactly-once externo.

## Aceite

- Rollback do domínio elimina a mensagem.
- Queda do worker após a reserva leva a nova entrega quando o lease expira.
- Worker com lease vencido não confirma a entrega de outro.
