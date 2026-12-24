## ADDED Requirements

### Requirement: Mensagem e efeito são atômicos
A mensagem MUST existir se e somente se a transação de domínio foi confirmada.

#### Scenario: Domínio desfeito
- **WHEN** a transação que gravou a mensagem sofre rollback
- **THEN** nada é entregue

### Requirement: Entrega ao menos uma vez
Uma mensagem confirmada MUST ser entregue ou terminar em dead-letter após o limite de tentativas.

#### Scenario: Worker interrompido
- **WHEN** o worker cai entre a reserva e a confirmação
- **THEN** outro worker entrega a mesma `message_id` após o lease expirar

#### Scenario: Confirmação atrasada
- **WHEN** um worker tenta confirmar com lease já assumido por outro
- **THEN** a confirmação é recusada
