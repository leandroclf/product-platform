# Segurança e privacidade

## Por quê

Um comprador pergunta como o produto contém abuso, o que acontece com os dados e do que ele é feito.

## O que muda

- Limite de requisições por credencial e por origem.
- Exportação dos dados do tenant e encerramento com pseudonimização.
- Inventário de componentes (SBOM) por artefato.
- Modelo de ameaças e canal de relato de vulnerabilidade.

## Aceite

- O excesso recebe 429 com `Retry-After`; outro cliente não é afetado.
- A exportação contém só dados do próprio tenant e nenhum segredo.
- Encerrar a conta bloqueia o acesso, revoga chaves e retira o vínculo com o cliente; o ledger mantém valores.
- Encerramento com assinatura ativa é recusado, para não continuar cobrando.

## Limite

Isto apoia, mas não comprova, conformidade com a LGPD. Base legal, prazos e textos dependem do proprietário e de orientação jurídica.
