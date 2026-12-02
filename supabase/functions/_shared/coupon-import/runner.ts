import { cleanCode, isMercadoLivre } from "./normalize.ts";
import { prepareBatch } from "./prepare.ts";
import type { IgnoreReason, ImportRow, RawCatalogCoupon } from "./types.ts";

export interface BatchResult {
  inserted: number;
  updated: number;
  unchanged: number;
  errors: { code: string; message: string }[];
}

export interface RunPatch {
  status: "succeeded" | "partial" | "failed";
  items_seen: number;
  coupons_inserted: number;
  coupons_updated: number;
  error_message: string | null;
  metadata: Record<string, unknown>;
}

/** Acesso ao banco, injetado para a rotina ser testável sem Supabase. */
export interface CouponStore {
  startRun(): Promise<string>;
  importBatch(rows: ImportRow[]): Promise<BatchResult>;
  expireByDate(): Promise<number>;
  disableMissing(runStartedAt: Date): Promise<number>;
  finishRun(runId: string, patch: RunPatch): Promise<void>;
  markSource(patch: { checked: true; success: boolean; error: string | null }): Promise<void>;
}

/** Resultado da leitura da fonte. complete=false: nem todas as páginas foram lidas. */
export interface FetchResult {
  items: RawCatalogCoupon[];
  complete: boolean;
  notes?: string[];
  meta?: Record<string, unknown>;
}

export interface RunnerDeps {
  fetchAndParse(): Promise<FetchResult>;
  store: CouponStore;
  now(): Date;
  sourceName: string;
  sourceUrl: string;
  dryRun?: boolean;
  /** Se true, uma leitura incompleta NÃO é gravada: a execução termina `partial` com `written:false`. */
  holdIncomplete?: boolean;
  chunkSize?: number;
}

