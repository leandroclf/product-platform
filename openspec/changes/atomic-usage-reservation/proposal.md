# Reserva atômica de uso

## Por quê

`checkEntitlement` compara um uso informado pelo chamador. Duas requisições simultâneas leem o mesmo valor e ultrapassam
o limite. A esteira exige que quota estrita tenha persistência atômica.

## O que muda

- Contador por tenant, capacidade e período, com reserva, confirmação e liberação.
- Expiração de reservas abandonadas.

## Fora do escopo

Cobrança por uso, agregação analítica e limites distribuídos entre bancos.

## Aceite

- Com limite N e mais de N reservas simultâneas, exatamente N são aceitas.
- Repetir a mesma reserva não consome de novo.
- Limite ausente continua significando ilimitado, com uso medido.
