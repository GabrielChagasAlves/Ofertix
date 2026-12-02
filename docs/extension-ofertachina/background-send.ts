// Envio ao backend do Ofertix. `getAccessToken` deve usar a MESMA sessão (JWT do usuário Ofertix) que a
// extensão já usa para enviar produtos; nenhuma chave de serviço vai para o navegador.
import type { Capture } from "./capture-store";

export interface SendResult {
  success: boolean;
  status: string;
  dry_run: boolean;
  items_seen: number;
  mercado_livre: number;
  with_valid_code: number;
  valid: number;
  inserted: number;
  updated: number;
  unchanged: number;
  ignored: Record<string, number>;
  errors: string[];
  source?: Record<string, unknown>;
  skipped?: string;
  written?: boolean;
  /** Relatório da captura: complete/partial, quantidade, motivos e se ficou retida para validação. */
  capture?: {
    complete: boolean;
    state: "complete" | "partial";
    items_captured: number;
    total_reported: number | null;
    pages_expected: number | null;
    pages_fetched: number | null;
    reasons: string[];
    written: boolean;
    held_for_validation: boolean;
    allow_partial: boolean;
  };
}

export async function sendCouponCaptures(opts: {
  supabaseUrl: string;
  anonKey: string;
  getAccessToken: () => Promise<string>;
  captures: Capture[];
  dryRun: boolean;
  /** Só true após decisão explícita do usuário: sem isso, captura incompleta NÃO é gravada pelo servidor. */
  allowPartial?: boolean;
}): Promise<SendResult> {
  const res = await fetch(`${opts.supabaseUrl}/functions/v1/coupon-extension-import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: opts.anonKey,
      Authorization: `Bearer ${await opts.getAccessToken()}`,
    },
    body: JSON.stringify({ dry_run: opts.dryRun, allow_partial: opts.allowPartial === true, captures: opts.captures }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) throw new Error(body?.error ?? "Sem permissão para importar cupons.");
  return body as SendResult;
}

/** JSON canônico: chaves ordenadas em todos os níveis, para o digest não depender da ordem dos campos. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * Digest do CONTEÚDO completo capturado (todos os campos de cada cupom: código, desconto, validade, descrição,
 * condições, status, usos restantes, loja...), independente da ordem. Qualquer mudança gera outro digest,
 * então uma captura alterada é reenviada; uma idêntica não. Campos que a fonte atualiza sozinha a cada leitura
 * (se houver) só causam um reenvio extra, que é idempotente no servidor.
 */
export async function digestOfCaptures(captures: Capture[]): Promise<string> {
  const items = captures.flatMap((c) => {
    const list = (c.body as { items?: unknown[] })?.items;
    return Array.isArray(list) ? list : [];
  });
  const canon = items.map(stableStringify).sort();
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${canon.length}\n${canon.join("\n")}`));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
