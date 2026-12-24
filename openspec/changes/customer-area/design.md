# Design

HTML, CSS e JavaScript servidos pela própria API do exemplo, sem framework nem build. O harness só pode depender do kit, então o exemplo
não importa `packages/design-system`; a marca entra por variáveis CSS que cada produto define.

O login troca a chave de API por um cookie de sessão assinado, `HttpOnly`, `SameSite=Strict` e de curta duração. Mutações por cookie
exigem `Origin` igual à da aplicação. A sessão guarda o id da chave, então revogar a chave encerra a sessão.

O simulador de pagamento é uma página do exemplo. Fica desligado por padrão, exige `PAYMENT_SIMULATOR=on` e recusa iniciar se houver
chave de provedor real. Ele nasce em C1; aqui ganha a página. A conferência em navegador usa o Chrome já instalado, sem dependência nova.
