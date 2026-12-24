# Design preliminar

Recomendação: contrato no kit e enforcement embutido no harness, com persistência no banco do consumidor. Isso evita um
control plane obrigatório.

1. Negação por padrão: sem mandato vigente e compatível, a ação não ocorre.
2. A decisão e a reserva de orçamento acontecem na mesma transação, com o padrão de
   [atomic-usage-reservation](../atomic-usage-reservation/design.md).
3. O efeito externo sai pela [outbox](../transactional-outbox/design.md), que reconfere pausa e revogação antes da entrega.
4. Resultado incerto bloqueia repetição até a reconciliação.
5. A trilha encadeada detecta adulteração; não a impede contra quem controla o banco.

Riscos em aberto: autenticação do agente, guarda das chaves e separação entre quem concede e quem usa o mandato.
