# Tarefas

- [x] Migration `005_usage.sql`.
- [x] `reserveUsage`, `commitUsage`, `releaseUsage`, `readUsage`.
- [x] Testes em PostgreSQL 16.16: 25 sessões disputando limite 10 resultam em 10 aceitas; repetição, colisão, expiração,
      ilimitado e isolamento por tenant e período. Sem typecheck.
