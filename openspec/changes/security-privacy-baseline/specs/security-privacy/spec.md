## ADDED Requirements

### Requirement: Abuso não afeta vizinhos
O sistema MUST limitar por credencial.

#### Scenario: Um cliente excede
- **WHEN** uma chave ultrapassa o limite
- **THEN** ela recebe 429 e outra chave continua atendida

### Requirement: Encerramento não deixa cobrança ativa
O sistema MUST recusar o encerramento enquanto houver assinatura vigente.

#### Scenario: Assinatura ativa
- **WHEN** o cliente pede para encerrar com assinatura ativa
- **THEN** o pedido é recusado com a instrução de cancelar antes

### Requirement: Exportação isolada
O sistema MUST exportar apenas dados do solicitante.

#### Scenario: Dois tenants
- **WHEN** um tenant exporta seus dados
- **THEN** nenhum identificador do outro aparece
