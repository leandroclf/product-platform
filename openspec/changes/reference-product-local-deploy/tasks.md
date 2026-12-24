# Tarefas

- [x] Cliente PostgreSQL, runner de migrations e build do artefato.
- [x] API e worker.
- [x] Dockerfile, Compose e roteiro `local-deploy.mjs`.
- [x] Suíte de integração do harness executada em PostgreSQL real: 66 testes em 16.16, nenhum pulado.
- [x] Deploy local com gate G6, 11 passos de smoke e dados preservados em `d326c47`.
- [x] Rollback e retorno: `3ccd699` ↔ `180719e` e `e874bc1` ↔ `3ccd699`, com migrations à frente da versão ativa.
- [x] Restauração automática: um commit de teste com o worker defeituoso falhou no health check e `e874bc1` voltou ao ar.
- [x] Queda: evento aceito com o worker morto foi lançado uma vez depois do reinício do PostgreSQL e do worker.
- [x] Revisão independente por subagentes somente leitura: código e banco favoráveis em `d326c47`, depois de três
      rodadas de correção. Dois achados LOW aceitos como limite no design do ledger. Não substitui a aprovação exigida no GitHub.
- [ ] BLOCKED: build com verificação de tipos (registry npm negado pela rede da sessão).
- [ ] BLOCKED: staging e produção (#58).
