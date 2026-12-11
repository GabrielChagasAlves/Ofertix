import { createClient } from "npm:@supabase/supabase-js@2";

const TARGET_CHANNEL_ID = "54b366c5-afa8-486f-9e6f-0803197a6f81";
const TZ = "America/Sao_Paulo";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const brl = (n: number) => Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  const key = (keys ? JSON.parse(keys).default : null) || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Credenciais administrativas do Supabase ausentes.");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}
async function secret(db: any, name: string) {
  const { data, error } = await db.from("automation_secrets").select("secret").eq("name", name).maybeSingle();
  if (error) throw error;
  return data?.secret ?? null;
}
function validCoupon(c: any, now = new Date()) {
  return c && c.status === "active" && c.verified_at &&
    (!c.starts_at || new Date(c.starts_at) <= now) &&
    (!c.expires_at || new Date(c.expires_at) > now) &&
    c.last_seen_at && now.getTime() - new Date(c.last_seen_at).getTime() <= 48 * 3600 * 1000;
}
function couponText(c: any, index: number, total: number) {
  const title = c.marketplace === "shopee" ? "CUPOM SHOPEE" : "CUPOM MERCADO LIVRE";
  const discount = c.discount_type === "percentage"
    ? Number(c.discount_value).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "% OFF"
    : brl(c.discount_value) + " OFF";
  const lines = ["🎟️ CUPONS OFERTIX", "", title, "", "🏷️ " + discount];
  if (c.min_purchase_amount != null && Number(c.min_purchase_amount) > 1) lines.push("🛒 Em compras acima de " + brl(c.min_purchase_amount));
  if (c.max_discount_amount != null) lines.push("🔒 Desconto máximo: " + brl(c.max_discount_amount));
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
async function handleCallback(_req: Request, db: any, token: string, update: any) {
  const callback = update.callback_query;
  const data = String(callback?.data || "");
  const match = /^cc:([0-9a-f-]{36}):(\d{1,2})$/i.exec(data);
  if (!match) {
    if (callback?.id) await telegram(token, "answerCallbackQuery", { callback_query_id: callback.id, text: "Botão inválido." });
    return json({ ok: true, ignored: "invalid_callback" });
  }
  const [, id, rawIndex] = match;
  const { data: session, error } = await db.from("coupon_carousels").select("*").eq("id", id).eq("status", "active").maybeSingle();
  if (error) throw error;
  if (!session || new Date(session.expires_at) <= new Date()) {
    if (callback?.id) await telegram(token, "answerCallbackQuery", { callback_query_id: callback.id, text: "Este carrossel expirou." });
    return json({ ok: true, ignored: "expired_session" });
  }
  const message = callback.message;
  const savedChat = String(session.chat_id || "");
  const incomingChatId = String(message?.chat?.id ?? "");
  const incomingUsername = String(message?.chat?.username || "");
  const savedUsername = savedChat.startsWith("@") ? savedChat.slice(1).toLowerCase() : "";
  const chatMatches = !!message && (
    incomingChatId === savedChat ||
    (!!savedUsername && incomingUsername.toLowerCase() === savedUsername)
  );
  if (!message || !chatMatches || Number(message.message_id) !== Number(session.message_id)) {
    if (callback?.id) await telegram(token, "answerCallbackQuery", { callback_query_id: callback.id, text: "Mensagem não reconhecida." });
    return json({ ok: true, ignored: "message_mismatch" });
  }
  const index = Number(rawIndex);
  if (!Number.isInteger(index) || index < 0 || index >= session.coupon_ids.length) {
    if (callback?.id) await telegram(token, "answerCallbackQuery", { callback_query_id: callback.id, text: "Cupom inválido." });
    return json({ ok: true, ignored: "invalid_index" });
  }
  const { data: coupons, error: couponError } = await db.from("coupons")
    .select("id,marketplace,coupon_code,discount_type,discount_value,min_purchase_amount,max_discount_amount,starts_at,expires_at,terms_text,status,verified_at,last_seen_at")
    .in("id", session.coupon_ids);
  if (couponError) throw couponError;
  const coupon = (coupons || []).find((c: any) => c.id === session.coupon_ids[index]);
  if (!validCoupon(coupon)) {
    await db.from("coupon_carousels").update({ status: "expired", updated_at: new Date().toISOString() }).eq("id", id);
    if (callback?.id) await telegram(token, "answerCallbackQuery", { callback_query_id: callback.id, text: "Este cupom não está mais disponível." });
    return json({ ok: true, ignored: "coupon_unavailable" });
  }
  await telegram(token, "editMessageText", {
    chat_id: session.chat_id, message_id: session.message_id,
    text: couponText(coupon, index, session.coupon_ids.length),
    reply_markup: keyboard(id, index, session.coupon_ids.length),
    disable_web_page_preview: true,
  });
  await db.from("coupon_carousels").update({ current_index: index, updated_at: new Date().toISOString() }).eq("id", id);
  if (callback?.id) await telegram(token, "answerCallbackQuery", { callback_query_id: callback.id });
  return json({ ok: true, action: "carousel_updated", index });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
  try {
    const db = adminClient();
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
    if (!token) return json({ error: "TELEGRAM_BOT_TOKEN não configurado." }, 503);

    const body = await req.json().catch(() => ({}));
    if (body?.callback_query) {
      const expected = await secret(db, "telegram_coupon_carousel_webhook");
      const supplied = req.headers.get("x-telegram-bot-api-secret-token") || "";
      if (!expected || supplied !== expected) return json({ error: "UNAUTHORIZED_WEBHOOK" }, 401);
      return await handleCallback(req, db, token, body);
    }

    const expectedCron = await secret(db, "coupon_publisher");
    const suppliedCron = req.headers.get("x-ofertix-cron-secret") || "";
    if (!expectedCron || suppliedCron !== expectedCron) return json({ error: "Não autorizado." }, 401);

    const action = body?.action;

    if (action === "repair_chat_id") {
      const carouselId = String(body?.carousel_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(carouselId)) return json({ error: "carousel_id inválido." }, 400);
      const { data: session, error: sessionError } = await db.from("coupon_carousels")
        .select("id,channel_id,chat_id,message_id,status").eq("id", carouselId).maybeSingle();
      if (sessionError) throw sessionError;
      if (!session) return json({ error: "Sessão não encontrada." }, 404);
      const { data: channel, error: channelError } = await db.from("channels")
        .select("identifier").eq("id", session.channel_id).maybeSingle();
      if (channelError) throw channelError;
      if (!channel?.identifier) return json({ error: "Grupo sem identificador Telegram." }, 409);
      const chat = await telegram(token, "getChat", { chat_id: channel.identifier });
      const numericChatId = String(chat.id);
      const { error: updateError } = await db.from("coupon_carousels")
        .update({ chat_id: numericChatId, updated_at: new Date().toISOString() }).eq("id", carouselId);
      if (updateError) throw updateError;
      return json({ ok: true, repaired: true, carousel_id: carouselId, message_id: session.message_id, chat_id_saved: numericChatId });
    }

    if (action === "configure_webhook") {
      const webhookSecret = await secret(db, "telegram_coupon_carousel_webhook");
      if (!webhookSecret) return json({ error: "Segredo do webhook não configurado." }, 503);
      const baseUrl = Deno.env.get("SUPABASE_URL");
      if (!baseUrl) return json({ error: "SUPABASE_URL não configurada." }, 503);
      const rootUrl = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
      const webhookUrl = rootUrl + "/functions/v1/coupon-telegram-carousel";
      const info = await telegram(token, "getWebhookInfo", {});
      if (info.url && info.url !== webhookUrl) {
        return json({ error: "O bot já possui outro webhook configurado; ele não será substituído.", current_webhook_url: info.url }, 409);
      }
      const configured = await telegram(token, "setWebhook", {
        url: webhookUrl,
        secret_token: webhookSecret,
        allowed_updates: ["callback_query"],
        drop_pending_updates: false
      });
      return json({ ok: true, webhook_configured: configured === true, webhook_url: webhookUrl, allowed_updates: ["callback_query"] });
    }

    if (action === "preview_auto") {
      const { data: channels, error: channelsError } = await db.from("channels")
        .select("id,name,type,identifier,active,auto_publish")
        .eq("active", true).eq("auto_publish", true).eq("type", "telegram")
        .not("identifier", "is", null).order("name");
      if (channelsError) throw channelsError;
      if (!channels?.length) return json({ error: "Nenhum grupo Telegram ativo para publicação automática." }, 409);

      const now = new Date();
      const { data: candidates, error: candidatesError } = await db.from("coupons")
        .select("id,marketplace,coupon_code,discount_type,discount_value,min_purchase_amount,max_discount_amount,starts_at,expires_at,terms_text,status,verified_at,last_seen_at")
        .eq("status", "active").not("verified_at", "is", null)
        .gte("last_seen_at", new Date(now.getTime() - 48 * 3600 * 1000).toISOString())
        .order("discount_value", { ascending: false }).order("expires_at", { ascending: true, nullsFirst: false })
        .limit(200);
      if (candidatesError) throw candidatesError;

      const eligible = (candidates || []).filter((c: any) => validCoupon(c, now));
      const { data: publicationRows, error: publicationError } = await db.from("coupon_publications")
        .select("coupon_id");
      if (publicationError) throw publicationError;
      const alreadyPublished = new Set((publicationRows || []).map((r: any) => r.coupon_id));
      const selected = eligible.filter((c: any) => !alreadyPublished.has(c.id)).slice(0, 10);
      if (selected.length < 2) {
        return json({
          ok: true, preview: true, insufficient_coupons: true,
          eligible_count: eligible.length, never_published_count: selected.length,
          required_minimum: 2, channels: channels.map((c: any) => c.name),
          message: "São necessários pelo menos 2 cupons válidos ainda não publicados em nenhum grupo."
        }, 200);
      }
      const ids = selected.map((c: any) => c.id);
      const cards = selected.map((c: any, i: number) => ({ coupon_id: c.id, text: couponText(c, i, selected.length) }));
      return json({
        ok: true, preview: true, mode: "shared_selection", count: selected.length,
        excluded_already_published: eligible.length - selected.length,
        coupon_ids: ids, cards,
        channels: channels.map((c: any) => ({ id: c.id, name: c.name, identifier: c.identifier, cards })),
        same_selection_for_all_channels: true,
        sends_messages: false, writes_database: false
      });
    }

    const channelId = String(body?.channel_id || "");
    const ids = Array.isArray(body?.coupon_ids) ? [...new Set(body.coupon_ids.map(String))] : [];
    if (!channelId || ids.length < 2 || ids.length > 10) {
      return json({ error: "Informe channel_id e de 2 a 10 coupon_ids." }, 400);
    }
    if (action === "publish" && channelId !== TARGET_CHANNEL_ID) {
      return json({ error: "Publicação de teste permitida somente no canal Ofertix Automotivo." }, 403);
    }
    if (action !== "preview" && action !== "publish") return json({ error: "Ação inválida. Use preview ou publish." }, 400);

    const { data: channel, error: channelError } = await db.from("channels")
      .select("id,name,type,identifier,active").eq("id", channelId).maybeSingle();
    if (channelError) throw channelError;
    if (!channel || !channel.active || channel.type !== "telegram" || !channel.identifier) {
      return json({ error: "Canal inexistente, inativo ou sem identificador Telegram." }, 409);
    }
    const { data: priorPublications, error: priorError } = await db.from("coupon_publications")
      .select("coupon_id,status").eq("channel_id", channelId).in("coupon_id", ids);
    if (priorError) throw priorError;
    if (priorPublications?.length) {
      return json({ error: "Um ou mais cupons já possuem registro de publicação neste grupo; não será enviado novamente.", already_registered_coupon_ids: priorPublications.map((r: any) => r.coupon_id) }, 409);
    }

    const { data: coupons, error: couponsError } = await db.from("coupons")
      .select("id,marketplace,coupon_code,discount_type,discount_value,min_purchase_amount,max_discount_amount,starts_at,expires_at,terms_text,status,verified_at,last_seen_at")
      .in("id", ids);
    if (couponsError) throw couponsError;
    if (!coupons || coupons.length !== ids.length) return json({ error: "Um ou mais cupons não foram encontrados." }, 404);
    const byId = new Map(coupons.map((c: any) => [c.id, c]));
    const ordered = ids.map((id: string) => byId.get(id));
    const invalid = ordered.filter((c: any) => !validCoupon(c));
    if (invalid.length) return json({ error: "Há cupons inativos, não verificados, expirados ou desatualizados.", invalid_coupon_ids: invalid.map((c: any) => c.id) }, 409);

    const previews = ordered.map((c: any, i: number) => ({ coupon_id: c.id, text: couponText(c, i, ordered.length) }));
    if (action === "preview") return json({ ok: true, preview: true, channel: channel.name, count: ordered.length, cards: previews });

    const { data: session, error: insertError } = await db.from("coupon_carousels").insert({
      channel_id: channelId, chat_id: String(channel.identifier), coupon_ids: ids, current_index: 0, status: "pending",
    }).select("id").single();
    if (insertError) throw insertError;
    try {
      const sent = await telegram(token, "sendMessage", {
        chat_id: channel.identifier, text: couponText(ordered[0], 0, ordered.length),
        reply_markup: keyboard(session.id, 0, ordered.length), disable_web_page_preview: true,
      });
      const publishedAt = new Date().toISOString();
      const numericChatId = sent.chat?.id != null ? String(sent.chat.id) : String(channel.identifier);
      const { error: updateError } = await db.from("coupon_carousels").update({
        chat_id: numericChatId, message_id: sent.message_id, status: "active", updated_at: publishedAt,
      }).eq("id", session.id);
      if (updateError) {
        console.error("Telegram message sent but carousel session update failed", { session_id: session.id, message_id: sent.message_id, error: updateError.message });
        return json({ ok: true, published: true, tracking_warning: "Mensagem enviada, mas não foi possível atualizar a sessão do carrossel.", message_id: sent.message_id, carousel_id: session.id });
      }

      const publicationRows = ordered.map((coupon: any) => ({
        coupon_id: coupon.id,
        channel_id: channelId,
        status: "published",
        attempts: 1,
        external_post_id: String(sent.message_id),
        published_at: publishedAt,
        error_message: null,
        next_retry_at: null,
        updated_at: publishedAt,
      }));
      const { error: publicationError } = await db.from("coupon_publications")
        .upsert(publicationRows, { onConflict: "coupon_id,channel_id" });
      if (publicationError) {
        console.error("Telegram carousel sent but publication tracking failed", { session_id: session.id, message_id: sent.message_id, error: publicationError.message });
        return json({ ok: true, published: true, tracking_warning: "Mensagem enviada, mas o registro dos cupons no histórico falhou. Não repita o envio.", message_id: sent.message_id, carousel_id: session.id, tracking_error: publicationError.message });
      }
      return json({ ok: true, published: true, tracking_saved: true, channel: channel.name, message_id: sent.message_id, carousel_id: session.id, count: ordered.length });
    } catch (error) {
      await db.from("coupon_carousels").update({ status: "failed", updated_at: new Date().toISOString() }).eq("id", session.id);
      throw error;
    }
  } catch (error) {
    console.error("coupon-telegram-carousel", error);
    return json({ error: error instanceof Error ? error.message : "INTERNAL_ERROR" }, 500);
  }
});