export interface RunSummary {
  success: boolean;
  status: RunPatch["status"];
  dry_run: boolean;
  /** false quando nada foi gravado (dry run, falha ou captura incompleta retida). */
  written: boolean;
  items_seen: number;
  /** Itens cuja loja foi identificada como Mercado Livre (store.slug). */
  mercado_livre: number;
  /** Itens do Mercado Livre com código digitável válido. */
  with_valid_code: number;
  valid: number;
  inserted: number;
  updated: number;
  unchanged: number;
  expired: number;
  missing_disabled: number;
  ignored: Record<IgnoreReason, number>;
  errors: string[];
  /** Leitura da fonte: total informado, registros recebidos, páginas esperadas/lidas, notas. */
  source?: Record<string, unknown>;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Fluxo completo de uma execução. Regras de segurança dos dados existentes:
 *  - falha da fonte ou parser sem cupons: nada é alterado, nem "sumiço" nem expiração por ausência;
 *  - erro de banco em qualquer lote: não marca cupons como ausentes;
 *  - só expira por data (expires_at) e só marca ausentes depois de uma execução 100% limpa.
 */
export async function runImport(deps: RunnerDeps): Promise<RunSummary> {
  const startedAt = deps.now();
  const chunk = deps.chunkSize ?? 100;
  const dry = deps.dryRun === true;
  const base: RunSummary = {
    success: false, status: "failed", dry_run: dry, written: false, items_seen: 0, mercado_livre: 0, with_valid_code: 0, valid: 0, inserted: 0, updated: 0,
    unchanged: 0, expired: 0, missing_disabled: 0,
    ignored: {
      not_mercado_livre: 0, missing_code: 0, invalid_code: 0, requires_activation: 0, missing_discount: 0,
      expired: 0, invalid_source_url: 0, duplicate_in_batch: 0, inactive: 0, exhausted: 0, unsupported_currency: 0,
    },
    errors: [],
  };

  const runId = dry ? null : await deps.store.startRun();
  const finish = async (s: RunSummary, extra: Record<string, unknown> = {}) => {
    if (dry || !runId) return;
    await deps.store.finishRun(runId, {
      status: s.status,
      items_seen: s.items_seen,
      coupons_inserted: s.inserted,
      coupons_updated: s.updated,
      error_message: s.errors.length ? s.errors.slice(0, 5).join(" | ").slice(0, 1000) : null,
      metadata: {
        valid: s.valid, unchanged: s.unchanged, expired: s.expired, missing_disabled: s.missing_disabled,
        ignored: s.ignored, errors: s.errors.slice(0, 20), ...extra,
      },
    });
    await deps.store.markSource({ checked: true, success: s.status !== "failed", error: s.status === "failed" ? s.errors[0] ?? "Falha" : null });
  };

  // 1) Fonte: qualquer falha aqui deixa o banco intacto.
  let raws: RawCatalogCoupon[];
  let fetched: FetchResult;
  try {
    fetched = await deps.fetchAndParse();
    raws = fetched.items;
  } catch (e) {
    base.errors.push(errMsg(e));
    await finish(base, { stage: "source" });
    return base;
  }
  base.items_seen = raws.length;
  const sourceMeta = { complete: fetched.complete, fetch_notes: fetched.notes ?? [], ...(fetched.meta ?? {}) };
  base.source = sourceMeta;
  const mlRaws = raws.filter((r) => isMercadoLivre(r.marketplace));
  base.mercado_livre = mlRaws.length;
  base.with_valid_code = mlRaws.filter((r) => cleanCode(r.code) !== null).length;
  if (raws.length === 0) {
    base.errors.push("A fonte não retornou nenhum cupom (página vazia ou estrutura alterada). Nenhum dado foi alterado.");
    await finish(base, { stage: "parse", source: sourceMeta });
    return base;
  }

  // 2) Validação e normalização.
  const prepared = await prepareBatch(raws, { now: deps.now(), sourceName: deps.sourceName, sourceUrl: deps.sourceUrl });
  base.valid = prepared.rows.length;
  base.ignored = prepared.ignored;
  if (dry) {
    base.success = fetched.complete;
    base.status = fetched.complete ? "succeeded" : "partial";
    if (!fetched.complete) base.errors.push(...(fetched.notes ?? ["Leitura incompleta da fonte."]));
    return base;
  }

  // Captura incompleta retida: nada é gravado; o relatório mostra o que foi capturado e por quê está incompleto.
  if (!fetched.complete && deps.holdIncomplete) {
    base.status = "partial";
    base.success = false;
    base.errors.push(...(fetched.notes?.length ? fetched.notes : ["Leitura incompleta da fonte."]), "Captura incompleta não foi gravada (nenhum cupom importado).");
    await finish(base, { stage: "held_incomplete", written: false, source: sourceMeta });
    return base;
  }

  // Leitura incompleta: o que veio é gravado (idempotente), mas a ausência de um cupom não significa nada.
  if (!fetched.complete) base.errors.push(...(fetched.notes?.length ? fetched.notes : ["Leitura incompleta da fonte."]));

  // 3) Gravação em lotes; erros de um lote não impedem os seguintes.
  let dbFailures = 0;
  for (let i = 0; i < prepared.rows.length; i += chunk) {
    try {
      const r = await deps.store.importBatch(prepared.rows.slice(i, i + chunk));
      base.inserted += r.inserted;
      base.updated += r.updated;
      base.unchanged += r.unchanged;
      for (const e of r.errors) base.errors.push(`${e.code}: ${e.message}`);
    } catch (e) {
      dbFailures++;
      base.errors.push(`Erro ao salvar lote ${Math.floor(i / chunk) + 1}: ${errMsg(e)}`);
    }
  }

  // 4) Manutenção: expiração por data é independente da fonte; "ausentes" só após execução limpa.
  const clean = fetched.complete && dbFailures === 0 && base.errors.length === 0 && prepared.rows.length > 0;
  try {
    base.expired = await deps.store.expireByDate();
    if (clean) base.missing_disabled = await deps.store.disableMissing(startedAt);
  } catch (e) {
    base.errors.push(`Erro na manutenção de cupons: ${errMsg(e)}`);
  }

  const wrote = base.inserted + base.updated + base.unchanged;
  base.written = wrote > 0;
  base.status = base.errors.length === 0 ? "succeeded" : wrote > 0 ? "partial" : "failed";
  base.success = base.status !== "failed";
  await finish(base, { stage: "done", source: sourceMeta, samples_ignored: prepared.samples });
  return base;
}
