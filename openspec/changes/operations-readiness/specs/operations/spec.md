## ADDED Requirements

### Requirement: Divergência é tratada sem intervenção
O sistema MUST consultar o provedor para recursos sinalizados.

#### Scenario: Provedor fora do ar
- **WHEN** a consulta falha
- **THEN** o recurso continua sinalizado, com nova tentativa adiada, e as filas seguem

### Requirement: Retenção preserva o que prova
O sistema MUST apagar somente mensagens concluídas além do prazo.

#### Scenario: Dead-letter antiga
- **WHEN** a retenção roda sobre uma dead-letter vencida
- **THEN** ela permanece

### Requirement: Backup só vale se restaura
O sistema MUST comprovar a restauração em banco separado.

#### Scenario: Ensaio
- **WHEN** o ensaio termina
- **THEN** os totais do ledger restaurado são iguais aos da origem no momento da cópia

### Requirement: Cancelamento perdido é percebido
O sistema MUST conferir assinaturas ativas sem notícia além do prazo.

#### Scenario: Webhook de cancelamento nunca entregue
- **WHEN** o prazo passa e o provedor informa cancelamento
- **THEN** o acesso é retirado
