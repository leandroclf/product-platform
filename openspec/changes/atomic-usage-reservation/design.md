# Design

A linha do contador é bloqueada com `FOR UPDATE`, o que serializa as reservas de um mesmo tenant, capacidade e período
sem afetar os demais. As operações recebem a transação do produto: a reserva e o efeito de domínio podem ser confirmados juntos.

Reservas vencidas são recuperadas na próxima reserva do mesmo contador; não há processo de limpeza obrigatório. Uma
reserva vencida ainda não recuperada pode ser confirmada, porque sua capacidade continua retida.
A decisão reutiliza `EntitlementDecision`.
