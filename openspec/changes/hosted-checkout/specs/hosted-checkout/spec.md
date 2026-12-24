## ADDED Requirements

### Requirement: Sessão concluída não basta para conceder acesso
O sistema MUST exigir pagamento confirmado antes de conceder acesso.

#### Scenario: Pagamento assíncrono pendente
- **WHEN** a sessão termina com pagamento pendente
- **THEN** o acesso continua negado até a confirmação
