# Ficha comercial — rascunho para o proprietário

O que pode ser afirmado hoje, e o que falta decidir. Não publique antes de preencher as decisões.

## O que é

Uma biblioteca que dá a um produto TypeScript com PostgreSQL a parte comercial: cobrar, liberar acesso, medir uso, emitir fatura e operar. Roda dentro do produto do cliente, sem serviço central e sem acesso da LF Soluções aos dados.

## Para quem

Times pequenos que vendem assinatura ou itens avulsos e não querem manter essa parte por conta própria.

## O que afirmar, com prova

- Uma compra não é cobrada em dobro por repetição, recarga ou clique duplo.
- Quem pagou recebe acesso mesmo que o aviso do provedor se perca.
- O histórico financeiro não pode ser alterado pela aplicação.
- O cliente final exporta os próprios dados e troca as chaves sozinho.

Todas têm teste automatizado contra PostgreSQL. **Nenhuma foi provada com o Stripe real**: até a etapa SANDBOX, diga "projetado para" em vez de "integra com".

## O que não afirmar

Disponibilidade, capacidade em requisições por segundo, conformidade com LGPD ou PCI, cálculo de impostos.

## Decisões do proprietário

| Decisão | Por que trava |
| --- | --- |
| Licença e contrato | sem licença, ninguém pode usar legalmente |
| Modelo e preço | licença por produto, assinatura ou serviço de implantação |
| Suporte: canal e prazo | entra no contrato e em `SECURITY.md` |
| Tributos e nota fiscal | exige contador |
| Retenção e privacidade | exige orientação jurídica |
| Primeiro produto a adotar | gera a primeira prova real |
