import { createClient } from "npm:@supabase/supabase-js@2";

const TZ = "America/Sao_Paulo";
const STALE_MS = 48 * 3600 * 1000;
const json = (body: unknown, status = 200) => Response.json(body, { status });
const brl = (n: number) => Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  const key = (keys ? JSON.parse(keys).default : null) || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || ! key) throw new Error("Credenciais administrativas ausentes.");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}
function spParts(d: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)!.value;
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}
function safeLink(value: string | null, marketplace: string) {
  if (!value) return true;
  try {
    const u = new URL(value);
    const allowed = marketplace === "shopee" ? ["shopee.com.br", "s.shopee.com.br", "shp.ee"] : ["mercadolivre.com.br", "meli.la", "mercadolivre.com"];
    return u.protocol === "https:" && allowed.some(d => u.hostname === d || u.hostname.endsWith("." + d));
  } catch { return false; }
}
function validCoupon(c: any, now: Date) {
  return c && c.status === "active" && c.verified_at &&
    (!c.starts_at || new Date(c.starts_at) <= now) &&
    (!c.expires_at || new Date(c.expires_at) > now) &&
    c.last_seen_at && now.getTime() - new Date(c.last_seen_at).getTime() <= STALE_MS &&
    safeLink(c.activation_url, c.marketplace);
}
function couponText(c: any, index: number, total: number) {
  const title = c.marketplace === "shopee" ? "CUPOM SHOPEE" : "CUPOM MERCADO LIVRE";
  const discount = c.discount_type === "percentage"
    ? Number(c.discount_value).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "% OFF"
    : brl(Number(c.discount_value)) + " OFF";
  const lines = ["🎟️ CUPONS OFERTIX", "", title, "", "🏷️ " + discount];
  if (c.min_purchase_amount != null && Number(c.min_purchase_amount) > 1) lines.push("🛒 Em compras acima de " + brl(Number(c.min_purchase_amount)));
  if (c.max_discount_amount != null) lines.push("🔒 Desconto máximo: " + brl(Number(c.max_discount_amount)));
  lines.push("", "✂️ Cupom: " + c.coupon_code, "", "📋 Copie o código e cole no campo de cupom durante o checkout.");
  if (c.terms_text?.trim()) lines.push("", "ℹ️ " + String(c.terms_text).replace(/\s+/g, " ").slice(0, 500));
  if (c.expires_at) lines.push("", "⏳ Válido até: " + new Date(c.expires_at).toLocaleString("pt-BR", { timeZone: TZ }));
  lines.push("", "Cupom " + (index + 1) + " de " + total, "", "⚡ Confira as condições no marketplace. Disponibilidade sujeita a alterações.");
  return lines.join("\n").slice(0, 3900);
}
function keyboard(id: string, index: number, total: number) {
  const prev = (index - 1 + total) % total;
  const next = (index + 1) % total;
  return { inline_keyboard: [[
    { text: "◀ Anterior", callback_data: "cc:" + id + ":" + prev },
    { text: "Próximo ▶", callback_data: "cc:" + id + ":" + next },
  ]] };
}
async function telegram(token: string, method: string, body: unknown) {
  const r = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data?.ok !== true) throw new Error(data?.description || "Telegram HTTP " + r.status);
  return data.result;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
  try {
    const db = adminClient();
    const { data: secretRow, error: secretError } = await db.from("automation_secrets").select("secret").eq("name", "coupon_publisher").maybeSingle();
    if (secretError) throw secretError;
    if (!secretRow?.secret || (req.headers.get("x-ofertix-cron-secret") || "") !== secretRow.secret) return json({ error: "Não autorizado." }, 401);
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
    if (!token) return json({ error: "TELEGRAM_BOT_TOKEN_NOT_CONFIGURED" }, 503);

    const body = await req.json().catch(() => ({}));
    const force = body?.force === true;
    const now = new Date();
    const { day, hour } = spParts(now);
    if (!force && (hour < 8 || hour >= 22)) return json({ ok: true, skipped: "fora_da_janela", hour });

    const { data: st, error: settingsError } = await db.from("coupon_publish_settings").select("*").eq("id", true).maybeSingle();
    if (settingsError) throw settingsError;
    const settings = { enabled: st?.enabled ?? true, daily: st?.daily_limit_per_channel ?? 8, interval: st?.min_interval_minutes ?? 90 };
    if (!settings.enabled) return json({ ok: true, skipped: "desabilitado" });

    const { data: channels, error: channelsError } = await db.from("channels")
      .select("id,name,type,identifier,active,auto_publish")
      .eq("active", true).eq("auto_publish", true).eq("type", "telegram").not("identifier", "is", null).order("name");
    if (channelsError) throw channelsError;
    if (!channels?.length) return json({ ok: true, skipped: "sem_grupos_ativos" });

    const dayStart = new Date(day + "T00:00:00-03:00").toISOString();
    const eligibleChannels: any[] = [];
    const skipped: any[] = [];
    for (const ch of channels) {
      const { data: today, error } = await db.from("coupon_publications").select("id,external_post_id,published_at")
        .eq("channel_id", ch.id).eq("status", "published").gte("published_at", dayStart)
        .order("published_at", { ascending: false });
      if (error) throw error;
      const posts = new Set((today || []).map((r: any) => r.external_post_id ? String(r.external_post_id) : "legacy-row:" + r.id));
      const sentToday = posts.size;
      if (sentToday >= settings.daily) { skipped.push({ channel: ch.name, status: "limite_diario", sent_today: sentToday }); continue; }
      const last = today?.[0]?.published_at ? new Date(today[0].published_at).getTime() : 0;
      if (!force && last && now.getTime() - last < settings.interval * 60000) { skipped.push({ channel: ch.name, status: "aguardando_intervalo" }); continue; }
      eligibleChannels.push({ ...ch, sentToday });
    }
    if (!eligibleChannels.length) return json({ ok: true, processed: 0, results: skipped });

    const { data: candidates, error: candidatesError } = await db.from("coupons")
      .select("id,marketplace,coupon_code,discount_type,discount_value,min_purchase_amount,max_discount_amount,starts_at,expires_at,activation_url,terms_text,status,verified_at,last_seen_at")
      .eq("status", "active").not("verified_at", "is", null)
      .gte("last_seen_at", new Date(now.getTime() - STALE_MS).toISOString())
      .order("discount_value", { ascending: false }).order("expires_at", { ascending: true, nullsFirst: false }).limit(300);
    if (candidatesError) throw candidatesError;
    const { data: publicationRows, error: publicationError } = await db.from("coupon_publications").select("coupon_id");
    if (publicationError) throw publicationError;
    const used = new Set((publicationRows || []).map((r: any) => r.coupon_id));
    const selected = (candidates || []).filter((c: any) => !used.has(c.id) && validCoupon(c, now)).slice(0, 10);
    if (selected.length < 2) return json({ ok: true, skipped: "cupons_insuficientes", eligible_count: selected.length, required_minimum: 2, results: skipped });

    const ids = selected.map((c: any) => c.id);
    const results: any[] = [...skipped];
    for (const ch of eligibleChannels) {
      const { data: session, error: sessionError } = await db.from("coupon_carousels").insert({
        channel_id: ch.id, chat_id: String(ch.identifier), coupon_ids: ids, current_index: 0, status: "pending",
      }).select("id").single();
      if (sessionError) { results.push({ channel: ch.name, status: "erro_sessao", error: sessionError.message }); continue; }
      let sent: any;
      try {
        sent = await telegram(token, "sendMessage", {
          chat_id: ch.identifier, text: couponText(selected[0], 0, selected.length),
          reply_markup: keyboard(session.id, 0, selected.length), disable_web_page_preview: true,
        });
      } catch (e) {
        await db.from("coupon_carousels").update({ status: "failed", updated_at: new Date().toISOString() }).eq("id", session.id);
        results.push({ channel: ch.name, status: "falhou_envio", error: e instanceof Error ? e.message : "TELEGRAM_ERROR" });
        continue;
      }
      const publishedAt = new Date().toISOString();
      const numericChatId = sent.chat?.id != null ? String(sent.chat.id) : String(ch.identifier);
      const { error: sessionUpdateError } = await db.from("coupon_carousels").update({
        chat_id: numericChatId, message_id: sent.message_id, status: "active", updated_at: publishedAt,
      }).eq("id", session.id);
      if (sessionUpdateError) {
        results.push({ channel: ch.name, status: "enviado_com_alerta", message_id: sent.message_id, error: sessionUpdateError.message });
        continue;
      }
      const rows = selected.map((c: any) => ({
        coupon_id: c.id, channel_id: ch.id, status: "published", attempts: 1,
        external_post_id: String(sent.message_id), published_at: publishedAt,
        error_message: null, next_retry_at: null, updated_at: publishedAt,
      }));
      const { error: trackError } = await db.from("coupon_publications").insert(rows);
      if (trackError) {
        results.push({ channel: ch.name, status: "enviado_com_alerta", message_id: sent.message_id, error: trackError.message, do_not_resend: true });
        continue;
      }
      results.push({ channel: ch.name, status: "carrossel_publicado", message_id: sent.message_id, carousel_id: session.id, coupons: selected.length, sent_today: ch.sentToday + 1 });
    }
    return json({
      ok: true, mode: "shared_carousel", coupon_count: selected.length,
      coupon_codes: selected.map((c: any) => c.coupon_code),
      same_selection_for_all_channels: true, processed: results.length, results,
    });
  } catch (e) {
    console.error("coupon-telegram-publisher", e);
    return json({ error: e instanceof Error ? e.message : "INTERNAL_ERROR" }, 500);
  }
});
