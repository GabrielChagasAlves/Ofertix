// Funções puras de normalização. Sem dependências de Deno/Node, para rodar nos dois ambientes.

export const stripAccents = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const plain = (s: string): string => stripAccents(s).toLowerCase();

/** Chave de comparação: igual à do índice coupons_source_market_code_uidx (upper + sem espaços). */
export const codeKey = (code: string): string => code.replace(/\s+/g, "").toUpperCase();

const CODE_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]{3,39}$/;
const CODE_STOPWORDS = new Set([
  "OFF", "CUPOM", "CUPONS", "CODIGO", "CODE", "ATIVAR", "ATIVADO", "APLICAR", "APLICADO", "COPIAR", "COPIADO",
  "COPIE", "RESGATAR", "USAR", "NOVO", "NOVOS", "HOJE", "AMANHA", "FRETE", "GRATIS", "DESCONTO", "VALIDO", "VENCE",
  "LIMITE", "MINIMA", "COMPRA", "TODOS", "PRODUTOS", "MERCADOLIVRE", "MERCADO", "LIVRE",
]);

/**
 * Devolve o código limpo (sem espaços/aspas) ou null se não parecer um código digitável.
 * Nunca converte descrição, categoria ou valores em código.
 */
export function cleanCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.replace(/^["'“”‘’`\s]+|["'“”‘’`.,;:\s]+$/g, "").replace(/\s+/g, "");
  if (!CODE_SHAPE.test(t)) return null;
  if (!/[A-Za-z]/.test(t)) return null; // número puro = valor, data ou ID
  if (/^ML[A-Z]?U?\d+$/i.test(t)) return null; // ID de anúncio/catálogo
  if (CODE_STOPWORDS.has(stripAccents(t).toUpperCase())) return null;
  return t;
}

export function isMercadoLivre(label: string | null | undefined): boolean {
  if (!label) return false;
  const n = plain(label).replace(/[^a-z0-9]/g, "");
  return n === "mercadolivre" || n === "meli" || n === "ml";
}

/** "1.299,90" -> 1299.9 ; "80" -> 80 ; "1.000" -> 1000 ; number passa direto. */
export function parseMoney(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null;
  let s = v.replace(/R\$|\s/g, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Número em formato brasileiro: 1.000 | 1.299,90 | 80 | 80,5 (nunca termina em ponto final de frase).
const NUM = String.raw`(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?`;

export function parseDiscountText(
  text: string | null | undefined,
): { type: "percentage" | "fixed_amount"; value: number } | null {
  if (!text) return null;
  const t = plain(text);
  const fixedOff = new RegExp(String.raw`r\$\s*(${NUM})\s*(?:de\s*)?off`).exec(t);
  const pctOff = /(\d{1,3}(?:[.,]\d+)?)\s*%\s*(?:de\s*)?off/.exec(t);
  const pctAny = /(\d{1,3}(?:[.,]\d+)?)\s*%/.exec(t);
  const fixedAny = new RegExp(String.raw`r\$\s*(${NUM})`).exec(t);
  const pick = pctOff ?? (fixedOff ? null : pctAny);
  if (pick) {
    const v = parseFloat(pick[1].replace(",", "."));
    return v > 0 && v <= 100 ? { type: "percentage", value: v } : null;
  }
  const fx = fixedOff ?? fixedAny;
  if (fx) {
    const v = parseMoney(fx[1]);
    return v !== null && v > 0 ? { type: "fixed_amount", value: v } : null;
  }
  return null;
}

export function parseMinPurchase(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = new RegExp(
    String.raw`(?:compras?\s*minima|valor\s*minimo|minimo\s*de|acima\s*de|a\s*partir\s*de)(?:\s*de)?\s*:?\s*r\$\s*(${NUM})`,
  ).exec(plain(text));
  return m ? parseMoney(m[1]) : null;
}

export function parseMaxDiscount(text: string | null | undefined): number | null {
  if (!text) return null;
  const t = plain(text);
  const m =
    new RegExp(String.raw`(?:limite|maximo|teto)(?:\s*de(?:\s*desconto)?)?\s*:?\s*r\$\s*(${NUM})`).exec(t) ??
    new RegExp(String.raw`ate\s*r\$\s*(${NUM})\s*(?:de\s*)?desconto`).exec(t);
  return m ? parseMoney(m[1]) : null;
}

const MONTHS: Record<string, number> = {
  janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
};

function validYmd(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Converte a data informada pela fonte em instante UTC (ISO). Datas sem ano ou ilegíveis viram null:
 * a validade nunca é inventada. Data sem horário vale até 23:59:59 (ou 00:00:00 se `startOfDay`)
 * no horário de Brasília (UTC-3, sem horário de verão desde 2019).
 */
export function parseSourceDate(raw: string | null | undefined, startOfDay = false): string | null {
  if (!raw) return null;
  const s = plain(raw).trim();
  const time = startOfDay ? "00:00:00" : "23:59:59";
  let y = 0, m = 0, d = 0;

  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[t\s](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)(z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
  if (iso) {
    y = +iso[1]; m = +iso[2]; d = +iso[3];
    if (!validYmd(y, m, d)) return null;
    if (iso[4]) {
      const hhmm = iso[4].length === 5 ? `${iso[4]}:00` : iso[4];
      const tz = iso[5] ? (iso[5].toLowerCase() === "z" ? "Z" : iso[5].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2")) : "-03:00";
      const dt = new Date(`${iso[1]}-${iso[2]}-${iso[3]}T${hhmm}${tz}`);
      return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
    }
  } else {
    const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    const named = /^(\d{1,2})\s*de\s*([a-z]+)\s*de\s*(\d{4})$/.exec(s);
    if (br) { d = +br[1]; m = +br[2]; y = +br[3]; }
    else if (named && named[2] in MONTHS) { d = +named[1]; m = MONTHS[named[2]]; y = +named[3]; }
    else return null; // sem ano ou formato desconhecido
    if (!validYmd(y, m, d)) return null;
  }
  const dt = new Date(`${y}-${pad(m)}-${pad(d)}T${time}-03:00`);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
