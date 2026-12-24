# Tarefas

- [x] Corrigir a normalização Stripe. Falha observada antes: estorno parcial de 300 saía como pagamento de 1000 em `ch_1`.
- [x] Migration `002_financial_records.sql`.
- [x] `applyPaymentEvent`, `recordSettlement`, `ledgerSummary`, `reconcilePaymentState` e `StripeAdapter.retrieveState`.
- [x] Testes em PostgreSQL 16.16: 16 cenários, incluindo ordem invertida, rollback, concorrência entre sessões e append-only.
      Sem typecheck; caminho PGlite não executado neste host.
- [x] Cobertura compara o bruto liquidado com o confirmado por recurso, para não superestimar o líquido quando falta o estorno.
- [ ] BLOCKED: prova com sandbox Stripe (sem credencial de sandbox).
