## ADDED Requirements

### Requirement: Acesso vem do estado confirmado
O acesso MUST ser derivado no servidor a partir do estado projetado de uma assinatura vinculada ao tenant.

#### Scenario: Compra iniciada sem confirmação
- **WHEN** a intenção existe e nenhum evento confirmou a assinatura
- **THEN** o acesso é negado

#### Scenario: Inadimplência dentro da tolerância
- **WHEN** a assinatura está `past_due` há menos tempo que a tolerância
- **THEN** o acesso é concedido com motivo `grace_period`

### Requirement: Intenção de compra é idempotente
Repetir uma intenção MUST devolver a original e MUST falhar se tenant ou plano divergirem.

#### Scenario: Mesma intenção com outro tenant
- **WHEN** um tenant reutiliza a intenção de outro
- **THEN** a operação falha sem alterar o registro
