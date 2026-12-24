# Produto de referência com deploy em Docker local

## Por quê

`REPOSITORY-SPEC.md` prevê `examples/minimal-product`, integração em PostgreSQL e E2E. Nada disso existe, e
`POSTGRES-PAYMENT-INBOX.md` lista como pendentes duas sessões concorrentes, contenção e perda de conexão.
#58 pede build por SHA, artefato imutável, health, smoke e rollback.

## O que muda

- Consumidor mínimo que instala o artefato do harness por checksum: API, worker e migrations explícitas.
- Compose com PostgreSQL, publicado somente em `127.0.0.1`.
- Roteiro de deploy local: gate G6 em `preview`, health, smoke pelo host, identidade da versão e rollback.

## Fora do escopo

Produção, staging, domínio de negócio, pagamento real e distribuição do exemplo como produto. O harness continua sem
serviço obrigatório.

## Aceite

- Um comando constrói e implanta a partir de árvore limpa; a imagem é identificada pelo SHA do commit.
- O smoke percorre compra, webhook assinado, ledger, acesso, limite de uso e entrega pela outbox.
- Dados sobrevivem à recriação dos containers.
- O rollback devolve a versão anterior e isso é comprovado por `/version`.
