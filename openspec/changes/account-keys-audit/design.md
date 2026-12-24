# Design

O segredo tem 256 bits aleatórios, então SHA-256 simples basta; não é senha escolhida por pessoa. O formato `pk_<id>_<segredo>` permite
buscar pelo identificador e comparar o hash em tempo constante.

A revogação trava as chaves do tenant antes de contar os `owner` restantes, para que duas revogações simultâneas não deixem a conta
sem acesso.

A auditoria grava ator (id da chave ou `operator`), ação, alvo e resultado em vocabulário fechado, na mesma transação da ação.

Login por pessoa, SSO e convites ficam fora: exigem provedor de identidade, que é escolha do produto.
