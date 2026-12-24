# Autoridade verificável de agentes

**Estado: BLOCKED.** Spec de planejamento das fases 1 e 2 de `docs/AUTONOMOUS-COMPANY-ROADMAP.md`; nenhuma implementação.

## Por quê

Delegar um ato empresarial a um agente exige verificar identidade, escopo, valor e vigência no ponto de execução, fora do
prompt. Nenhuma capacidade do registry cobre isso.

## O que mudaria

- **Mandato** versionado: agente, entidade, ação, ferramenta, teto por ato e por período, moeda, vigência e revogação.
- **Decisão** determinística: `allow`, `deny` ou `escalate`, com motivo e versão da política.
- **Orçamento** atômico, **pausa geral** e **trilha** encadeada por hash.

## Bloqueios

| Bloqueio | Evidência | Desbloqueio |
| --- | --- | --- |
| Dono canônico | O registry exige dono explícito para CREATE; `product-harness-ownership.yaml` não prevê autoridade de agentes | Proprietário decide entre módulo do harness e pacote próprio |
| Charter | A fase 0 exige charter aprovado e matriz de processos | Aprovação do proprietário |
| Atos externos | Fase 6 depende de parecer jurídico | Parecer nas jurisdições aplicáveis |

## Fora do escopo

Pagamentos, assinaturas, comunicação externa, credenciais e segundo orquestrador.
