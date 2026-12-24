# Design

O limite usa contagem em janela fixa no PostgreSQL, porque pode haver mais de uma instância. A credencial só conta depois de
autenticada; antes disso, e em falha de autenticação ou de assinatura, conta o hash do endereço de origem. Assim, trocar de chave falsa
não abre janela nova. O endereço é o da conexão; cabeçalho de proxy só é aceito quando configurado. Atrás de um NAT, clientes não
autenticados dividem o limite. Se o banco falhar, a requisição falha junto. Janelas vencidas são apagadas pela retenção de C5.

O encerramento marca a conta, revoga as chaves e apaga os rótulos. O id do cliente no provedor é mantido: sem ele, um pagamento ou
estorno tardio não chegaria ao ledger. Por quanto tempo manter esse vínculo, e quando apagar o cliente no provedor, é decisão de
retenção do proprietário. O ledger guarda só o id interno, que o produto não deve derivar de dado pessoal.

A SBOM é gerada por `npm sbom` no formato CycloneDX, a partir do lock, e acompanha o artefato com checksum. Publicá-la na release exige mudar o workflow, em PR separado.
