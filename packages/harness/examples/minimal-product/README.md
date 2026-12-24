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
npm run backup         # cópia com checksum e totais em .local/backups
npm run restore-drill  # restaura a cópia em um banco descartável e compara os totais
npm run load           # 20 clientes por 30 segundos
npm run maintenance    # retenção
```

Abra `http://127.0.0.1:18190` para criar uma conta, comprar no simulador e administrar chaves e faturas. `APP_PORT` troca a porta. `/version` informa commit, checksum do artefato e se
houve verificação de tipos. Mudanças não commitadas ficam fora do deploy.

O deploy executa, nesta ordem: build a partir de `git archive`, testes unitários, testes em PostgreSQL descartável, conferência
de hardening, política G6 do kit em `preview`, subida, conferência da versão e smoke. Se a subida ou o smoke falhar, a versão
anterior é restaurada.

## Componentes

| Parte | Função |
| --- | --- |
| `migrate` | Aplica as migrations do harness e do produto, com checksum, e concede ao papel de runtime acesso sem DELETE |
| `api` | Páginas, compras, acesso, faturas, chaves, webhook e métricas |
| `worker` | Processa a inbox, entrega a outbox e confere compras e estados no provedor |
| `maintenance` | Retenção, sob demanda, com o único papel que pode apagar |
| `postgres` | Banco do produto, sem porta publicada |

Estado, segredos aleatórios e builds ficam em `.local/`, ignorado pelo Git. Apagar `.local/secrets` com o volume ainda
existente impede o acesso ao banco. Em Linux nativo, os arquivos de segredo (modo 0600) precisam ser legíveis pelos usuários
70 e 1000 dos containers; o roteiro só foi verificado no Docker Desktop para macOS.

Alertas em `ops/alerts.yaml` e o que fazer em `ops/RUNBOOK.md`.

## Limites

- O provedor é simulado (`src/simulator.mjs`): nenhuma chamada ao Stripe acontece. Ele recusa iniciar com chave de provedor.
- As páginas do simulador usam o id da sessão como credencial, como fazem as páginas hospedadas do provedor.
- Atrás de um proxy, defina `TRUST_PROXY=on` apenas se ele sobrescrever `x-forwarded-for`.
- `src/pg-wire.mjs` atende a este exemplo e não tem TLS. Um produto real usa seu próprio driver.
- "Hardening" confere a configuração dos containers. Não é varredura de vulnerabilidades, e `.local/deployment-evidence.json`
  registra o que cada item do plano G6 de fato executou.
- O runner de migrations executa cada arquivo em transação; `CREATE INDEX CONCURRENTLY` não é suportado.
