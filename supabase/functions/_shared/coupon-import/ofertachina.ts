// Adaptador da Ofertas da China. A página /cupons é um app JavaScript que carrega os cupons de um endpoint
// JSON paginado; este módulo lê esse JSON (estrutura real: { items, total, page, per_page }) e o traduz para
// RawCatalogCoupon. Toda validação continua em prepare.ts. Nada é inferido: valores e validade seguem como a
// fonte retornou.
import { SourceFormatUnknown } from "./types.ts";
import type { RawCatalogCoupon } from "./types.ts";
import type { FetchResult } from "./runner.ts";

export interface CatalogPage {
  items: RawCatalogCoupon[];
  /** Quantidade de itens da página, antes de qualquer filtro. */
  rawCount: number;
  total: number;
  page: number;
  perPage: number;
}

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// Cupom que a própria descrição diz precisar ser ativado/resgatado na conta. A fonte não tem campo para isso.
const ACTIVATION_HINT =
  /\b(?:ative|ativar|ativa[cç][aã]o)\s+(?:o\s+|seu\s+)?cupom\b|\bresgat(?:e|ar)\b|\bcupom\s+individual\b|\bconta\s+selecionada\b|\bsomente\s+para\s+(?:usu[aá]rios|contas)\b/i;

function mapItem(it: unknown): RawCatalogCoupon | null {
  if (!obj(it)) return null;
  const store = obj(it.store) ? it.store : null;
  const type = it.discount_type === "percentage" ? "percentage" : it.discount_type === "fixed" ? "fixed_amount" : null;
  const description = str(it.description);
  return {
    code: str(it.code),
    // Identificação da loja só por store.slug; sem loja, o cupom é descartado como "não Mercado Livre".
    marketplace: store ? str(store.slug) : null,
    title: description,
    description,
    category: str(it.category),
    discountType: type,
    discountValue: num(it.discount_value),
    minPurchase: num(it.minimum_purchase_value),
    maxDiscount: num(it.max_discount_value),
    startsAt: str(it.starts_at),
    validUntil: str(it.expires_at),
    requiresActivation: description ? ACTIVATION_HINT.test(description) : false,
    isActive: typeof it.is_active === "boolean" ? it.is_active : null,
    remainingUses: num(it.remaining_uses),
    currency: str(it.discount_currency),
  };
}

/** Lê uma página do JSON. Estrutura inesperada falha de forma explícita (nunca devolve lista vazia "no escuro"). */
export function parseOfertaChinaPage(body: string): CatalogPage {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new SourceFormatUnknown("A resposta da Ofertas da China não é JSON válido (a estrutura da fonte pode ter mudado).");
  }
  if (!obj(data) || !Array.isArray(data.items)) {
    throw new SourceFormatUnknown("A resposta da Ofertas da China não tem a lista `items` esperada.");
  }
  const total = num(data.total);
  const page = num(data.page);
  const perPage = num(data.per_page);
  if (total === null || page === null || perPage === null || total < 0 || page < 1 || perPage < 1) {
    throw new SourceFormatUnknown("A resposta da Ofertas da China não traz `total`, `page` e `per_page` válidos.");
  }
  const items = data.items.map(mapItem).filter((x): x is RawCatalogCoupon => x !== null);
  return { items, rawCount: data.items.length, total, page, perPage };
}

/** Compatibilidade: traduz uma única página. */
export function parseOfertaChinaCatalog(body: string, _contentType = "application/json"): RawCatalogCoupon[] {
  return parseOfertaChinaPage(body).items;
}

export interface PaginationDeps {
  /** Busca a página N (1-based) e devolve o corpo da resposta. Deve lançar em erro HTTP/rede. */
  fetchPage(page: number): Promise<string>;
  sleep(ms: number): Promise<void>;
  /** Intervalo entre páginas. */
  delayMs: number;
  /** Teto de páginas por execução (proteção contra total absurdo). */
  maxPages: number;
  /** `limit` usado nas URLs (registros por página). A fonte precisa devolver o mesmo `per_page`, senão o offset pularia registros. */
  limit: number;
}

/**
 * Lê todas as páginas: a primeira informa `total` e `per_page`, e o número de páginas sai daí
 * (ex.: 176 cupons / 50 por página = 4 páginas). A primeira página nunca é tratada como o catálogo inteiro.
 * Falha na primeira página lança; falha depois dela devolve complete=false com o que já foi lido.
 */
