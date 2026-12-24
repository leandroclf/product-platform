# Tarefas

- [x] Migration `004_outbox.sql`.
- [x] `PostgresOutbox`: `enqueue`, `enqueueProductEvent`, `deliverNext`, `replay`, `stats`.
- [x] Testes em PostgreSQL 16.16: atomicidade, lease perdido, queda, dead-letter, replay e quatro workers concorrentes.
      Sem typecheck.
