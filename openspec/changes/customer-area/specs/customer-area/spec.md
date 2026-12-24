## ADDED Requirements

### Requirement: Oferta vem do servidor
O sistema MUST mostrar somente planos do catálogo vigente.

#### Scenario: Plano removido
- **WHEN** um plano sai do catálogo
- **THEN** ele some da oferta, não pode ser comprado e continua valendo para quem já assina

### Requirement: Sessão segue a chave
O sistema MUST encerrar a sessão quando a chave que a abriu é revogada.

#### Scenario: Chave revogada
- **WHEN** a chave é revogada em outra sessão
- **THEN** a próxima requisição pede novo acesso

### Requirement: Origem conferida
O sistema MUST recusar mutação por cookie vinda de outra origem.

#### Scenario: Formulário externo
- **WHEN** outra origem envia um POST com o cookie
- **THEN** a requisição é recusada
