// Importa periodicamente cupons digitáveis do Mercado Livre publicados em um catálogo público
// (primeira fonte: Ofertas da China) para as tabelas de cupons do Ofertix.
//
// Segurança: roda só no backend, autenticado por x-ofertix-cron-secret (public.automation_secrets,
// nome "coupon_catalog_import"), como as demais rotinas. Nunca publica: cupons novos entram como
// pending_review. Não testa códigos no checkout do Mercado Livre.
import { createClient } from "npm:@supabase/supabase-js@2";
import { runImport } from "../_shared/coupon-import/runner.ts";
import type { BatchResult, CouponStore } from "../_shared/coupon-import/runner.ts";
import { assertRobotsAllow, fetchJson, SourceFetchError } from "../_shared/coupon-import/source.ts";
import { buildPageUrl, fetchOfertaChinaCatalog, intervalGuard } from "../_shared/coupon-import/ofertachina.ts";

const SOURCE_KEY = "ofertachina_mercado_livre";
const SECRET_NAME = "coupon_catalog_import";
// Endpoint JSON que a página /cupons consulta (aba Network do navegador). Configurado por variável de ambiente.
const API_URL = Deno.env.get("OFERTACHINA_COUPONS_API_URL") ?? "";
const PAGE_PARAM = Deno.env.get("OFERTACHINA_PAGE_PARAM") ?? "page";
const MIN_INTERVAL_MIN = Math.max(15, Number(Deno.env.get("COUPON_IMPORT_MIN_INTERVAL_MINUTES") ?? 120) || 120);
const PAGE_DELAY_MS = Math.max(1000, Number(Deno.env.get("COUPON_IMPORT_PAGE_DELAY_MS") ?? 2000) || 2000);
const MAX_PAGES = 20;

const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");

const json = (body: unknown, status = 200) => Response.json(body, { status });

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ success: false, error: "Use POST." }, 405);

  const { data: secretRow } = await supabase.from("automation_secrets").select("secret").eq("name", SECRET_NAME).maybeSingle();
  const supplied = req.headers.get("x-ofertix-cron-secret");
  if (!secretRow?.secret || !supplied || !safeEqual(supplied, secretRow.secret)) {
    return json({ success: false, error: "Não autorizado." }, 401);
  }

  const body = await req.json().catch(() => ({}));
  const dryRun = body?.dry_run === true;
  // Padrão conservador: nada é publicado sem aprovação. "active" só com decisão explícita.
  const defaultStatus = Deno.env.get("COUPON_IMPORT_DEFAULT_STATUS") === "active" ? "active" : "pending_review";

  const { data: source, error: sourceError } = await supabase
    .from("coupon_sources")
    .select("id,source_name,base_url,enabled,marketplace")
    .eq("source_key", SOURCE_KEY)
    .maybeSingle();
  if (sourceError || !source) {
    return json({ success: false, error: sourceError?.message ?? "Fonte de cupons não cadastrada. Aplique a migration 20261128120000." }, 500);
  }
  if (!source.enabled && !dryRun) {
    return json({ success: true, skipped: "source_disabled", message: "Fonte desabilitada em coupon_sources.enabled." });
  }

  // Respeita a fonte: não consulta de novo antes do intervalo mínimo (vale também após falhas).
  const guard = intervalGuard(
    (await supabase.from("coupon_sources").select("last_checked_at").eq("id", source.id).maybeSingle()).data?.last_checked_at,
    new Date(),
    MIN_INTERVAL_MIN,
  );
  if (guard.skip) {
    return json({ success: true, skipped: "min_interval", wait_minutes: guard.waitMinutes, message: `A fonte foi consultada há pouco; aguarde ${guard.waitMinutes} min.` });
  }

  const store: CouponStore = {
    async startRun() {
      const { data, error } = await supabase.from("coupon_collection_runs").insert({ source_id: source.id, status: "running" }).select("id").single();
      if (error || !data) throw new Error("Não foi possível registrar a execução: " + (error?.message ?? "sem retorno"));
      return data.id as string;
    },
    async importBatch(rows): Promise<BatchResult> {
      const { data, error } = await supabase.rpc("import_catalog_coupons", {
        p_source_id: source.id,
        p_items: rows,
        p_default_status: defaultStatus,
      });
      if (error) throw new Error(error.message);
      return data as BatchResult;
    },
    async expireByDate() {
      const { data, error } = await supabase.rpc("expire_catalog_coupons", { p_source_id: source.id });
      if (error) throw new Error(error.message);
      return Number(data ?? 0);
    },
    async disableMissing(runStartedAt) {
      const { data, error } = await supabase.rpc("disable_missing_catalog_coupons", {
        p_source_id: source.id,
        p_run_started_at: runStartedAt.toISOString(),
      });
      if (error) throw new Error(error.message);
      return Number(data ?? 0);
    },
    async finishRun(runId, patch) {
      const { error } = await supabase
        .from("coupon_collection_runs")
        .update({ ...patch, finished_at: new Date().toISOString() })
        .eq("id", runId);
      if (error) console.error("Falha ao fechar a execução de cupons:", error.message);
    },
    async markSource({ success, error }) {
      const now = new Date().toISOString();
      const { error: e } = await supabase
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
      fetchAndParse: async () => {
        if (!API_URL) throw new SourceFetchError("OFERTACHINA_COUPONS_API_URL não configurada (endpoint JSON da página de cupons).");
        buildPageUrl(API_URL, 1, PAGE_PARAM); // valida https
        await assertRobotsAllow([source.base_url, API_URL]);
        return await fetchOfertaChinaCatalog({
          fetchPage: (p) => fetchJson(buildPageUrl(API_URL, p, PAGE_PARAM)),
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          delayMs: PAGE_DELAY_MS,
          maxPages: MAX_PAGES,
        });
      },
    });
    return json({ success: summary.success, ...summary }, summary.status === "failed" ? 502 : 200);
  } catch (e) {
    return json({ success: false, error: e instanceof Error ? e.message : "Erro inesperado." }, 500);
  }
});
