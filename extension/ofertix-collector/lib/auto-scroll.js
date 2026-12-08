// Coleta automática: rola a PRÓPRIA página (como o usuário faria) para que o site carregue, por conta própria, as
// páginas de cupons que faltam. A extensão não faz nenhuma requisição à Ofertas da China: só observa as respostas.
// Puro e testável: tudo que toca o navegador entra por `deps`.
(function (root) {
  "use strict";

  /** Só faltam páginas? Então rolar ajuda. Qualquer outra divergência (total diferente, repetidos...) a rolagem não resolve. */
  const onlyMissing = (s) => !!s && s.issues.length > 0 && s.issues.every((m) => m.startsWith("Faltam os offsets"));

  /**
   * deps: {
   *   getSummary(): CaptureSummary,
   *   step(kind: "end" | "nudge" | "more"): void,     // ações de rolagem na página
   *   waitChange(ms): Promise<boolean>,                // true se chegou resposta nova dentro do prazo
   *   now(): number, shouldStop(): boolean,
   *   opts?: { firstWaitMs, stepWaitMs, idleLimit, maxMs }
   * }
   * Resultado: { outcome: "complete" | "no_response" | "idle" | "timeout" | "stopped" | "inconsistent", steps }
   */
  async function collectAll(deps) {
    const o = { firstWaitMs: 8000, stepWaitMs: 3500, idleLimit: 3, maxMs: 120000, ...(deps.opts || {}) };
    const t0 = deps.now();
    let steps = 0;
    let s = deps.getSummary();
    if (s.complete) return { outcome: "complete", steps };
    if (s.itemsCaptured === 0) {
      if (!(await deps.waitChange(o.firstWaitMs))) return { outcome: "no_response", steps };
    }
    let idle = 0;
    for (;;) {
      if (deps.shouldStop()) return { outcome: "stopped", steps };
      s = deps.getSummary();
      if (s.complete) return { outcome: "complete", steps };
      if (s.issues.length > 0 && !onlyMissing(s)) return { outcome: "inconsistent", steps };
      if (deps.now() - t0 > o.maxMs) return { outcome: "timeout", steps };
      deps.step(idle === 0 ? "end" : idle === 1 ? "nudge" : "more");
      steps++;
      const changed = await deps.waitChange(o.stepWaitMs);
      idle = changed ? 0 : idle + 1;
      if (idle >= o.idleLimit) {
        s = deps.getSummary();
        return { outcome: s.complete ? "complete" : "idle", steps };
      }
    }
  }

  const api = { collectAll, onlyMissing };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
