import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { root } from "./helpers.mjs";

const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const read = (p) => readFileSync(join(root, p), "utf8");
const walk = (d) => readdirSync(join(root, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "tests" ? [] : walk(join(d, e.name))) : [join(d, e.name)]));
const sources = ["background.js", "content.js", "page-interceptor.js", "config.js", ...walk("lib"), ...walk("ui")].filter((f) => /\.(js|html)$/.test(f));

const toRe = (p) => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");

test("manifest MV3 válido e todos os arquivos referenciados existem", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "Ofertix Collector");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  const files = [manifest.background.service_worker, ...manifest.content_scripts.flatMap((c) => c.js)];
  for (const f of files) assert.ok(existsSync(join(root, f)), `arquivo ausente: ${f}`);
  assert.equal(manifest.action.default_popup, undefined); // a interface é o painel flutuante, não um popup
  assert.ok(!existsSync(join(root, "popup")));
});

test("captura automática: scripts injetados só na Ofertas da China, em document_start, sem botão para iniciar", () => {
  assert.equal(manifest.content_scripts.length, 3); // Ofertas da China (interceptador + painel) e Mercado Livre (produtos)
  for (const cs of manifest.content_scripts.slice(0, 2)) {
    assert.equal(cs.run_at, "document_start");
    assert.ok(cs.matches.some((p) => toRe(p).test("https://ofertachina.com.br/cupons")));
    assert.ok(cs.matches.some((p) => toRe(p).test("https://www.ofertachina.com.br/cupons")));
    assert.ok(!cs.matches.some((p) => toRe(p).test("https://exemplo.com/cupons")));
    assert.ok(!cs.matches.some((p) => toRe(p).test("http://ofertachina.com.br/cupons"))); // só https
  }
  const [main, isolated, ml] = manifest.content_scripts;
  // Mercado Livre: só https e só *.mercadolivre.com.br; o painel de produtos entra com a página pronta (document_idle)
  assert.equal(ml.run_at, "document_idle");
  assert.ok(ml.matches.some((p) => toRe(p).test("https://lista.mercadolivre.com.br/tenis")));
  assert.ok(ml.matches.some((p) => toRe(p).test("https://www.mercadolivre.com.br/afiliados")));
  assert.ok(!ml.matches.some((p) => toRe(p).test("https://mercadolivre.evil.com/x")));
  assert.ok(!ml.matches.some((p) => toRe(p).test("http://www.mercadolivre.com.br/x")));
  assert.deepEqual(ml.js, ["lib/capture-store.js", "lib/product-store.js", "lib/ml-extract.js", "lib/view.js", "ui/panel-style.js", "ui/panel.js"]);
  assert.equal(main.world, "MAIN");
  assert.deepEqual(main.js, ["page-interceptor.js"]);
  assert.equal(isolated.world, undefined);
  assert.deepEqual(isolated.js, ["lib/capture-store.js", "lib/product-store.js", "lib/view.js", "lib/auto-scroll.js", "content.js", "ui/panel-style.js", "ui/panel.js"]);
  assert.ok(!/click|button|addEventListener\(\s*["']click/i.test(read("content.js") + read("page-interceptor.js")));
});

test("permissões mínimas: sem <all_urls>, sem scripting/webRequest/cookies; hosts só Ofertas da China, Mercado Livre e o Supabase do Ofertix", () => {
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual([...manifest.host_permissions].sort(), ["https://*.mercadolivre.com.br/*", "https://*.ofertachina.com.br/*", "https://mercadolivre.com.br/*", "https://ofertachina.com.br/*", "https://pndbombvfrxpyqnraqsy.supabase.co/*"]);
  assert.ok(!JSON.stringify(manifest).includes("<all_urls>"));
  assert.equal(manifest.web_accessible_resources, undefined);
});

test("sem segredos: nenhum service_role, token, senha ou chave secreta no código da extensão", () => {
  for (const f of sources) {
    const src = read(f);
    assert.doesNotMatch(src, /service_role|SERVICE_ROLE|sb_secret_|x-ofertix-cron-secret|eyJ[A-Za-z0-9_-]{20,}\./, f);
    assert.doesNotMatch(src, /console\.(log|info|debug|warn|error)\([^)]*(token|password|senha|access_token|refresh_token)/i, f);
  }
  assert.match(read("config.js"), /sb_publishable_/); // só a chave pública
  assert.ok(!existsSync(join(root, ".env")));
});

test("isolamento: não chama coupon-ingest, publisher, publication-worker, Telegram nem fila de publicação", () => {
  for (const f of sources) assert.doesNotMatch(read(f), /coupon-ingest|coupon-telegram-publisher|publication-worker|telegram|coupon_publications|coupon-catalog-import/i, f);
});

test("sem polling nem consulta própria à Ofertas da China: só o interceptador menciona a API e nenhum arquivo faz fetch/XHR para ela", () => {
  for (const f of sources) {
    const src = read(f);
    if (f !== "page-interceptor.js") assert.doesNotMatch(src, /ofertachina\.com\.br\/api/, f);
    assert.doesNotMatch(src, /\bnew XMLHttpRequest\b|\bfetch\(\s*["'`]https:\/\/(?:www\.)?ofertachina/, f);
  }
  // o único fetch do background/lib vai para o Supabase (auth e a função de importação)
  const bg = read("background.js") + read("lib/api.js") + read("lib/auth.js");
  assert.match(bg, /supabaseUrl|baseUrl/);
  // o painel não faz rede: só fala com o background (login e envio) e rola a própria página
  const panel = read("ui/panel.js");
  assert.doesNotMatch(panel, /\bfetch\(|XMLHttpRequest|sendBeacon/);
  assert.doesNotMatch(panel, /innerHTML\s*=\s*[^;]*(?:it\.|r\.message|\.description|\.code)/); // dados externos só por textContent
});

test("cupons nunca saem de pending_review: a extensão não envia nem escreve status de cupom", () => {
  for (const f of sources) assert.doesNotMatch(read(f), /\bstatus\s*:\s*["'](?:active|published|approved)["']|p_default_status|import_catalog_coupons|\.from\(["']coupons?["']\)/, f);
  const apiSrc = read("lib/api.js");
  assert.match(apiSrc, /JSON\.stringify\(\{ dry_run: dryRun === true, allow_partial: allowPartial === true, captures \}\)/);
});

test("o backend publicado fixa pending_review e verifica JWT + coupons.import (conferido no código da função)", () => {
  const edge = readFileSync(new URL("../../../supabase/functions/coupon-extension-import/index.ts", import.meta.url), "utf8");
  assert.match(edge, /const DEFAULT_STATUS = "pending_review"/);
  assert.match(edge, /p_default_status: DEFAULT_STATUS/);
  assert.match(edge, /const PERMISSION = "coupons\.import"/);
  assert.match(edge, /const allowPartial = payload\?\.allow_partial === true/);
  assert.match(edge, /holdIncomplete: !allowPartial/);
});

test("coleta de produtos do Mercado Livre só lê a página: sem rede, sem navegação automática e sem cliques em anúncios", () => {
  for (const f of ["lib/ml-extract.js", "lib/product-store.js"]) {
    assert.doesNotMatch(read(f), /\bfetch\(|XMLHttpRequest|sendBeacon|\.click\(\)|location\s*=|window\.open/, f);
  }
  // o painel só clica em "ver mais" da lista de cupons (Ofertas da China); nunca em links/anúncios do Mercado Livre
  assert.doesNotMatch(read("ui/panel.js"), /mercadolivre[^\n]*\.click\(/i);
});
