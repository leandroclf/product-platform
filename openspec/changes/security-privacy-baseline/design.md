# Design

O limite usa contagem em janela fixa no PostgreSQL, na tabela já indexada por escopo, porque pode haver mais de uma instância. Requisições
sem credencial são contadas pelo hash do endereço de origem. Se o banco falhar, a requisição falha junto; não há modo aberto.

O encerramento troca o identificador externo do cliente por um valor aleatório e apaga rótulos. O ledger é append-only e guarda só o id
interno do tenant, que o produto não deve derivar de dado pessoal. A trilha registra o encerramento.

A SBOM é gerada por `npm sbom` no formato CycloneDX, a partir do lock, e acompanha o artefato com checksum.
