# Segurança e privacidade

## Por quê

Um comprador pergunta como o produto contém abuso, o que acontece com os dados e do que ele é feito.

## O que muda

- Limite de requisições por credencial e por origem.
- Exportação dos dados do tenant e encerramento da conta.
- Inventário de componentes (SBOM) gerado sob demanda a partir do lock.
- Modelo de ameaças e canal de relato de vulnerabilidade.

## Aceite

- O excesso recebe 429 com `Retry-After`; outro cliente não é afetado.
- A exportação contém só dados do próprio tenant e nenhum segredo.
- Encerrar a conta bloqueia o acesso, revoga chaves e apaga rótulos; o ledger mantém valores e um evento tardio ainda é registrado.
- Encerramento é recusado enquanto houver assinatura não cancelada, sessão aberta, pagamento pendente ou fatura não
  paga nem anulada.
- Webhook com assinatura válida nunca recebe 429.

## Limite

Isto apoia, mas não comprova, conformidade com a LGPD. Base legal, prazos e textos dependem do proprietário e de orientação jurídica.
