# Faturas

## Por quê

O cliente precisa ver o que foi cobrado, e empresas compram por fatura. Cobre a parte offline de #104.

## O que muda

- Projeção das faturas do provedor por tenant, com estado, valores e link hospedado.
- Emissão de fatura avulsa B2B, idempotente por evento de domínio.
- Tributos desligados; ligar exige confirmação explícita de cobertura e registro.

## Aceite

- Eventos fora de ordem não regridem uma fatura paga ou anulada.
- Repetir a emissão do mesmo pedido não cria outra fatura.
- Fatura não lança dinheiro no ledger: isso evitaria contar o mesmo pagamento duas vezes.
- Um tenant só lista as próprias faturas.

## Limite

Fatura do provedor não substitui documento fiscal brasileiro. Emissão fiscal depende de definição do proprietário.
