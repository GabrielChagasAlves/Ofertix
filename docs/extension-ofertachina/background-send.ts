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
}

export async function sendCouponCaptures(opts: {
  supabaseUrl: string;
  anonKey: string;
  getAccessToken: () => Promise<string>;
  captures: Capture[];
  dryRun: boolean;
}): Promise<SendResult> {
  const res = await fetch(`${opts.supabaseUrl}/functions/v1/coupon-extension-import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: opts.anonKey,
      Authorization: `Bearer ${await opts.getAccessToken()}`,
    },
    body: JSON.stringify({ dry_run: opts.dryRun, captures: opts.captures }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) throw new Error(body?.error ?? "Sem permissão para importar cupons.");
  return body as SendResult;
}

/** Resumo estável do conteúdo capturado: evita reenviar a mesma captura sem mudanças. */
export async function digestOfCaptures(captures: Capture[]): Promise<string> {
  const codes = captures.flatMap((c) => {
    const items = (c.body as { items?: { code?: string }[] })?.items ?? [];
    return items.map((i) => String(i?.code ?? ""));
  }).sort();
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codes.join("|")));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
