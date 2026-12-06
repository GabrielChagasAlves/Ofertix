// Entrega ao remetente local a próxima oferta do WhatsApp e recebe o resultado.
// Os limites ficam em public.whatsapp_claim_next; autenticação por segredo próprio.
import { createClient } from "npm:@supabase/supabase-js@2";

const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
const admin = createClient(Deno.env.get("SUPABASE_URL")!, keys.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const brl = (v: number) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

Deno.serve(async (req) => {
  if (req.method !== "POST") return Response.json({ error: "Use POST." }, { status: 405 });
  const { data: row } = await admin.from("automation_secrets").select("secret").eq("name", "whatsapp_sender").maybeSingle();
  if (!row?.secret || req.headers.get("x-ofertix-secret") !== row.secret) {
    return Response.json({ error: "Não autorizado." }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));

  if (body.action === "report") {
    const { error } = await admin.from("whatsapp_publications").update({
      status: body.ok === true ? "sent" : "failed",
      sent_at: body.ok === true ? new Date().toISOString() : null,
      error_message: body.ok === true ? null : String(body.error ?? "falha").slice(0, 500),
    }).eq("id", body.id).eq("status", "claimed");
    return Response.json({ ok: !error }, { status: error ? 500 : 200 });
  }

  // Sem "action": "claim" explícito, apenas simula.
  const { data, error } = await admin.rpc("whatsapp_claim_next", { p_dry_run: body.action !== "claim" });
  if (error) return Response.json({ error: error.message }, { status: 500 });
  const item = data?.item;
  if (item) {
    const lines = ["🏡 *" + String(item.title).slice(0, 180) + "*", ""];
    if (item.original_price > item.price) lines.push("De ~" + brl(item.original_price) + "~ por *" + brl(item.price) + "*");
    else lines.push("💰 *" + brl(item.price) + "*");
    lines.push("", "👉 " + item.url, "", "_Preço e disponibilidade podem mudar._");
    item.caption = lines.join("\n");
  }
  return Response.json(data);
});
