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

### Requirement: Nova tentativa exige expiração confirmada
O sistema MUST confirmar com o provedor que a sessão anterior expirou.

#### Scenario: Pagamento no fim do prazo com webhook atrasado
- **WHEN** o prazo local passou e não há evento de expiração
- **THEN** nenhuma sessão nova é criada

### Requirement: Uma assinatura vigente por conta
O sistema MUST recusar uma segunda assinatura.

#### Scenario: Duas abas
- **WHEN** duas compras de assinatura com intenções diferentes chegam ao mesmo tempo
- **THEN** só uma abre sessão

### Requirement: Compra paga não depende do webhook
O sistema MUST consultar o provedor para sessões sem desfecho.

#### Scenario: Webhook nunca entregue
- **WHEN** a sessão foi paga e nenhum evento chegou
- **THEN** a consulta periódica vincula a compra

### Requirement: Avulso segue o saldo
O sistema MUST decidir o acesso avulso pelo saldo do pagamento.

#### Scenario: Contestação e reversão
- **WHEN** o valor é retirado por contestação e depois devolvido
- **THEN** o acesso é retirado e depois concedido
