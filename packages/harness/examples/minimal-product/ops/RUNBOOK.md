# Runbook

Cada alerta de `alerts.yaml` tem uma seção com o mesmo nome. Comandos a partir de `examples/minimal-product`.

## ProductWorkerStopped

O worker parou. Pagamentos continuam sendo aceitos, mas nada é processado. Veja `docker compose logs worker`; se o último deploy causou, `npm run rollback`. Nada se perde: as filas ficam no banco.

## ProductPaymentQueueStuck

Pagamentos parados na fila, com o worker vivo. Procure `worker_error` nos logs: o campo `code` é o erro do PostgreSQL. Clientes podem ter pago sem acesso; não conceda acesso manualmente, resolva a fila.

## ProductDeadLetter

Uma mensagem falhou em todas as tentativas. Corrija a causa e reprocesse com `replay` da inbox ou da outbox, informando quem e por quê. O replay fica registrado.

## ProductDeliveryQueueStuck

O destino dos eventos está recusando ou fora do ar. O produto segue funcionando. As entregas voltam sozinhas; depois de esgotar tentativas viram dead letter.

## ProductCheckoutOverdue

Uma compra passou do prazo e o provedor não informou o desfecho. Procure `checkout_verification_failed` nos logs e confira a sessão no painel do provedor. Não crie outra compra para o cliente antes disso: ele pode ter pago.

## ProductReconciliationPending

O estado local diverge do provedor. Assinaturas se resolvem na consulta seguinte. Um pagamento só sai daqui quando o valor estornado no provedor é igual ao do ledger: compare os dois e registre a diferença.

## ProductWebhookRejected

O label `state` diz o motivo. `signature`: segredo trocado ou tentativa de forjar. Confira o segredo no provedor. `unmatched`: cliente ou pagamento desconhecido, comum quando um estorno chega antes do pagamento; o provedor repete por até três dias.

## Backup e restauração

1. `npm run backup` grava cópia, checksum e totais em `.local/backups`. Ela contém dados de clientes: guarde cifrada e fora da máquina.
2. `npm run restore-drill` faz uma cópia nova, restaura em um banco descartável e compara os totais. Rode após mudar o schema.
3. Em uma restauração real, pare `api` e `worker` e preserve o banco danificado. Restaurar **desfaz** chaves revogadas e contas encerradas depois da cópia: releia a auditoria do banco antigo e repita essas ações **antes** de reabrir.
4. Eventos posteriores à cópia precisam ser reenviados pelo provedor. A consulta periódica recupera compras em aberto, não o histórico.

## Retenção

`npm run maintenance` apaga mensagens concluídas há mais de `RETENTION_DAYS` (padrão 90, mínimo 30) e janelas de limite vencidas. O ledger, a auditoria e mensagens reprocessadas nunca são apagados.

## Cliente sem chave

Confirme a identidade por outro meio e emita uma chave de dono em `POST /admin/keys`. A emissão aparece na atividade da conta.
