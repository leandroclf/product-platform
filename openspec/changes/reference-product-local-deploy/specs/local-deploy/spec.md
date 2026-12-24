## ADDED Requirements

### Requirement: A versão em execução é comprovada
O deploy local MUST conferir que a API responde com o SHA e o checksum implantados.

#### Scenario: Container saudável com versão errada
- **WHEN** `/version` diverge do esperado
- **THEN** o deploy falha

### Requirement: Rollback preserva dados
O rollback MUST trocar somente o código e manter o banco.

#### Scenario: Retorno à versão anterior
- **WHEN** o operador executa o rollback
- **THEN** `/version` mostra o SHA anterior e os registros financeiros permanecem
