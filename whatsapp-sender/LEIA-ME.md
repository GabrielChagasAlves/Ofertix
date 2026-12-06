# Remetente do WhatsApp do Ofertix

1. Copie `.env.example` para `.env` e preencha os campos vazios (porta da Evolution: ajuste se não for 8080).
2. `docker compose up -d`
3. `docker compose logs -f` mostra o que seria enviado (SEND=false).
4. Conferido, mude para `SEND=true` e rode `docker compose up -d` de novo.

Parar: `docker compose down`.

Regras (no banco, função `whatsapp_claim_next`): 8 por dia por grupo, 08h-21h, intervalo de 70 a 110 minutos,
só Mercado Livre da categoria do grupo, sem repetir produto em 7 dias, pausa no dia após 3 falhas seguidas.
O computador e o Docker precisam estar ligados; envios perdidos não se acumulam.
