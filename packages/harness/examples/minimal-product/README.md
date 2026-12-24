# Produto de referência

Consumidor mínimo do harness, para provar as capacidades duráveis em PostgreSQL e Docker locais.
Não é um produto, não processa pagamento real e recusa qualquer ambiente diferente de `sandbox`.

## Pré-requisitos

Docker em execução, Node 22.13 ou superior no host, Git, Python 3 e as imagens `node:24.22.1-alpine` e `postgres:16.16-alpine` já baixadas.
O roteiro não baixa imagens nem dependências.

## Operação

```bash
cd packages/harness/examples/minimal-product
npm run deploy      # constrói e implanta o commit atual
npm run status
npm run rollback    # volta ao commit implantado antes; o banco é preservado
npm run down        # para os containers e mantém o volume
```

A API responde em `http://127.0.0.1:18190`; `APP_PORT` troca a porta. `/version` informa commit, checksum do artefato e se
houve verificação de tipos. Mudanças não commitadas ficam fora do deploy.

O deploy executa, nesta ordem: build a partir de `git archive`, testes unitários, testes em PostgreSQL descartável, conferência
de hardening, política G6 do kit em `preview`, subida, conferência da versão e smoke. Se a subida ou o smoke falhar, a versão
anterior é restaurada.

## Componentes

| Parte | Função |
| --- | --- |
| `migrate` | Aplica as migrations do harness e do produto, com checksum, e concede ao papel de runtime acesso sem DELETE |
| `api` | Compras, acesso, relatórios com limite, webhook, resumo financeiro e métricas |
| `worker` | Processa a inbox e entrega a outbox |
| `postgres` | Banco do produto, sem porta publicada |

Estado, segredos aleatórios e builds ficam em `.local/`, ignorado pelo Git. Apagar `.local/secrets` com o volume ainda
existente impede o acesso ao banco. Em Linux nativo, os arquivos de segredo (modo 0600) precisam ser legíveis pelos usuários
70 e 1000 dos containers; o roteiro só foi verificado no Docker Desktop para macOS.

## Limites

- O gateway é sintético: nenhuma chamada ao Stripe acontece. Os webhooks do smoke são assinados com segredo local.
- `src/pg-wire.mjs` atende a este exemplo e não tem TLS. Um produto real usa seu próprio driver.
- "Hardening" confere a configuração dos containers. Não é varredura de vulnerabilidades, e `.local/deployment-evidence.json`
  registra o que cada item do plano G6 de fato executou.
- O runner de migrations executa cada arquivo em transação; `CREATE INDEX CONCURRENTLY` não é suportado.
