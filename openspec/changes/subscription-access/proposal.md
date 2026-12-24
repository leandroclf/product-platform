# Acesso derivado de assinatura

## Por quê

#103 exige intenção de compra persistida e entitlement derivado no servidor. Hoje `createSubscription` pede uma chave
idempotente persistida, mas o harness não oferece onde persisti-la, e nada liga assinatura a plano.

## O que muda

- Intenção de compra persistida, cuja identidade serve de chave idempotente no provedor.
- Vínculo único entre intenção e recurso externo.
- Resolução de acesso a partir do estado projetado, com tolerância explícita para inadimplência.

## Fora do escopo

Checkout hospedado, portal e faturas ([hosted-checkout](../hosted-checkout/proposal.md)); troca de plano na mesma assinatura.

## Aceite

- Repetir a intenção devolve a mesma chave; reutilizá-la com outro tenant ou plano é erro.
- Assinatura sem evento confirmado não concede acesso.
- A tolerância conta do início da inadimplência e não se renova a cada evento.
