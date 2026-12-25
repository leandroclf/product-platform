# Segurança

## Relatar uma vulnerabilidade

Não abra issue pública. Use **Security → Report a vulnerability** no repositório. Informe versão, passos e impacto, sem dados reais de clientes. Prazo de resposta e canal alternativo ainda precisam ser definidos pelo proprietário antes da venda.

## Versões

Só a versão mais recente recebe correções.

## O que o harness protege

| Ameaça | Proteção | Prova |
| --- | --- | --- |
| Webhook forjado ou repetido | assinatura, tolerância de cinco minutos, identidade única do evento | testes da inbox e smoke |
| Acesso sem pagamento | acesso derivado do ledger e do estado confirmado, nunca da página de sucesso | `checkout.test.mjs` |
| Cobrança dupla | uma sessão por tentativa, uma assinatura por conta, chave de idempotência persistida | `checkout.test.mjs` |
| Um tenant ver ou pagar por outro | tenant vem do mapeamento local; toda consulta filtra por tenant | testes de cada módulo |
| Vazamento de chave no banco | só o hash é gravado; a chave aparece uma vez | `account.test.mjs` |
| Ledger alterado | trigger append-only e papel de runtime sem DELETE | testes e ensaio de restauração |
| Redirecionamento aberto | `assertReturnUrl` com origens configuradas | teste unitário |

## O que é do produto

- TLS, borda e proteção contra DDoS. O limite de requisições contém abuso simples, não um ataque distribuído.
- Papel de runtime diferente do dono das tabelas: o dono pode desativar o trigger.
- Cifra e guarda dos backups, que contêm dados de clientes.
- Sessão do exemplo: "Sair" apaga o cookie, mas uma cópia dele vale até oito horas. Revogar a chave encerra a sessão na hora.
- Autorização: o harness informa o papel da chave; o produto decide o que cada papel faz.
- Confirmar identidade antes de emitir chave de recuperação.
- Prazos de retenção e resposta a titulares de dados.

## Dependências

O pacote publicado não tem dependências de runtime. `npm run sbom` gera o inventário em CycloneDX.

## Não feito

Teste de intrusão, varredura de vulnerabilidades das imagens e revisão jurídica de privacidade.
