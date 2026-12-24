## ADDED Requirements

### Requirement: Lançamentos são únicos e imutáveis
O ledger MUST registrar cada movimento uma vez e MUST rejeitar alteração ou exclusão.

#### Scenario: Estornos fora de ordem
- **WHEN** o acumulado de 300 chega antes do acumulado de 100
- **THEN** o total estornado no ledger é 300

#### Scenario: Falha durante o processamento
- **WHEN** o handler falha depois de lançar
- **THEN** nenhum lançamento permanece e o evento pode ser repetido

### Requirement: Estado não regride
A projeção MUST ignorar eventos mais antigos e MUST sinalizar empates conflitantes para reconciliação.

#### Scenario: Cancelamento seguido de evento antigo
- **WHEN** um evento `active` anterior chega após `canceled`
- **THEN** a assinatura permanece `canceled`

### Requirement: Confirmação não é liquidação
O resumo MUST informar valores confirmados e liquidados separadamente, com cobertura.

#### Scenario: Pagamento sem liquidação
- **WHEN** há pagamento sem registro de liquidação
- **THEN** tarifa e líquido são `null` e a cobertura é `partial`
