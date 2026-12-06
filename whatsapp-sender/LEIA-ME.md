# Remetente do WhatsApp do Ofertix

A rotina é automática: instala uma vez e o contêiner verifica a fila a cada 5 minutos.

1. Copie `.env.example` para `.env` e preencha os campos vazios (porta da Evolution: ajuste se não for 8080).
2. `docker compose up -d`
3. Para acompanhar: `docker compose logs -f`

Para voltar sozinho após reiniciar o computador, ative no Docker Desktop a opção de iniciar ao fazer login.
Para testar sem enviar, use `SEND=false`.

Parar: `docker compose down`.

Regras (no banco, função `whatsapp_claim_next`): 8 por dia por grupo, 08h-21h, intervalo de 70 a 110 minutos,
só Mercado Livre da categoria do grupo, sem repetir produto em 7 dias, pausa no dia após 3 falhas seguidas.
O computador e o Docker precisam estar ligados; envios perdidos não se acumulam.