export async function fetchOfertaChinaCatalog(deps: PaginationDeps): Promise<FetchResult> {
  const first = parseOfertaChinaPage(await deps.fetchPage(1));
  if (first.page !== 1) throw new SourceFormatUnknown(`Pedida a página 1, a fonte devolveu a página ${first.page}.`);
  // Paginação por offset: skip = (página - 1) * limit. Se a fonte limitar o tamanho da página abaixo do `limit`
  // pedido, os offsets seguintes pulariam registros; nesse caso a coleta é recusada em vez de ficar "completa" por engano.
  if (first.perPage !== deps.limit) {
    throw new SourceFormatUnknown(`Pedido limit=${deps.limit}, a fonte devolveu per_page=${first.perPage}; a paginação por skip ficaria inconsistente.`);
  }
  const items = [...first.items];
  const notes: string[] = [];
  let received = first.rawCount;
  let fetched = 1;
  const pages = Math.ceil(first.total / first.perPage);
  const last = Math.min(pages, deps.maxPages);
  if (pages > deps.maxPages) {
    notes.push(`A fonte tem ${pages} páginas; o limite por execução é ${deps.maxPages}. Leitura incompleta.`);
  }

  for (let p = 2; p <= last; p++) {
    await deps.sleep(deps.delayMs);
    try {
      const page = parseOfertaChinaPage(await deps.fetchPage(p));
      if (page.page !== p) throw new SourceFormatUnknown(`Pedida a página ${p}, a fonte devolveu a página ${page.page}.`);
      if (page.perPage !== first.perPage || page.total !== first.total) {
        throw new SourceFormatUnknown(`A página ${p} informou total=${page.total} e per_page=${page.perPage}, diferente da página 1 (${first.total}/${first.perPage}).`);
      }
      if (page.rawCount === 0) {
        notes.push(`A página ${p} veio vazia, mas o total informado era ${first.total}.`);
        break;
      }
      items.push(...page.items);
      received += page.rawCount;
      fetched++;
    } catch (e) {
      notes.push(`Falha ao ler a página ${p} de ${pages}: ${e instanceof Error ? e.message : String(e)}`);
      break;
    }
  }

  if (notes.length === 0 && received < first.total) {
    notes.push(`Foram lidos ${received} de ${first.total} cupons informados pela fonte.`);
  }
  return {
    items,
    complete: notes.length === 0,
    notes,
    meta: { total_reported: first.total, per_page: first.perPage, pages_expected: pages, pages_fetched: fetched, items_received: received },
  };
}

/** Registros por página (`limit`) da URL configurada. Obrigatório e inteiro positivo: a paginação depende dele. */
export function pageLimit(apiUrl: string): number {
  const raw = new URL(apiUrl).searchParams.get("limit");
  const limit = raw !== null && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(limit) || limit < 1) throw new Error("OFERTACHINA_COUPONS_API_URL deve conter limit=<inteiro positivo>.");
  return limit;
}

/**
 * Monta a URL de uma página. A API pagina por offset: skip = (page - 1) * limit (página 1 = skip 0, página 2 = skip 50...).
 * Só `skip` é alterado; status, store_id, has_code, sort_by, sort_order e limit da URL configurada são preservados.
 */
export function buildPageUrl(apiUrl: string, page: number): string {
  if (!Number.isInteger(page) || page < 1) throw new Error("A página deve ser um inteiro maior ou igual a 1.");
  const u = new URL(apiUrl);
  if (u.protocol !== "https:") throw new Error("OFERTACHINA_COUPONS_API_URL deve usar https.");
  const limit = pageLimit(apiUrl);
  u.searchParams.set("skip", String((page - 1) * limit));
  return u.toString();
}

/** Intervalo mínimo entre consultas à fonte (inclui tentativas que falharam). */
export function intervalGuard(lastCheckedAt: string | null | undefined, now: Date, minMinutes: number): { skip: boolean; waitMinutes: number } {
  if (!lastCheckedAt) return { skip: false, waitMinutes: 0 };
  const last = new Date(lastCheckedAt).getTime();
  if (Number.isNaN(last)) return { skip: false, waitMinutes: 0 };
  const waitMs = last + minMinutes * 60_000 - now.getTime();
  return waitMs > 0 ? { skip: true, waitMinutes: Math.ceil(waitMs / 60_000) } : { skip: false, waitMinutes: 0 };
}
