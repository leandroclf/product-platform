# Chaves de API e auditoria

## Por quê

Cada conta do exemplo tem uma única chave, sem troca nem validade. Um cliente não consegue reagir a um vazamento, e o operador não
consegue provar quem fez o quê.

## O que muda

- Várias chaves por tenant, com rótulo, validade e revogação; só o hash é guardado.
- Papéis `owner` e `member`: apenas `owner` administra chaves, compras e dados.
- Trilha append-only de ações administrativas, sem dados pessoais.

## Aceite

- A troca mantém a chave antiga válida até a revogação.
- Chave revogada ou vencida é recusada na requisição seguinte.
- A última chave `owner` ativa não pode ser revogada pelo cliente.
- Listar chaves nunca devolve o segredo nem o hash.
