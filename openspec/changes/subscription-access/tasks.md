# Tarefas

- [x] Migration `003_purchase_intents.sql`.
- [x] `beginPurchase`, `bindPurchase` e `resolveAccess`.
- [x] Testes em PostgreSQL 16.16: repetição, colisão, isolamento entre tenants, tolerância, webhook antes do vínculo e
      assinatura nova com antiga cancelada. Sem typecheck.
- [x] A chave do provedor é um hash do escopo e da intenção. A derivação mudou antes da primeira release; depois de publicada,
      mudá-la pode duplicar assinaturas de intenções ainda sem vínculo.
