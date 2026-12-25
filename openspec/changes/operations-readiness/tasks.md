# Tarefas

- [x] `retrieveState` do adapter com o valor estornado, para conferir pagamentos sinalizados.
- [x] Janelas de limite vencidas incluídas na retenção.
- [x] Migration `012_operations.sql`.
- [x] `runReconciliation`, `purgeFinished` e contagem por índice parcial.
- [x] `backup`, `restore-drill` e `load` no exemplo. Em `fa1a324`: totais idênticos após restaurar em 2,2 s, revogações
      posteriores à cópia repetidas; 20 clientes por 30 s com 3.780 respostas de sucesso, p95 de 14 ms, em uma só máquina.
- [x] Regras de alerta, runbook e teste que liga um ao outro.
- [ ] BLOCKED: entrega dos alertas a uma pessoa e cópia fora da máquina (dependem do ambiente, #58).
