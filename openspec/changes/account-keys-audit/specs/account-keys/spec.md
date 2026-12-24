## ADDED Requirements

### Requirement: Troca sem interrupção
O sistema MUST permitir mais de uma chave ativa por conta.

#### Scenario: Rotação
- **WHEN** o cliente cria a chave nova e depois revoga a antiga
- **THEN** a nova funciona o tempo todo e a antiga para de funcionar

### Requirement: Conta não fica sem dono
O sistema MUST preservar ao menos uma chave `owner` ativa.

#### Scenario: Revogações simultâneas
- **WHEN** duas sessões revogam as duas últimas chaves `owner`
- **THEN** uma delas é recusada

### Requirement: Ação administrativa deixa rastro
O sistema MUST registrar a ação e o ator na mesma transação.

#### Scenario: Ação desfeita
- **WHEN** a transação da ação falha
- **THEN** não resta registro de auditoria dela

### Requirement: Revogação sobrevive ao rollback
O sistema MUST manter a chave revogada inválida em versões anteriores.

#### Scenario: Volta à versão sem gestão de chaves
- **WHEN** o cliente revoga a chave original e o operador faz rollback
- **THEN** a chave continua recusada
