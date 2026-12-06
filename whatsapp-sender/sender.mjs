// Remetente local: pergunta ao Ofertix se há oferta para enviar e envia pela Evolution API.
const { OFERTIX_URL, OFERTIX_SECRET, EVOLUTION_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE, SEND = "false" } = process.env;
for (const [k, v] of Object.entries({ OFERTIX_URL, OFERTIX_SECRET, EVOLUTION_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE })) {
  if (!v) { console.error("Falta a variável " + k + " no arquivo .env"); process.exit(1); }
}
const live = SEND === "true";
const post = async (url, headers, body) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const text = await r.text();
  if (!r.ok) throw new Error("HTTP " + r.status + ": " + text.slice(0, 300));
  return JSON.parse(text);
};
const ofertix = (body) => post(OFERTIX_URL, { "x-ofertix-secret": OFERTIX_SECRET }, body);
const evolution = (path, body) => post(EVOLUTION_URL.replace(/\/$/, "") + path + "/" + encodeURIComponent(EVOLUTION_INSTANCE), { apikey: EVOLUTION_API_KEY }, body);

async function cycle() {
  const { item, reason } = await ofertix({ action: live ? "claim" : "preview" });
  const now = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  if (!item) return console.log(now, "nada a enviar:", reason);
  if (!live) return console.log(now, "[SIMULAÇÃO] enviaria para", item.group_name, "\n" + item.caption);
  let result = { ok: true };
  try {
    if (item.image_url) await evolution("/message/sendMedia", { number: item.group, mediatype: "image", media: item.image_url, caption: item.caption });
    else await evolution("/message/sendText", { number: item.group, text: item.caption });
    console.log(now, "enviado:", item.title);
  } catch (e) {
    result = { ok: false, error: e.message };
    console.error(now, "falha no envio:", e.message);
  }
  await ofertix({ action: "report", id: item.id, ...result });
}

for (;;) {
  await cycle().catch((e) => console.error("erro:", e.message));
  await new Promise((r) => setTimeout(r, 5 * 60 * 1000));
}
