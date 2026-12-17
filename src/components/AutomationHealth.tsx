import { useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, CalendarClock, Timer } from "lucide-react";
import "./AutomationHealth.css";

type Bucket = { label: string; total: number; success: number; errors: number };
type Props = {
  loading: boolean; loadingCrons: boolean; periodLabel: string;
  successRate: number; succeeded: number; failures: number; warnings: number; total: number;
  averageDurationText: string; durationCount: number; activeCrons: number; totalCrons: number;
  buckets: Bucket[]; chartMax: number;
};

function useCountUp(target: number, ms = 900) {
  const [value, setValue] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { setValue(target); return; }
    const start = performance.now(); const origin = from.current; let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - p, 3);
      setValue(Math.round(origin + (target - origin) * eased));
      if (p < 1) raf = requestAnimationFrame(tick); else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

function Stat({ icon, label, value, suffix = "", hint, tone }: { icon: React.ReactNode; label: string; value: number; suffix?: string; hint: string; tone: "green" | "cyan" | "violet" | "red" }) {
  const shown = useCountUp(value);
  return <article className={"ht-stat ht-" + tone}>
    <span className="ht-stat-icon">{icon}</span>
    <span className="ht-stat-label">{label}</span>
    <strong className="ht-stat-value">{shown}<em>{suffix}</em></strong>
    <small>{hint}</small>
  </article>;
}

export function AutomationHealth(p: Props) {
  const rate = useCountUp(p.successRate);
  const circumference = 2 * Math.PI * 54;
  const pct = (n: number) => (p.total ? n / p.total : 0);
  const okLen = circumference * pct(p.succeeded);
  const failLen = circumference * pct(p.failures);
  const warnLen = circumference * pct(p.warnings);
  const durationNumber = parseFloat(p.averageDurationText) || 0;
  const durationUnit = p.averageDurationText.replace(/^[\d.,]+\s*/, "");
  const loadingDash = p.loading ? "…" : null;

  return <section className="ht-panel" aria-label="Saúde das automações">
    <div className="ht-grid-bg" aria-hidden="true" />
    <header className="ht-head">
      <div>
        <span className="ht-eyebrow"><i className="ht-live" /> VISÃO OPERACIONAL · AO VIVO</span>
        <h2>Saúde das automações</h2>
        <p>Volume, estabilidade e duração das rotinas no período selecionado.</p>
      </div>
      <span className="ht-period">{p.periodLabel}</span>
    </header>

    <div className="ht-top">
      <div className="ht-gauge-card">
        <svg viewBox="0 0 140 140" className="ht-gauge" role="img" aria-label={`Taxa de sucesso ${p.successRate}%`}>
          <defs>
            <linearGradient id="ht-g-ok" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="var(--of-accent, #20d477)" /><stop offset="1" stopColor="#22d3ee" /></linearGradient>
          </defs>
          <circle cx="70" cy="70" r="54" className="ht-ring-bg" />
          {p.total > 0 && <>
            <circle cx="70" cy="70" r="54" className="ht-ring ht-ring-ok" strokeDasharray={`${okLen} ${circumference}`} strokeDashoffset="0" />
            <circle cx="70" cy="70" r="54" className="ht-ring ht-ring-fail" strokeDasharray={`${failLen} ${circumference}`} strokeDashoffset={-okLen} />
            <circle cx="70" cy="70" r="54" className="ht-ring ht-ring-warn" strokeDasharray={`${warnLen} ${circumference}`} strokeDashoffset={-(okLen + failLen)} />
          </>}
          <circle cx="70" cy="70" r="40" className="ht-ring-sweep" />
        </svg>
        <div className="ht-gauge-center"><strong>{loadingDash ?? rate + "%"}</strong><small>taxa de sucesso</small></div>
        <ul className="ht-legend">
          <li><i className="ok" /><b>{p.succeeded}</b> Concluídas</li>
          <li><i className="fail" /><b>{p.failures}</b> Falhas</li>
          <li><i className="warn" /><b>{p.warnings}</b> Ressalvas</li>
        </ul>
      </div>

      <div className="ht-stats">
        <Stat tone="cyan" icon={<Timer size={18} />} label="Duração média" value={durationNumber} suffix={" " + durationUnit} hint={`Baseado em ${p.durationCount} execuções`} />
        <Stat tone="green" icon={<CalendarClock size={18} />} label="Agendamentos ativos" value={p.activeCrons} suffix={` / ${p.totalCrons}`} hint={`${p.totalCrons - p.activeCrons} pausados ou inativos`} />
        <Stat tone="violet" icon={<Activity size={18} />} label="Execuções no período" value={p.total} hint="Total registrado" />
        <Stat tone="red" icon={<AlertTriangle size={18} />} label="Falhas" value={p.failures} hint="Execuções com erro no período" />
      </div>
    </div>

    <div className="ht-chart-card">
      <div className="ht-chart-head">
        <div><h3>Volume de execuções</h3><p>Distribuição por intervalo</p></div>
        <div className="ht-chart-legend"><span><i className="ok" />Concluídas</span><span><i className="fail" />Falhas</span><span><i className="warn" />Em andamento</span></div>
      </div>
      <div className="ht-bars" role="img" aria-label="Volume de execuções por intervalo">
        {p.buckets.map((b, i) => {
          const other = Math.max(0, b.total - b.success - b.errors);
          return <div className="ht-bar" key={i} title={`${b.label}: ${b.total} execuções`}>
            <span className="ht-bar-count">{b.total || ""}</span>
            <div className="ht-bar-stack" style={{ height: Math.max(b.total ? 6 : 0, (b.total / p.chartMax) * 100) + "%", animationDelay: i * 45 + "ms" }}>
              <i className="warn" style={{ flex: other }} /><i className="fail" style={{ flex: b.errors }} /><i className="ok" style={{ flex: b.success }} />
            </div>
            <small>{b.label}</small>
          </div>;
        })}
      </div>
    </div>
  </section>;
}
