## ADDED Requirements

### Requirement: Abuso não afeta vizinhos
O sistema MUST limitar por credencial.

#### Scenario: Um cliente excede
- **WHEN** uma chave ultrapassa o limite
- **THEN** ela recebe 429 e outra chave continua atendida

### Requirement: Encerramento não deixa cobrança ativa
O sistema MUST recusar o encerramento enquanto houver cobrança possível.

#### Scenario: Assinatura não cancelada ou sessão aberta
- **WHEN** o cliente pede para encerrar com assinatura em qualquer estado diferente de cancelada, ou com checkout aberto
- **THEN** o pedido é recusado com o motivo

#### Scenario: Estorno tardio
- **WHEN** um estorno chega depois do encerramento
- **THEN** ele é lançado no ledger

### Requirement: Exportação isolada
O sistema MUST exportar apenas dados do solicitante.

#### Scenario: Dois tenants
- **WHEN** um tenant exporta seus dados
- **THEN** nenhum identificador do outro aparece

### Requirement: Pagamento não é barrado pelo limite
O sistema MUST isentar webhooks com assinatura válida.

#### Scenario: Rajada do provedor
- **WHEN** muitos eventos válidos chegam da mesma origem
- **THEN** nenhum recebe 429
