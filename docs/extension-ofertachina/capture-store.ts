// Acumula as páginas capturadas. Trocar de consulta (outros filtros) reinicia a captura, para nunca misturar
// catálogos diferentes. Sem dependência de chrome.* (testável em Node).
export interface Capture {
  url: string;
  body: unknown;
}

export interface CaptureSummary {
  total: number | null;
  perPage: number | null;
  pagesExpected: number | null;
  pagesCaptured: number;
  itemsCaptured: number;
  complete: boolean;
  /** Motivos pelos quais a captura não está completa/consistente (vazio quando completa). */
  issues: string[];
}

const asRec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

const signatureOf = (url: URL) =>
  [...url.searchParams.entries()].filter(([k]) => k !== "skip").map(([k, v]) => `${k}=${v}`).sort().join("&");

export class CaptureStore {
  private signature: string | null = null;
  private bySkip = new Map<number, Capture>();

  add(capture: Capture): void {
    let u: URL;
    try {
      u = new URL(capture.url);
    } catch {
      return;
    }
    const body = asRec(capture.body);
    if (!Array.isArray(body.items)) return;
    const sig = signatureOf(u);
    if (this.signature !== null && this.signature !== sig) this.bySkip.clear(); // nova consulta: recomeça
    this.signature = sig;
    const skip = Number(u.searchParams.get("skip") ?? 0);
    if (!Number.isInteger(skip) || skip < 0) return;
    this.bySkip.set(skip, capture);
  }

  list(): Capture[] {
    return [...this.bySkip.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
  }

  clear(): void {
    this.signature = null;
    this.bySkip.clear();
  }

  /**
   * Mesma regra do servidor (`assembleCapturedPages`): completa = todos os offsets esperados (0, per_page, 2*per_page...)
   * presentes, cada um com a quantidade esperada de itens, e `total`/`per_page` iguais em todas as páginas.
   */
  summary(): CaptureSummary {
    const entries = [...this.bySkip.entries()].sort((a, b) => a[0] - b[0]);
    const first = asRec(entries[0]?.[1].body);
    const total = typeof first.total === "number" && first.total >= 0 ? first.total : null;
    const perPage = typeof first.per_page === "number" && first.per_page > 0 ? first.per_page : null;
    const pagesExpected = total !== null && perPage !== null ? Math.ceil(total / perPage) : null;
    const itemCount = (c: Capture) => (Array.isArray(asRec(c.body).items) ? (asRec(c.body).items as unknown[]).length : 0);
    const itemsCaptured = entries.reduce((n, [, c]) => n + itemCount(c), 0);
    const issues: string[] = [];
    if (total === null || perPage === null) {
      issues.push("A captura não informa total e per_page válidos.");
    } else {
      for (const [skip, c] of entries) {
        const b = asRec(c.body);
        if (b.total !== total) issues.push(`skip=${skip}: total diferente (${String(b.total)} em vez de ${total}).`);
        if (b.per_page !== perPage) issues.push(`skip=${skip}: per_page diferente (${String(b.per_page)} em vez de ${perPage}).`);
        if (skip % perPage !== 0 || skip >= Math.max(total, 1)) {
          issues.push(`skip=${skip} não é um offset esperado (múltiplo de ${perPage} abaixo de ${total}).`);
          continue;
        }
        const expected = Math.min(perPage, total - skip);
        if (itemCount(c) !== expected) issues.push(`skip=${skip}: ${itemCount(c)} itens em vez de ${expected}.`);
      }
      const have = new Set(entries.map(([k]) => k));
      const missing: number[] = [];
      for (let p = 0; p < (pagesExpected ?? 0); p++) if (!have.has(p * perPage)) missing.push(p * perPage);
      if (missing.length) issues.push(`Faltam os offsets skip=${missing.join(", ")} (${missing.length} de ${pagesExpected} páginas).`);
    }
    return { total, perPage, pagesExpected, pagesCaptured: this.bySkip.size, itemsCaptured, complete: issues.length === 0 && entries.length > 0, issues };
  }
}
