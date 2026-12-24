## ADDED Requirements

### Requirement: Métricas não carregam identidade
A exportação MUST aceitar somente rótulos da lista segura.

#### Scenario: Rótulo de tenant
- **WHEN** uma amostra traz `tenant_id`
- **THEN** a exportação falha

#### Scenario: Medida indisponível
- **WHEN** o valor é `null`
- **THEN** a amostra é omitida
