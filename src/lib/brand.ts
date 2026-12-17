// Marca do sistema. Valores padrão vêm do deploy (VITE_APP_NAME, VITE_APP_TAGLINE, VITE_APP_LOGO, VITE_APP_ACCENT)
// e podem ser sobrescritos pela tela de Configurações (tabela app_settings), sem novo deploy.
import { useSyncExternalStore } from "react";

const env = import.meta.env as Record<string, string | undefined>;
const defaults = {
  name: env.VITE_APP_NAME?.trim() || "Ofertix",
  tagline: env.VITE_APP_TAGLINE?.trim() || "Automação de ofertas",
  logo: env.VITE_APP_LOGO?.trim() || "/ofertix-mark.svg",
  accent: /^#[0-9a-f]{6}$/i.test(env.VITE_APP_ACCENT ?? "") ? (env.VITE_APP_ACCENT as string) : "",
};

export type Brand = typeof defaults;
export const brand: Brand = { ...defaults };
export const brandDefaults: Brand = { ...defaults };

const listeners = new Set<() => void>();
let snapshot: Brand = { ...brand };
let styleEl: HTMLStyleElement | null = null;

const CACHE_KEY = "ofertix.brand.v1";

function paintFavicon() {
  let link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (!link) { link = document.createElement("link"); link.rel = "icon"; document.head.appendChild(link); }
  const href = brand.logo === defaults.logo ? "/favicon.svg" : brand.logo;
  if (link.getAttribute("href") !== href) { link.removeAttribute("type"); link.setAttribute("href", href); }
}

function paint() {
  if (typeof document === "undefined") return;
  document.title = brand.name;
  paintFavicon();
  if (!brand.accent) { styleEl?.remove(); styleEl = null; return; }
  if (!styleEl) { styleEl = document.createElement("style"); document.head.appendChild(styleEl); }
  styleEl.textContent = `.ops-button-primary,.primary-button,.auth-submit{background:${brand.accent}!important;border-color:${brand.accent}!important;color:#fff!important}.sidebar .active{box-shadow:inset 3px 0 0 ${brand.accent}}`;
}

export type StoredBrand = { name?: string | null; tagline?: string | null; logo_url?: string | null; accent?: string | null };

/** Aplica a marca salva no banco por cima do padrão do deploy. */
export function applyStoredBrand(stored: StoredBrand | null | undefined) {
  brand.name = stored?.name?.trim() || defaults.name;
  brand.tagline = stored?.tagline?.trim() || defaults.tagline;
  brand.logo = stored?.logo_url?.trim() || defaults.logo;
  brand.accent = stored?.accent && /^#[0-9a-f]{6}$/i.test(stored.accent) ? stored.accent : defaults.accent;
  snapshot = { ...brand };
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(stored ?? {})); } catch { /* sem armazenamento */ }
  paint();
  listeners.forEach((fn) => fn());
}

/** Marca da última sessão: evita piscar o logo padrão e vale também na tela de login. */
function applyCachedBrand() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const stored = JSON.parse(raw) as StoredBrand;
    brand.name = stored.name?.trim() || defaults.name;
    brand.tagline = stored.tagline?.trim() || defaults.tagline;
    brand.logo = stored.logo_url?.trim() || defaults.logo;
    brand.accent = stored.accent && /^#[0-9a-f]{6}$/i.test(stored.accent) ? stored.accent : defaults.accent;
    snapshot = { ...brand };
  } catch { /* cache inválido */ }
}

applyCachedBrand();

export function useBrand(): Brand {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => snapshot);
}

paint();
