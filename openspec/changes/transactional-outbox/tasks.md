# Tarefas

- [ ] Migration `004_outbox.sql`.
- [ ] `PostgresOutbox`: `enqueue`, `enqueueProductEvent`, `deliverNext`, `replay`, `stats`.
- [ ] Testes: atomicidade, lease perdido, queda, dead-letter, replay, dois workers concorrentes.
