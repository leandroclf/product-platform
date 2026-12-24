# Métricas operacionais seguras

## Por quê

A inbox já expõe agregados, mas não há formato de exportação. #102 pede atraso, falhas, retries e divergência sem dado sensível.

## O que muda

- `renderMetrics`: serializa amostras no formato de texto do Prometheus.
- Rótulos restritos a uma lista segura; identificador de tenant, recurso ou evento é recusado.

## Fora do escopo

SDK OpenTelemetry, coletor, dashboard e envio externo.

## Aceite

- Valor ausente omite a amostra; não vira zero.
- Rótulo fora da lista falha.
