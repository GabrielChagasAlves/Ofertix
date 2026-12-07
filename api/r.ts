// Redirecionador público dos links publicados: /r/<código> → registra o clique → link de afiliado.
// Roda como Vercel Function; usa só a chave publicável do Supabase (a função register_click
// é security definer e só aceita códigos existentes).

const BOT_PATTERN =
  /bot|crawler|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|twitter|linkedin|embedly|skype|vkshare|pinterest|google-?inspectiontool|headless|curl|wget|python-requests|axios|node-fetch|go-http-client/i;

const FALLBACK_URL = "https://www.mercadolivre.com.br/";

function redirect(location: string) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      "Cache-Control": "no-store, max-age=0",
      "Referrer-Policy": "no-referrer-when-downgrade",
      "X-Robots-Tag": "noindex",
    },
  });
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const code = (url.searchParams.get("code") ?? url.pathname.split("/").pop() ?? "").trim();
  const site = url.origin;

  if (!/^[A-Za-z0-9]{6,16}$/.test(code)) return redirect(site);

  const supabaseUrl = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!supabaseUrl || !key) {
    console.error("click redirect: variáveis do Supabase ausentes");
    return redirect(FALLBACK_URL);
  }

  const userAgent = request.headers.get("user-agent") ?? "";
  const isBot = !userAgent || BOT_PATTERN.test(userAgent) || request.headers.get("purpose") === "prefetch";

  try {
    const response = await fetch(supabaseUrl.replace(/\/$/, "") + "/rest/v1/rpc/register_click", {
      method: "POST",
      headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_code: code,
        p_is_bot: isBot,
        p_country: request.headers.get("x-vercel-ip-country"),
      }),
      signal: AbortSignal.timeout(4000),
    });
    const target = response.ok ? await response.json() : null;
    if (typeof target === "string" && target.startsWith("https://")) return redirect(target);
    if (!response.ok) console.error("click redirect: register_click HTTP", response.status, await response.text());
  } catch (error) {
    console.error("click redirect:", error);
  }
  // Código desconhecido ou falha: leva para a home do site em vez de mostrar erro.
  return redirect(site);
}
