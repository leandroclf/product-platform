# Design preliminar

Decisão recomendada: evento próprio de checkout, para não alterar consumidores estritos do `payment-event/v1`. A intenção
de compra ganharia o identificador da sessão, e o vínculo com a assinatura ocorreria na mesma transação do evento.
A página de sucesso nunca libera acesso.
