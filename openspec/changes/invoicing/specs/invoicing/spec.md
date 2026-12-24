## ADDED Requirements

### Requirement: Fatura não regride
O sistema MUST preservar estados finais.

#### Scenario: Evento antigo depois do pagamento
- **WHEN** `invoice.finalized` chega depois de `invoice.paid`
- **THEN** a fatura continua paga

### Requirement: Fatura não move dinheiro
O sistema MUST manter o ledger inalterado ao aplicar eventos de fatura.

#### Scenario: Fatura e pagamento da mesma cobrança
- **WHEN** `invoice.paid` e `payment_intent.succeeded` chegam
- **THEN** o ledger registra um único pagamento

### Requirement: Tributo exige confirmação
O sistema MUST recusar tributação automática sem pré-condições confirmadas.

#### Scenario: Registro ausente
- **WHEN** o produto pede tributação sem registro confirmado
- **THEN** a emissão é recusada antes de qualquer chamada
