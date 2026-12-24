# Operação

## Por quê

Limites aceitos em S2 e S4 impedem operar com clientes: ninguém reconcilia o que foi sinalizado, as filas crescem para sempre e nunca se
restaurou um backup.

## O que muda

- Rotina de reconciliação no worker, com intervalo por recurso.
- Retenção de mensagens concluídas, executada por papel próprio.
- Contagem de filas sem varrer o histórico.
- Backup e ensaio de restauração em banco descartável.
- Regras de alerta e runbook com a ação para cada uma. O canal de envio é do ambiente de cada produto.
- Medição de carga com resultado registrado.

## Aceite

- Assinatura sinalizada se resolve quando o provedor responde. Pagamento só sai do alerta se o estornado no provedor for igual ao do
  ledger; senão continua sinalizado para conferência.
- Assinatura ativa sem notícia além do prazo configurado é conferida, para que um cancelamento perdido não vire acesso gratuito.
- Provedor indisponível não interrompe a fila.
- A retenção nunca apaga ledger, auditoria, pendência ou dead-letter.
- Mensagem com replay registrado nunca é apagada.
- Carga local: 20 clientes simultâneos por 30 segundos, sem erro 5xx e com p95 abaixo de 1 segundo.
- O ensaio compara os totais financeiros restaurados com os de origem.
- Todo alerta aponta para uma seção existente do runbook.
