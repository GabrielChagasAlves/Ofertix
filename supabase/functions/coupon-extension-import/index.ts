// Recebe do Ofertix Collector (extensão Chrome) as respostas JSON que a própria página da Ofertas da China
// consultou e importa os cupons digitáveis do Mercado Livre como `pending_review`.
//
// Segurança:
//  - verify_jwt = true E permissão `coupons.import` conferida com public.has_ofertix_permission, no nome do
//    usuário logado (admin só com MFA/aal2; outros perfis só se a permissão for concedida a eles);
//  - o servidor NÃO confia na extensão: reprocessa o JSON bruto com o mesmo parser e as mesmas validações;
//  - nunca ativa nem publica cupons, não cria fila de publicação e NUNCA desativa cupons por ausência
//    (uma captura da tela é sempre uma visão parcial); só expira o que já passou da validade informada;
//  - sem consulta à fonte: não há requisição do servidor ao site da Ofertas da China.
import { createClient } from "npm:@supabase/supabase-js@2";
import { runImport } from "../_shared/coupon-import/runner.ts";
import type { BatchResult, CouponStore } from "../_shared/coupon-import/runner.ts";
import { assembleCapturedPages } from "../_shared/coupon-import/ofertachina.ts";

const SOURCE_KEY = "ofertachina_mercado_livre";
const PERMISSION = "coupons.import";
const MAX_BODY_BYTES = 3_000_000;
// A rotina nunca ativa nem publica: todo cupom importado fica em revisão. Não há configuração para mudar isso.
const DEFAULT_STATUS = "pending_review";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "Use POST." }, 405);

  // 1) Quem chama: usuário logado com a permissão de importar cupons.
  const authorization = req.headers.get("authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authorization)) return json({ success: false, error: "Não autorizado." }, 401);
  const asUser = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY") ?? "", {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: allowed, error: permError } = await asUser.rpc("has_ofertix_permission", { permission_key: PERMISSION });
  if (permError) return json({ success: false, error: "Não autorizado." }, 401);
  if (allowed !== true) return json({ success: false, error: `Sem permissão (${PERMISSION}).` }, 403);

  // 2) Corpo: { dry_run?: boolean, captures: [{ url, body }] }
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return json({ success: false, error: "Corpo grande demais." }, 413);
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json({ success: false, error: "Corpo grande demais." }, 413);
  let payload: { dry_run?: unknown; allow_partial?: unknown; captures?: unknown };
  try {
    payload = JSON.parse(raw);
  } catch {
    return json({ success: false, error: "JSON inválido." }, 400);
  }
  const dryRun = payload?.dry_run === true;
  // Captura incompleta só é gravada se o usuário pedir explicitamente (allow_partial). Sem isso, nada é gravado.
  const allowPartial = payload?.allow_partial === true;
  const captures = Array.isArray(payload?.captures) ? payload.captures : [];
  if (captures.length === 0) return json({ success: false, error: "Envie `captures` com ao menos uma página capturada." }, 400);

  // 3) Fonte cadastrada; a importação real só roda com a fonte habilitada (o dry run, não).
  const { data: source, error: sourceError } = await admin
    .from("coupon_sources")
    .select("id,source_name,base_url,enabled")
    .eq("source_key", SOURCE_KEY)
    .maybeSingle();
  if (sourceError || !source) {
    return json({ success: false, error: sourceError?.message ?? "Fonte de cupons não cadastrada. Aplique a migration 20261128120000." }, 500);
  }
  if (!source.enabled && !dryRun) {
    return json({ success: true, skipped: "source_disabled", message: "Fonte desabilitada em coupon_sources.enabled. Use dry_run para pré-visualizar." });
  }

  const store: CouponStore = {
    async startRun() {
      const { data, error } = await admin.from("coupon_collection_runs").insert({ source_id: source.id, status: "running" }).select("id").single();
      if (error || !data) throw new Error("Não foi possível registrar a execução: " + (error?.message ?? "sem retorno"));
      return data.id as string;
    },
    async importBatch(rows): Promise<BatchResult> {
      const { data, error } = await admin.rpc("import_catalog_coupons", {
        p_source_id: source.id,
        p_items: rows,
        p_default_status: DEFAULT_STATUS,
      });
      if (error) throw new Error(error.message);
      return data as BatchResult;
    },
    async expireByDate() {
      const { data, error } = await admin.rpc("expire_catalog_coupons", { p_source_id: source.id });
      if (error) throw new Error(error.message);
      return Number(data ?? 0);
    },
    // Captura da tela = visão parcial: ausência de um cupom nela não prova que ele saiu da fonte.
    async disableMissing() {
      return 0;
    },
    async finishRun(runId, patch) {
      const { error } = await admin
        .from("coupon_collection_runs")
        .update({ ...patch, finished_at: new Date().toISOString() })
        .eq("id", runId);
      if (error) console.error("Falha ao fechar a execução de cupons:", error.message);
    },
    async markSource({ success, error }) {
      const now = new Date().toISOString();
      const { error: e } = await admin
        .from("coupon_sources")
        .update({ last_checked_at: now, ...(success ? { last_success_at: now } : {}), last_error: error, updated_at: now })
        .eq("id", source.id);
      if (e) console.error("Falha ao atualizar a fonte de cupons:", e.message);
    },
  };

  try {
    const summary = await runImport({
      store,
      now: () => new Date(),
      sourceName: source.source_name,
      sourceUrl: source.base_url,
      dryRun,
      holdIncomplete: !allowPartial,
      fetchAndParse: async () => assembleCapturedPages(captures),
    });
    const src = (summary.source ?? {}) as Record<string, unknown>;
    // Relatório explícito: captura completa ou parcial, quantidade capturada e motivo da incompletude.
    const capture = {
      complete: src.complete === true,
      state: src.complete === true ? "complete" : "partial",
      items_captured: summary.items_seen,
      total_reported: src.total_reported ?? null,
      pages_expected: src.pages_expected ?? null,
      pages_fetched: src.pages_fetched ?? null,
      reasons: src.complete === true ? [] : (src.fetch_notes as unknown[] | undefined) ?? [],
      written: summary.written,
      held_for_validation: src.complete !== true && !summary.written && !dryRun,
      allow_partial: allowPartial,
    };
    return json({ success: summary.success, ...summary, capture }, summary.status === "failed" ? 422 : 200);
  } catch (e) {
    return json({ success: false, error: e instanceof Error ? e.message : "Erro inesperado." }, 500);
  }
});
