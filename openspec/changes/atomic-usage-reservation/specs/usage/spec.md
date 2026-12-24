## ADDED Requirements

### Requirement: O limite vale sob concorrência
A soma de uso confirmado e reservado MUST NOT exceder o limite do plano.

#### Scenario: Disputa pela última unidade
- **WHEN** várias sessões reservam simultaneamente além do limite
- **THEN** somente as que cabem no limite são aceitas

### Requirement: Reservas são idempotentes e expiram
Repetir uma reserva MUST devolver o resultado original, e reservas abandonadas MUST liberar capacidade após o prazo.

#### Scenario: Reserva abandonada
- **WHEN** o prazo vence sem confirmação
- **THEN** a próxima reserva pode usar aquela capacidade
