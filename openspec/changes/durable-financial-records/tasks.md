# Tarefas

- [x] Corrigir a normalização Stripe. Falha observada antes: estorno parcial de 300 saía como pagamento de 1000 em `ch_1`.
- [x] Migration `002_financial_records.sql`.
- [x] `applyPaymentEvent`, `recordSettlement`, `ledgerSummary`, `reconcilePaymentState` e `StripeAdapter.retrieveState`.
- [x] Testes em PostgreSQL 16.16: 16 cenários, incluindo ordem invertida, rollback, concorrência entre sessões e append-only.
      Sem typecheck; caminho PGlite não executado neste host.
- [x] Cobertura compara o bruto liquidado com o confirmado por recurso, para não superestimar o líquido quando falta o estorno.
- [x] Achados da revisão independente em `3ccd699`: cancelamento no segundo do snapshot, empate com `pending`, estorno que
      falha (migration `006`), cobertura com movimentos opostos ou outra moeda, tenant misturado e status cru. Quinze testes
      falharam antes da correção; 64 passam depois.
- [x] Achados da segunda revisão, em `e874bc1`: falha tardia de estorno e status de objetos que não são pagamento.
- [ ] Limite conhecido: a migration `006` bloqueia ledger antes de estado, ordem inversa à do código anterior. Uma atualização
      com eventos em processamento pode sofrer deadlock; o PostgreSQL aborta um lado, sem perda, e a operação é repetida.
- [ ] BLOCKED: prova com sandbox Stripe (sem credencial de sandbox).
