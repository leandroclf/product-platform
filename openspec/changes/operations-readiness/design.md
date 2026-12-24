# Design

A reconciliação busca o estado no provedor fora da transação e aplica com `reconcilePaymentState`. `next_check_at` na linha de estado
evita repetir o mesmo recurso travado e dispensa cursor em memória.

A retenção usa o papel `app_maintenance`, com DELETE apenas em inbox e outbox. O papel da API e do worker continua sem DELETE.
As tabelas de replay referenciam as mensagens; a retenção exclui da seleção tudo que tem replay.
Apagar um evento processado retira a proteção contra duplicata dele. O provedor repete entregas por até três dias, então o mínimo
aceito é 30 dias.

O backup usa `pg_dump` da imagem do banco. O arquivo contém dados de clientes: fica em `.local/backups`, modo 0600, sem criptografia
própria, o que o runbook declara. Os totais de origem saem do mesmo snapshot da cópia. Restaurar desfaz revogações e encerramentos feitos
depois da cópia: o runbook manda revogar e encerrar de novo a partir da auditoria do banco substituído, antes de reabrir o acesso.
