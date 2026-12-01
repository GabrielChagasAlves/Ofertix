export const USER_AGENT = "OfertixCouponBot/1.0 (+coleta periódica e leve de cupons públicos; consulta paginada, com intervalo entre páginas)";
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 2_000_000;

export class SourceFetchError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "SourceFetchError";
    this.status = status;
  }
}

/** Regras Disallow do grupo `User-agent: *` (suficiente para respeitar um robots.txt simples). */
export function robotsDisallows(robotsTxt: string, path: string): boolean {
  let applies = false;
  let sawAgent = false;
  const disallow: string[] = [];
  const allow: string[] = [];
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!sawAgent) applies = false;
      sawAgent = true;
      if (value === "*") applies = true;
    } else {
      sawAgent = false;
      if (!applies) continue;
      if (key === "disallow" && value) disallow.push(value);
      if (key === "allow" && value) allow.push(value);
    }
  }
  const longest = (rules: string[]) => rules.filter((r) => path.startsWith(r)).sort((a, b) => b.length - a.length)[0];
  const d = longest(disallow);
  if (!d) return false;
  const a = longest(allow);
  return !(a && a.length >= d.length);
}

async function fetchText(url: string, accept: string): Promise<{ status: number; type: string; body: string }> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: accept },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "follow",
  });
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) throw new SourceFetchError(`Resposta grande demais (${declared} bytes).`, res.status);
  const body = await res.text();
  if (body.length > MAX_BYTES) throw new SourceFetchError("Resposta grande demais.", res.status);
  return { status: res.status, type: res.headers.get("content-type") ?? "", body };
}

/** Confere o robots.txt do domínio uma única vez para os caminhos que serão consultados. */
export async function assertRobotsAllow(urls: string[]): Promise<void> {
  const origins = new Map<string, string[]>();
  for (const raw of urls) {
    const u = new URL(raw);
    origins.set(u.origin, [...(origins.get(u.origin) ?? []), u.pathname]);
  }
  for (const [origin, paths] of origins) {
    let robots;
    try {
      robots = await fetchText(`${origin}/robots.txt`, "text/plain");
    } catch {
      continue; // robots.txt inacessível não bloqueia; a consulta real falha sozinha se a fonte estiver fora.
    }
    if (robots.status !== 200) continue;
    for (const path of paths) {
      if (robotsDisallows(robots.body, path)) {
        throw new SourceFetchError(`O robots.txt de ${origin} não permite coletar ${path}.`, 403);
      }
    }
  }
}

/** Uma requisição GET de JSON. 429/403 e demais status fora de 2xx viram SourceFetchError (sem nova tentativa). */
export async function fetchJson(url: string): Promise<string> {
  let res;
  try {
    res = await fetchText(url, "application/json");
  } catch (e) {
    if (e instanceof SourceFetchError) throw e;
    const timeout = e instanceof DOMException && e.name === "TimeoutError";
    throw new SourceFetchError(timeout ? "Tempo esgotado ao consultar a fonte." : "Falha de conexão com a fonte.");
  }
  if (res.status === 429) throw new SourceFetchError("A fonte pediu para reduzir o ritmo de consultas (HTTP 429).", 429);
  if (res.status < 200 || res.status >= 300) {
    throw new SourceFetchError(`Resposta HTTP inesperada da fonte: ${res.status}.`, res.status);
  }
  if (res.type && !/json/i.test(res.type)) {
    throw new SourceFetchError(`A fonte não respondeu JSON (content-type: ${res.type}).`, res.status);
  }
  return res.body;
}
