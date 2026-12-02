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

  summary(): CaptureSummary {
    const caps = this.list();
    const first = asRec(caps[0]?.body);
    const total = typeof first.total === "number" ? first.total : null;
    const perPage = typeof first.per_page === "number" && first.per_page > 0 ? first.per_page : null;
    const pagesExpected = total !== null && perPage !== null ? Math.ceil(total / perPage) : null;
    const itemsCaptured = caps.reduce((n, c) => n + (Array.isArray(asRec(c.body).items) ? (asRec(c.body).items as unknown[]).length : 0), 0);
    const complete = total !== null && itemsCaptured === total && this.bySkip.size === pagesExpected;
    return { total, perPage, pagesExpected, pagesCaptured: this.bySkip.size, itemsCaptured, complete };
  }
}
