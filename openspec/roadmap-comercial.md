# Roteiro comercial: do runtime ao produto que pode ser vendido

Continua [roadmap.md](roadmap.md). Pedido do proprietário em 2026-12-24: tornar o projeto mais profissional e vendável, com
etapas até a implementação completa.

## O que "vendável" significa aqui

A leitura adotada é a do épico #106: vendas próprias da LF Soluções, por produtos que consomem o harness. Um produto é vendável
quando um cliente consegue, sozinho, **conhecer o preço, comprar, usar, ver o que pagou e sair**, e quem opera consegue
**perceber falhas, recuperar dados e provar o que aconteceu**.

Vender a própria plataforma a terceiros é outra decisão. Exige licença, suporte e contrato, e está em "Decisões do proprietário".

## Estados

Usa a escada da issue #105, sem pular degraus: PLANNED → IMPLEMENTED → OFFLINE (testes e deploy local) → MERGED → SANDBOX (provedor
real em teste) → DISTRIBUTED (release) → PRODUCTION. BLOCKED cita evidência e quem desbloqueia.

## Etapas

| # | Etapa | O cliente ou operador passa a poder | Origem | Depende de | Estado |
| --- | --- | --- | --- | --- | --- |
| C0 | Integrar o runtime durável (PR #155) | base única na `main` | #102 | revisão no GitHub | OFFLINE |
| C1 | [Checkout hospedado e portal](changes/hosted-checkout/proposal.md) | comprar assinatura ou item avulso | #103 | C0 | OFFLINE |
| C2 | [Faturas](changes/invoicing/proposal.md) | consultar o que foi cobrado | #104 | C1 | OFFLINE |
| C3 | [Chaves e auditoria](changes/account-keys-audit/proposal.md) | trocar credencial sem parar o uso | módulo `core` | C0 | OFFLINE |
| C4 | [Área do cliente](changes/customer-area/proposal.md) | conhecer, comprar e administrar pela tela | #103 | C1, C2, C3, C6 | OFFLINE |
| C5 | [Operação](changes/operations-readiness/proposal.md) | reconciliar, restaurar backup, receber alerta | #58, limites de S2 | C1, C3, C6 | OFFLINE |
| C6 | [Segurança e privacidade](changes/security-privacy-baseline/proposal.md) | exportar os dados e encerrar a conta; conter abuso | #102, #103 | C1, C2, C3 | OFFLINE |
| C7 | [Pacote de release](changes/release-package/proposal.md) | adotar a versão com guia e prova de origem | #105 | C1 a C6 | OFFLINE |

Evidência de OFFLINE: 117 testes em PostgreSQL 16.16, 19 passos de smoke, percurso em Chrome, rollback e restauração ensaiados em
`fa1a324`, com parecer favorável de dois revisores independentes. C1 e C2 falam com um simulador; o provedor real não foi exercitado.

Ordem de execução: C1, C2, C3, C6, C5, C4, C7. A tela vem depois das regras que ela mostra.

## Como cada etapa é executada

1. Spec com cenários observáveis; teste que falha antes do código.
2. Implementação no dono canônico; o exemplo só compõe.
3. `npm run validate`, a mesma suíte em PostgreSQL 16.16 e deploy local com smoke e rollback.
4. Revisão independente em SHA fixo; achado corrigido volta ao passo 3.
5. PR; CI verde; aprovação da identidade revisora; merge; exclusão da branch mergeada.

As etapas ficam em branches empilhadas enquanto o PR anterior espera aprovação, porque um push a mais descartaria a aprovação dele.
Exceção registrada ao `AGENTS.md`: a base passa a `main` assim que o anterior é mergeado.

## O que impede o fim da linha

| Item | Evidência | Quem desbloqueia |
| --- | --- | --- |
| Merge dos PRs | O ruleset exige aprovação de identidade distinta e o check `independent-review-gate`; o App revisor roda no Linux do proprietário | Proprietário executa a revisão R2 |
| SANDBOX de C1 e C2 | Não há credencial de teste do Stripe | Proprietário fornece a conta sandbox por mecanismo de secrets |
| DISTRIBUTED | Release exige commit na `main`, SANDBOX de C1 e C2 e autorização própria | Proprietário |
| Tributos e nota fiscal | #104 proíbe presumir cobertura brasileira | Contador e consulta oficial |
| Staging e produção | Sem provedor, domínio e segredos segregados (#58) | Proprietário |

## Decisões do proprietário

- **Licença.** Só `packages/cli` declara uma (MIT). O repositório é público e os demais pacotes não têm licença, o que não autoriza
  terceiros a usá-los. Vender a plataforma exige escolher uma.
- **Oferta.** Planos, preços, moeda, política de reembolso, prazo de tolerância e termos. Os valores do exemplo são fictícios.
- **Retenção.** Prazos legais para registros financeiros e dados pessoais. O código recebe o prazo; não o define.
- **Primeiro produto.** Qual do portfólio adota a versão e com quais fontes para os KPIs (#123).

## Donos

As capacidades novas estendem módulos existentes do harness e ficam declaradas em `product-harness-ownership.yaml` antes do código:
checkout e faturas em `commerce`; chaves, auditoria, limite e exportação em `core`. O registry só muda na release.

## Regras comerciais assumidas

- **Mudança de plano** está fora: o portal precisa estar configurado sem ela. Trocar exige cancelar e comprar de novo.
- **Uma assinatura vigente por conta.** Uma segunda compra de assinatura é recusada antes de chegar ao provedor.
- **Período de teste** concede acesso como assinatura ativa, mas nenhuma oferta do exemplo o cria.
- **Estorno e contestação** de assinatura mudam o ledger, não o acesso; quem decide o acesso é o estado da assinatura.
- **Avulso** dá acesso enquanto o saldo do pagamento no ledger for positivo.

## Fora do escopo

Connect e repasse a terceiros (#106), serviço central de cobrança, segundo orquestrador, dependências novas, mudança de workflow
junto com código e operação autônoma da empresa (`agent-authority`, BLOCKED).
