# Design

## Componentes

`migrate` (execução única) → `api` e `worker` → `postgres`. Todos usam a mesma imagem, exceto o banco.

## Dependências

O contrato global proíbe acrescentar dependência sem autorização, e a rede negou o registry npm. O exemplo traz um cliente
PostgreSQL mínimo (protocolo v3, SCRAM-SHA-256, consultas parametrizadas) que cumpre `PaymentSqlPool`. Ele atende ao
exemplo local e **não** é recomendação para produção: um produto real fornece seu próprio driver.

## Artefato

Com `tsc` disponível, o build é o oficial. Sem ele, usa a remoção de tipos do Node. O manifesto registra
`typechecked`, e `/version` o expõe. O exemplo confere o SHA-256 antes de instalar.

## Segurança

Containers sem root, raiz somente leitura, sem capabilities. Segredos aleatórios ficam em arquivos ignorados pelo Git
e entram por `secrets` do Compose. O gateway é sintético e o único ambiente aceito é `sandbox`.
O tenant do webhook vem do mapeamento local de cliente, não dos metadados do evento.

## Rollback

Volta à imagem anterior registrada no estado local. O schema não é revertido (EXPAND).
