# Design

A reconciliação busca o estado no provedor fora da transação e aplica com `reconcilePaymentState`. `next_check_at` na linha de estado
evita repetir o mesmo recurso travado e dispensa cursor em memória.

A retenção usa o papel `app_maintenance`, com DELETE apenas em inbox e outbox. O papel da API e do worker continua sem DELETE.
Apagar um evento processado retira a proteção contra duplicata dele. O provedor repete entregas por até três dias, então o mínimo
aceito é 30 dias.

O backup usa `pg_dump` da imagem do banco. O arquivo contém dados de clientes: fica em `.local/backups`, modo 0600, sem criptografia
própria, o que o runbook declara.
