# Área do cliente

## Por quê

Uma API não se vende sozinha. Quem avalia precisa ver a oferta, comprar e administrar a conta.

## O que muda

- Página de oferta com os planos do catálogo do servidor.
- Criação de conta, compra e retorno do checkout.
- Conta: plano, uso, faturas, chaves, dados e encerramento.
- Marca, cores e textos configuráveis por produto.

## Aceite

- O percurso conta → compra → uso → fatura → troca de chave → exportação funciona pela tela.
- Funciona só com teclado, em 360 px de largura, com contraste AA nos textos.
- Nenhum segredo fica em `localStorage`; a sessão usa cookie `HttpOnly`.
- A política de conteúdo proíbe script embutido e origem externa.
- O modo sandbox é visível em todas as telas.
