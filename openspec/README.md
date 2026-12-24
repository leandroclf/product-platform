# OpenSpec da plataforma

Mudanças que cruzam pacotes ou evoluem o runtime compartilhado. O ciclo é o mesmo de
`packages/engineering-team/openspec/README.md`: proposta, design, tarefas e delta de spec antes do código.

- Diretórios `changes/ai-team-*` são registros gerados pelo host do `ai-team` e verificados por hash. Não editar.
- As demais mudanças usam kebab-case orientado a resultado.
- Estados: PLANNED, IN_PROGRESS, BLOCKED, VALIDATED, DONE.
  - VALIDATED: implementado e verificado localmente, com evidência registrada em `tasks.md`.
  - DONE: integrado na `main` com os gates aplicáveis. Um commit local nunca é DONE.
  - BLOCKED: exige acesso, decisão ou ambiente ausente; a tarefa cita a evidência e o próximo passo.

Ordem, dependências e estado atual: [roadmap.md](roadmap.md) (runtime) e
[roadmap-comercial.md](roadmap-comercial.md) (etapas até a venda).
