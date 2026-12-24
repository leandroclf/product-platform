## ADDED Requirements

### Requirement: Um corpus único decide a conformidade
Kit e harness MUST validar `payment-event/v1` contra o mesmo corpus versionado no kit.

#### Scenario: Campo desconhecido
- **WHEN** um evento contém campo fora do contrato
- **THEN** kit e harness o rejeitam

#### Scenario: Valor monetário fracionário
- **WHEN** `amount_minor` não é inteiro não negativo
- **THEN** kit e harness o rejeitam
