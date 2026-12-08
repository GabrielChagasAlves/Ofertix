// Publica cupons APROVADOS (status `active`) nos grupos do Telegram, de forma GRADUAL.
//
// Chamado pelo cron `ofertix-coupon-publisher` (a cada 15 min, janela 08:00–22:00 de São Paulo) com o cabeçalho
// x-ofertix-cron-secret. Em cada execução, para cada grupo Telegram ativo com publicação automática:
//   - respeita o limite diário por grupo e o intervalo mínimo desde a última publicação (coupon_publish_settings);
//   - escolhe UM cupom ainda não enviado àquele grupo (maior desconto primeiro) e o publica;
//   - tenta de novo falhas antigas (com espera crescente) antes de escolher um cupom novo.
// Cupons `pending_review`/`disabled`/expirados nunca são enviados. O link de ativação é opcional: sem ele a
// mensagem traz só o código para usar no checkout.
import { createClient } from "npm:@supabase/supabase-js@2";

const TZ = "America/Sao_Paulo";
const json = (b: unknown, status = 200) => Response.json(b, { status });
const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const STALE_MS = 48 * 3600 * 1000;

export const safeLink = (value: string | null, marketplace: string) => {
  if (!value) return true; // opcional
  try {
    const u = new URL(value);
    const allowed = marketplace === "shopee" ? ["shopee.com.br", "s.shopee.com.br", "shp.ee"] : ["mercadolivre.com.br", "meli.la", "mercadolivre.com"];
    return u.protocol === "https:" && allowed.some((d) => u.hostname === d || u.hostname.endsWith("." + d));
  } catch { return false; }
};

export const buildText = (c: any) => {
  const title = c.marketplace === "shopee" ? "CUPOM SHOPEE" : "CUPOM MERCADO LIVRE";
  const discount = c.discount_type === "percentage"
    ? Number(c.discount_value).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "% OFF"
    : brl(Number(c.discount_value)) + " OFF";
  const lines = ["🎟️ " + title, "", "🏷️ " + discount];
  if (c.min_purchase_amount != null && Number(c.min_purchase_amount) > 1) lines.push("🛒 Em compras acima de " + brl(Number(c.min_purchase_amount)));
  if (c.max_discount_amount != null) lines.push("🔒 Desconto máximo: " + brl(Number(c.max_discount_amount)));
  lines.push("", "✂️ Cupom: " + c.coupon_code);
  lines.push(c.activation_url ? "\n👉 Ative aqui: " + c.activation_url : "\n💡 Digite o código no campo de cupom ao finalizar a compra.");
  if (c.expires_at) lines.push("", "⏳ Válido até: " + new Date(c.expires_at).toLocaleString("pt-BR", { timeZone: TZ }));
  lines.push("", "⚡ Confira as condições no marketplace. Disponibilidade sujeita a alterações.", "", "#Ofertix #Cupom");
  return lines.join("\n").slice(0, 4096);
};

/** Dia civil de São Paulo (YYYY-MM-DD) e hora local, sem depender do fuso do servidor. */
const spParts = (d: Date) => {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const g = (t: string) => f.find((p) => p.type === t)!.value;
  return { day: `${g("year")}-${g("month")}-${g("day")}`, hour: Number(g("hour")) };
};

const isCurrent = (c: any, now: Date) =>
  c && c.status === "active" && c.verified_at &&
  (!c.expires_at || new Date(c.expires_at) > now) &&
  (!c.starts_at || new Date(c.starts_at) <= now) &&
  c.last_seen_at && now.getTime() - new Date(c.last_seen_at).getTime() <= STALE_MS &&
  safeLink(c.activation_url, c.marketplace);

const COUPON_COLS = "id,marketplace,coupon_code,discount_type,discount_value,min_purchase_amount,max_discount_amount,expires_at,starts_at,activation_url,terms_text,status,verified_at,last_seen_at";

async function sendTelegram(token: string, chatId: string, text: string) {
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: false }),
  });
  const b = await r.json().catch(() => ({}));
  return { ok: r.ok && b?.ok === true && b?.result?.message_id != null, id: b?.result?.message_id, error: b?.description || `Telegram HTTP ${r.status}`, retryAfter: Number(b?.parameters?.retry_after || 0) };
}

