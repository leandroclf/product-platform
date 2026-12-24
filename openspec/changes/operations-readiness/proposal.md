# Operação

## Por quê

Limites aceitos em S2 e S4 impedem operar com clientes: ninguém reconcilia o que foi sinalizado, as filas crescem para sempre e nunca se
restaurou um backup.

## O que muda

- Rotina de reconciliação no worker, com intervalo por recurso.
- Retenção de mensagens concluídas, executada por papel próprio.
- Contagem de filas sem varrer o histórico.
- Backup e ensaio de restauração em banco descartável.
- Regras de alerta e runbook com a ação para cada uma.
- Medição de carga com resultado registrado.

## Aceite

- Um empate sinalizado se resolve sozinho quando o provedor responde.
- Provedor indisponível não interrompe a fila.
- A retenção nunca apaga ledger, auditoria, pendência ou dead-letter.
- O ensaio compara os totais financeiros restaurados com os de origem.
- Todo alerta aponta para uma seção existente do runbook.
