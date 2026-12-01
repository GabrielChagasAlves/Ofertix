// Contrato entre o adaptador da fonte (HTML/JSON de terceiros) e o restante do pipeline.
// O adaptador só traduz o formato da fonte para RawCatalogCoupon; toda validação fica em prepare.ts.

export interface RawCatalogCoupon {
  /** Código digitável exatamente como aparece na fonte. */
  code?: string | null;
  /** Rótulo da loja na fonte ("Mercado Livre", "mercadolivre", ...). Se ausente, o cupom é ignorado. */
  marketplace?: string | null;
  title?: string | null;
  description?: string | null;
  /** Categoria/seção exibida na fonte ("Ferramentas"); nunca é aceita como código. */
  category?: string | null;
  /** Texto do desconto quando a fonte não separa tipo e valor ("20% OFF", "R$ 80 OFF"). */
  discountText?: string | null;
  discountType?: "percentage" | "fixed_amount" | null;
  discountValue?: number | string | null;
  minPurchase?: number | string | null;
  maxDiscount?: number | string | null;
  startsAt?: string | null;
  /** Validade como informada pela fonte (ISO, dd/mm/aaaa, "31 de dezembro de 2026"). */
  validUntil?: string | null;
  termsText?: string | null;
  sourceUrl?: string | null;
  /** true quando a fonte indica que o cupom depende de ativação individual na conta. */
  requiresActivation?: boolean | null;
  /** false quando a fonte marca o cupom como inativo. */
  isActive?: boolean | null;
  /** Usos restantes informados pela fonte; 0 = esgotado. null/ausente = sem limite informado. */
  remainingUses?: number | null;
  /** Moeda do desconto; só BRL é aceito. null/ausente = não informada. */
  currency?: string | null;
}

export type IgnoreReason =
  | "not_mercado_livre"
  | "missing_code"
  | "invalid_code"
  | "requires_activation"
  | "missing_discount"
  | "expired"
  | "invalid_source_url"
  | "duplicate_in_batch"
  | "inactive"
  | "exhausted"
  | "unsupported_currency";

/** Linha enviada à função SQL public.import_catalog_coupons (nomes iguais às colunas de public.coupons). */
export interface ImportRow {
  coupon_code: string;
  marketplace: "mercado_livre";
  discount_type: "percentage" | "fixed_amount";
  discount_value: number;
  min_purchase_amount: number | null;
  max_discount_amount: number | null;
  starts_at: string | null;
  /** null = a fonte não informou validade (nunca é inventada). */
  expires_at: string | null;
  source_url: string;
  source_name: string;
  terms_text: string | null;
  content_hash: string;
}

export interface PrepareContext {
  now: Date;
  sourceName: string;
  /** URL da página de origem; usada quando o cupom não traz uma própria. */
  sourceUrl: string;
}

export interface IgnoredSample {
  reason: IgnoreReason;
  code?: string;
  title?: string;
}

export interface PrepareResult {
  rows: ImportRow[];
  ignored: Record<IgnoreReason, number>;
  samples: IgnoredSample[];
}

export class SourceFormatUnknown extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceFormatUnknown";
  }
}
