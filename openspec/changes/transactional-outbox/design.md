# Design

A entrega externa não pode ocorrer com transação aberta. O fluxo tem três passos: reservar com `FOR UPDATE SKIP LOCKED`
e gravar um token de lease; entregar com prazo menor que o lease; confirmar somente se o token ainda for o vigente.

A garantia é **ao menos uma vez**. O destinatário deduplica por `message_id`, que é estável entre tentativas.
A tentativa é contada na reserva, de modo que uma mensagem que derruba o worker também chega à dead-letter.
Erros do destino não são persistidos: podem conter dados sensíveis.
