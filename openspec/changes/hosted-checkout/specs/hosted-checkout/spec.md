## ADDED Requirements

### Requirement: Sessão concluída não basta para conceder acesso
O sistema MUST exigir pagamento confirmado antes de conceder acesso.

#### Scenario: Pagamento assíncrono pendente
- **WHEN** a sessão termina com `payment_status` igual a `unpaid`
- **THEN** o acesso continua negado até `checkout.session.async_payment_succeeded`

### Requirement: Uma compra tem no máximo uma sessão ativa
O sistema MUST reutilizar a sessão aberta da intenção.

#### Scenario: Repetição após falha de rede
- **WHEN** a criação falha sem resposta e o cliente tenta de novo dentro da validade
- **THEN** a mesma chave de idempotência e os mesmos parâmetros são enviados

### Requirement: O vínculo respeita o dono da compra
O sistema MUST recusar um evento cujo cliente não seja o da intenção.

#### Scenario: Cliente divergente
- **WHEN** o evento cita a intenção de um tenant e o cliente de outro
- **THEN** nada é vinculado e o evento é rejeitado

### Requirement: Retorno restrito
O sistema MUST aceitar somente URLs de retorno em origens configuradas.

#### Scenario: Origem desconhecida
- **WHEN** a URL de retorno aponta para outra origem
- **THEN** a sessão não é criada
