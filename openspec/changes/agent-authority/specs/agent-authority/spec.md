## ADDED Requirements

### Requirement: Autoridade é verificada fora do prompt
Uma ação com efeito externo MUST ser negada sem mandato vigente que cubra agente, entidade, ação e valor.

#### Scenario: Valor acima do teto
- **WHEN** o ato excede o teto do mandato
- **THEN** a ação não é executada e o motivo fica registrado

#### Scenario: Pausa geral
- **WHEN** a pausa geral está ativa
- **THEN** nenhuma nova ação externa começa
