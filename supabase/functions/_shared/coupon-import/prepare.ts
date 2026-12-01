import {
  cleanCode,
  codeKey,
  isMercadoLivre,
  parseDiscountText,
  parseMaxDiscount,
  parseMinPurchase,
  parseMoney,
  parseSourceDate,
  sha256Hex,
  stripAccents,
} from "./normalize.ts";
import type { IgnoredSample, IgnoreReason, ImportRow, PrepareContext, PrepareResult, RawCatalogCoupon } from "./types.ts";

const emptyCounters = (): Record<IgnoreReason, number> => ({
  not_mercado_livre: 0,
  missing_code: 0,
  invalid_code: 0,
  requires_activation: 0,
  missing_discount: 0,
  expired: 0,
  invalid_source_url: 0,
  duplicate_in_batch: 0,
  inactive: 0,
  exhausted: 0,
  unsupported_currency: 0,
});

const MAX_SAMPLES = 20;
const alnum = (s: string) => stripAccents(s).toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Hash dos campos que, se mudarem, significam que o cupom foi atualizado pela fonte. */
const hashRow = (r: Omit<ImportRow, "content_hash">): Promise<string> =>
  sha256Hex(
    JSON.stringify([
      codeKey(r.coupon_code), r.discount_type, r.discount_value, r.min_purchase_amount,
      r.max_discount_amount, r.starts_at, r.expires_at, r.terms_text, r.source_url,
    ]),
  );
const isHttps = (u: string | null | undefined): u is string => !!u && /^https:\/\//i.test(u);
const positiveOrNull = (n: number | null) => (n !== null && n > 0 ? n : null);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/**
 * Valida e normaliza os cupons lidos da fonte. Só passam cupons do Mercado Livre com código
 * digitável, desconto numérico e que não dependam de ativação individual. A validade desconhecida
 * continua desconhecida (expires_at = null).
 */
export async function prepareBatch(raws: RawCatalogCoupon[], ctx: PrepareContext): Promise<PrepareResult> {
  const ignored = emptyCounters();
  const samples: IgnoredSample[] = [];
  const byKey = new Map<string, ImportRow>();

  const skip = (reason: IgnoreReason, raw: RawCatalogCoupon) => {
    ignored[reason]++;
    if (samples.length < MAX_SAMPLES) {
      samples.push({ reason, code: raw.code ?? undefined, title: raw.title ? clip(raw.title, 80) : undefined });
    }
  };

  for (const raw of raws) {
    if (!isMercadoLivre(raw.marketplace)) { skip("not_mercado_livre", raw); continue; }
    if (raw.requiresActivation === true) { skip("requires_activation", raw); continue; }
    if (raw.isActive === false) { skip("inactive", raw); continue; }
    if (typeof raw.remainingUses === "number" && raw.remainingUses <= 0) { skip("exhausted", raw); continue; }
    if (raw.currency && raw.currency.trim().toUpperCase() !== "BRL") { skip("unsupported_currency", raw); continue; }
    if (!raw.code || !raw.code.trim()) { skip("missing_code", raw); continue; }
    const code = cleanCode(raw.code);
    if (!code) { skip("invalid_code", raw); continue; }
    // Palavra que só repete o nome/descrição/categoria do cupom não é código (ex.: "Ferramentas").
    if ([raw.title, raw.description, raw.category].some((t) => t && alnum(t) === alnum(code))) {
      skip("invalid_code", raw);
      continue;
    }

    const text = [raw.discountText, raw.title, raw.description, raw.termsText].filter(Boolean).join(" ");

    let discountType = raw.discountType ?? null;
    let discountValue = parseMoney(raw.discountValue);
    if (!discountType || discountValue === null || discountValue <= 0) {
      const parsed = parseDiscountText(raw.discountText) ?? parseDiscountText(raw.title) ?? parseDiscountText(raw.description);
      discountType = parsed?.type ?? null;
      discountValue = parsed?.value ?? null;
    }
    if (!discountType || discountValue === null || discountValue <= 0) { skip("missing_discount", raw); continue; }

    const sourceUrl = raw.sourceUrl ? raw.sourceUrl : ctx.sourceUrl;
    if (!isHttps(sourceUrl)) { skip("invalid_source_url", raw); continue; }

    const expiresAt = parseSourceDate(raw.validUntil);
    if (expiresAt && new Date(expiresAt).getTime() <= ctx.now.getTime()) { skip("expired", raw); continue; }
    let startsAt = parseSourceDate(raw.startsAt, true);
    if (startsAt && expiresAt && new Date(startsAt).getTime() >= new Date(expiresAt).getTime()) startsAt = null;

    // Preserva o que a fonte informou: se a validade não pôde ser interpretada, o texto original segue nos termos.
    const termsParts = [raw.description, raw.termsText];
    if (raw.validUntil && !expiresAt) termsParts.push(`Validade informada pela fonte: ${raw.validUntil}`);
    const terms = [...new Set(termsParts.map((p) => p?.trim()).filter((p): p is string => !!p))].join("\n");

    const row: Omit<ImportRow, "content_hash"> = {
      coupon_code: code,
      marketplace: "mercado_livre",
      discount_type: discountType,
      discount_value: discountValue,
      // 0 na fonte significa "sem compra mínima": não há condição a registrar.
      min_purchase_amount: positiveOrNull(parseMoney(raw.minPurchase) ?? parseMinPurchase(text)),
      max_discount_amount: parseMoney(raw.maxDiscount) ?? parseMaxDiscount(text),
      starts_at: startsAt,
      expires_at: expiresAt,
      source_url: sourceUrl,
      source_name: ctx.sourceName,
      terms_text: terms ? clip(terms, 2000) : null,
    };
    const content_hash = await hashRow(row);
    const full: ImportRow = { ...row, content_hash };

    const key = codeKey(code);
    const prev = byKey.get(key);
    if (prev) {
      // Mesmo código listado duas vezes: mantém uma linha, completando campos que faltavam.
      skip("duplicate_in_batch", raw);
      const merged: ImportRow = {
        ...prev,
        min_purchase_amount: prev.min_purchase_amount ?? full.min_purchase_amount,
        max_discount_amount: prev.max_discount_amount ?? full.max_discount_amount,
        starts_at: prev.starts_at ?? full.starts_at,
        expires_at: prev.expires_at ?? full.expires_at,
        terms_text: prev.terms_text ?? full.terms_text,
      };
      byKey.set(key, { ...merged, content_hash: await hashRow(merged) });
      continue;
    }
    byKey.set(key, full);
  }

  return { rows: [...byKey.values()], ignored, samples };
}
