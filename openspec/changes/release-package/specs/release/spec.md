## ADDED Requirements

### Requirement: Atualização preserva dados
O sistema MUST atualizar a partir da versão publicada sem perder eventos.

#### Scenario: Eventos pendentes
- **WHEN** as migrations novas são aplicadas sobre a `0.2.1` com eventos pendentes
- **THEN** os eventos continuam processáveis

### Requirement: Artefato verificável
O sistema MUST acompanhar o artefato de checksum e inventário.

#### Scenario: Instalação
- **WHEN** o tarball é instalado em um projeto vazio
- **THEN** as APIs documentadas importam e compilam com tipos
