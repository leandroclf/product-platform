# Design

`product_purchase_intent_v1` guarda escopo, tenant, plano e o recurso externo após o vínculo. O recurso externo é único
por escopo, o que impede que dois tenants reivindiquem a mesma assinatura.

O acesso é uma leitura: junta intenções vinculadas ao estado de `product_payment_state_v1`. Não há cópia do entitlement
para sincronizar. `active` concede; `past_due` concede até `status_since + tolerância`; os demais negam. Entre várias
assinaturas, vence a que concede acesso com vínculo mais recente.

O webhook pode chegar antes do vínculo: o estado fica projetado e passa a valer quando a intenção é vinculada.
