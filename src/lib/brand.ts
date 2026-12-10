// Marca do sistema. Cada cliente pode ter o seu nome/logo definindo variáveis no deploy (Vercel):
//   VITE_APP_NAME, VITE_APP_TAGLINE, VITE_APP_LOGO (caminho em /public ou URL), VITE_APP_ACCENT (cor em hex).
const env = import.meta.env as Record<string, string | undefined>;
export const brand = {
  name: env.VITE_APP_NAME?.trim() || "Ofertix",
  tagline: env.VITE_APP_TAGLINE?.trim() || "Automação de ofertas",
  logo: env.VITE_APP_LOGO?.trim() || "/ofertix-mark.svg",
  accent: /^#[0-9a-f]{6}$/i.test(env.VITE_APP_ACCENT ?? "") ? (env.VITE_APP_ACCENT as string) : "",
};

// Aplica a cor de destaque do cliente aos botões primários e ao item ativo do menu.
if (brand.accent && typeof document !== "undefined") {
  const style = document.createElement("style");
  style.textContent = `.ops-button-primary,.primary-button,.auth-submit{background:${brand.accent}!important;border-color:${brand.accent}!important;color:#fff!important}.sidebar .active{box-shadow:inset 3px 0 0 ${brand.accent}}`;
  document.head.appendChild(style);
}
