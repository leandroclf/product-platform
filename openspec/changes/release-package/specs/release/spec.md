## ADDED Requirements

### Requirement: Adoção preserva dados do produto
O sistema MUST aplicar as migrations sem tocar em tabelas alheias.

#### Scenario: Banco existente
- **WHEN** as migrations são aplicadas em um banco com tabelas do produto
- **THEN** os dados do produto não mudam

### Requirement: Artefato verificável
O sistema MUST acompanhar o artefato de checksum e inventário.

#### Scenario: Instalação
- **WHEN** o tarball é instalado em um projeto vazio
- **THEN** as APIs documentadas importam e compilam com tipos
