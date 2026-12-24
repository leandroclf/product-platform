# Roadmap: runtime durável e produto de referência

Base: `main` em `fb2d7e9db748d3fd42d78cfe82e6a8064225b267` (2026-12-24).
Pedido do proprietário: planejar em specs e implementar o máximo possível, até o deploy em Docker local.

## Critério de origem

Cada item estende uma capacidade `planned` do registry, uma issue aberta ou uma fase de roadmap existente.
A decisão é sempre EXTEND no dono canônico. Não há serviço obrigatório, banco central, gateway ou segundo
orquestrador (`product-harness-ownership.yaml`).

## Ondas

| # | Mudança | Origem | Risco | Depende de | Estado |
| --- | --- | --- | --- | --- | --- |
| S1 | [payment-event-conformance](changes/payment-event-conformance/proposal.md) | Esteira, backlog item 5; #102 | R1 | nenhum | VALIDATED (local) |
| S2 | [durable-financial-records](changes/durable-financial-records/proposal.md) | #102; `payment_ledger_persistence`, `durable_ledger` | R2 | S1 | VALIDATED (local) |
| S3 | [subscription-access](changes/subscription-access/proposal.md) | #103 (parte offline); `tenant_policy_resolution` | R2 | S2 | VALIDATED (local) |
| S4 | [transactional-outbox](changes/transactional-outbox/proposal.md) | `durable_outbox`, `retry_delivery` | R2 | nenhum | VALIDATED (local) |
| S5 | [atomic-usage-reservation](changes/atomic-usage-reservation/proposal.md) | `atomic_usage_reservation`, `durable_usage_metering` | R2 | nenhum | VALIDATED (local) |
| S6 | [operational-metrics](changes/operational-metrics/proposal.md) | `metrics_export`; #102 (métricas seguras) | R1 | S2, S4 | VALIDATED (local) |
| S7 | [reference-product-local-deploy](changes/reference-product-local-deploy/proposal.md) | `REPOSITORY-SPEC.md`; #58 (parte local) | R2 | S1 a S6 | VALIDATED (local) |
| S8 | [hosted-checkout](changes/hosted-checkout/proposal.md) | #103, #104 | R2 | S3 | ver [roteiro comercial](roadmap-comercial.md) |
| S9 | [agent-authority](changes/agent-authority/proposal.md) | `AUTONOMOUS-COMPANY-ROADMAP.md`, fases 1 e 2 | R2 | S4 | BLOCKED |

VALIDATED (local) significa testes em PostgreSQL 16.16 e deploy em Docker neste host. Integração na `main`, aprovação
no GitHub e release são estados separados. Evidências nos `tasks.md` de cada mudança.

## Itens sem implementação nesta rodada

| Origem | Motivo | Próximo passo |
| --- | --- | --- |
| #105 release e adoção | Release exige gates, integração na `main` e sandbox Stripe | Publicar nova versão do harness após revisão R2 |
| #123 baseline real de KPIs | Exige produto e fontes operacionais escolhidos | Proprietário escolhe produto, ambiente e janela |
| #147 pin de actions | `.github/workflows/**` é caminho protegido, com rota de revisão própria | PR isolado pela rota de segurança |
| #34 e P0 do `ai-team` | Executor não instalado; o bootstrap exige Linux | Executar o piloto no host Linux |
| #58 staging real | Exige provedores e segredos segregados | Reusar o roteiro local da S7 por família de produto |

## Desvios registrados

- **Executor.** #102 e #103 pedem execução pelo `ai-team`. O binário não está instalado neste host e
  `install-local` responde "Linux is required". O executor efetivo é o Claude Code, nesta sessão. Os registros G1 a G4
  do `ai-team` **não** foram produzidos; a revisão por subagente não os substitui.
- **Dependências npm.** Na primeira rodada a rede negou o registry, e os deploys até `d326c47` foram construídos sem verificar
  tipos. Com o acesso liberado, `npm run validate` completo passou em `ff37d5b` sem mudança de código.
- **Baseline antes das mudanças (2026-12-24, macOS).** Passaram: fronteiras (11), arquitetura do kit, política G6 (7) e
  artefato G6 (10). Falhas de ambiente já existentes: handoff do kit com 1 falha e 17 erros (sem PyYAML);
  engineering-team com 3 falhas e 19 erros em 55 testes (sem PyYAML/jsonschema e fora do Linux).
- **Registry de capacidades.** Permanece inalterado: mudar o estado para `implemented` exige adoção e release.