if (import.meta.main) Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
  const url = Deno.env.get("SUPABASE_URL");
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  const adminKey = (keys ? JSON.parse(keys).default : null) || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !adminKey) return json({ error: "Credenciais administrativas não configuradas." }, 500);
  const db = createClient(url, adminKey, { auth: { autoRefreshToken: false, persistSession: false } });
  try {
    const { data: sec } = await db.from("automation_secrets").select("secret").eq("name", "coupon_publisher").maybeSingle();
    const given = req.headers.get("x-ofertix-cron-secret") || "";
    if (!sec?.secret || given !== sec.secret) return json({ error: "Não autorizado." }, 401);

    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    if (!botToken) return json({ error: "TELEGRAM_BOT_TOKEN_NOT_CONFIGURED" }, 503);

    const body = await req.json().catch(() => ({}));
    const force = body?.force === true; // só para teste manual: ignora janela e intervalo (nunca o limite diário)
    const now = new Date();
    const { day, hour } = spParts(now);
    if (!force && (hour < 8 || hour >= 22)) return json({ ok: true, skipped: "fora_da_janela", hour });

    const { data: st } = await db.from("coupon_publish_settings").select("*").eq("id", true).maybeSingle();
    const settings = { enabled: st?.enabled ?? true, daily: st?.daily_limit_per_channel ?? 8, interval: st?.min_interval_minutes ?? 90 };
    if (!settings.enabled) return json({ ok: true, skipped: "desabilitado" });

    const { data: channels, error: chErr } = await db.from("channels").select("id,name,type,identifier,active,auto_publish").eq("active", true).eq("auto_publish", true).eq("type", "telegram");
    if (chErr) throw chErr;

    const dayStart = new Date(`${day}T00:00:00-03:00`).toISOString();
    const results: any[] = [];

    for (const ch of channels ?? []) {
      if (!ch.identifier) { results.push({ channel: ch.name, status: "sem_identificador" }); continue; }

      const { data: today } = await db.from("coupon_publications").select("published_at").eq("channel_id", ch.id).eq("status", "published").gte("published_at", dayStart).order("published_at", { ascending: false });
      const sentToday = today?.length ?? 0;
      if (sentToday >= settings.daily) { results.push({ channel: ch.name, status: "limite_diario", sent_today: sentToday }); continue; }
      const last = today?.[0]?.published_at ? new Date(today[0].published_at).getTime() : 0;
      if (!force && last && now.getTime() - last < settings.interval * 60000) { results.push({ channel: ch.name, status: "aguardando_intervalo" }); continue; }

      // 1) falha antiga pronta para nova tentativa; 2) cupom novo ainda não enviado a este grupo.
      let pub: { id: string; coupon_id: string; attempts: number } | null = null;
      const { data: retry } = await db.from("coupon_publications").select("id,coupon_id,attempts,next_retry_at").eq("channel_id", ch.id).eq("status", "failed").lte("next_retry_at", now.toISOString()).order("next_retry_at").limit(1);
      if (retry?.length) pub = retry[0];

      if (!pub) {
        const { data: done } = await db.from("coupon_publications").select("coupon_id").eq("channel_id", ch.id);
        const used = new Set((done ?? []).map((r: any) => r.coupon_id));
        const { data: cands } = await db.from("coupons").select(COUPON_COLS).eq("status", "active").not("verified_at", "is", null)
          .gte("last_seen_at", new Date(now.getTime() - STALE_MS).toISOString())
          .order("discount_value", { ascending: false }).order("expires_at", { ascending: true }).limit(200);
        const pick = (cands ?? []).find((c: any) => !used.has(c.id) && isCurrent(c, now));
        if (!pick) { results.push({ channel: ch.name, status: "sem_cupom_aprovado" }); continue; }
        const { data: ins, error: insErr } = await db.from("coupon_publications").insert({ coupon_id: pick.id, channel_id: ch.id, status: "pending", attempts: 0 }).select("id,coupon_id,attempts").single();
        if (insErr) { results.push({ channel: ch.name, status: insErr.code === "23505" ? "ja_enfileirado" : "erro_fila", error: insErr.message }); continue; }
        pub = ins;
      }

      const { data: claimed } = await db.from("coupon_publications").update({ status: "publishing", attempts: Number(pub!.attempts || 0) + 1, error_message: null, updated_at: now.toISOString() }).eq("id", pub!.id).in("status", ["pending", "failed"]).select("id").maybeSingle();
      if (!claimed) { results.push({ channel: ch.name, status: "ja_assumido" }); continue; }

      const { data: coupon } = await db.from("coupons").select(COUPON_COLS).eq("id", pub!.coupon_id).maybeSingle();
      if (!isCurrent(coupon, new Date())) {
        await db.from("coupon_publications").update({ status: "cancelled", error_message: "Cupom não está mais aprovado, expirou ou ficou desatualizado.", updated_at: new Date().toISOString() }).eq("id", pub!.id);
        results.push({ channel: ch.name, status: "cancelado", reason: "cupom_nao_vigente" }); continue;
      }
      const sent = await sendTelegram(botToken, String(ch.identifier), buildText(coupon));
      if (!sent.ok) {
        const attempt = Number(pub!.attempts || 0) + 1;
        const wait = sent.retryAfter > 0 ? sent.retryAfter : Math.min(3600, 120 * 2 ** Math.min(attempt, 5));
        await db.from("coupon_publications").update({ status: attempt >= 6 ? "cancelled" : "failed", error_message: sent.error, next_retry_at: new Date(Date.now() + wait * 1000).toISOString(), updated_at: new Date().toISOString() }).eq("id", pub!.id);
        results.push({ channel: ch.name, status: "falhou", error: sent.error }); continue;
      }
      await db.from("coupon_publications").update({ status: "published", external_post_id: String(sent.id), published_at: new Date().toISOString(), error_message: null, next_retry_at: null, updated_at: new Date().toISOString() }).eq("id", pub!.id);
      results.push({ channel: ch.name, status: "publicado", sent_today: sentToday + 1 });
    }
    return json({ ok: true, processed: results.length, results });
  } catch (e) {
    console.error("coupon-telegram-publisher", e);
    return json({ error: e instanceof Error ? e.message : "INTERNAL_ERROR" }, 500);
  }
});
