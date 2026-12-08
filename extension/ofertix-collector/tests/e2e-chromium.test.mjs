// Teste de ponta a ponta no Chromium REAL com a extensão carregada sem compactação (como no chrome://extensions).
// A Ofertas da China e o Supabase são simulados por interceptação de rede: nenhuma requisição sai para a internet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root, pageBody } from "./helpers.mjs";

process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1"; // permite interceptar também a rede do service worker
const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require("playwright")); } catch { /* sem Playwright: teste ignorado */ }

const SUPA = "https://pndbombvfrxpyqnraqsy.supabase.co";
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;

// Página simulada: como o site real, só a 1ª página carrega sozinha; as demais vêm quando se rola até o fim.
const PAGE_HTML = `<!doctype html><title>Cupons</title><style>body{margin:0}.tall{height:3000px;background:#eee}</style><div class="tall" id="t">cupons</div><script>
  let loaded = 0, busy = false; const skips = [0, 50, 100, 150]; window.__results = [];
  async function load() {
    if (busy || loaded >= skips.length) return; busy = true;
    const r = await fetch("/api/coupons?status=active&skip=" + skips[loaded] + "&limit=50&has_code=true&sort_by=created_at&sort_order=desc");
    window.__results.push((await r.json()).items.length); loaded++; busy = false;
    document.getElementById("t").style.height = (3000 + loaded * 1500) + "px";
    if (loaded === skips.length) { try { await fetch("/api/coupons?skip=999"); } catch { window.__rejected = true; } window.__done = true; }
  }
  load();
  addEventListener("scroll", () => { if (innerHeight + scrollY >= document.documentElement.scrollHeight - 200) load(); });
</script>`;

async function launch() {
  const dir = mkdtempSync(join(tmpdir(), "collector-e2e-"));
  const context = await chromium.launchPersistentContext(dir, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  return { context, cleanup: async () => { await context.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("Chromium + extensão carregada: painel aparece, coleta sozinho rolando a página e valida (dry run) com JWT", { skip: !chromium, timeout: 120_000 }, async () => {
  const { context, cleanup } = await launch();
  const sent = [];
  try {
    await context.route("https://ofertachina.com.br/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === "/cupons") return route.fulfill({ contentType: "text/html", body: PAGE_HTML });
      const skip = Number(u.searchParams.get("skip") ?? 0);
      if (skip === 999) return route.abort("failed");
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(pageBody(skip)) });
    });
    await context.route(`${SUPA}/**`, async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (u.pathname === "/auth/v1/token") {
        return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ access_token: jwt({ aal: "aal2", email: "a@b.c" }), refresh_token: "r", expires_in: 3600, user: { email: "a@b.c", factors: [] } }) });
      }
      if (u.pathname === "/functions/v1/coupon-extension-import") {
        const body = JSON.parse(req.postData());
        sent.push({ auth: req.headers()["authorization"], apikey: !!req.headers()["apikey"], body });
        return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({
          success: true, status: "succeeded", dry_run: true, written: false, items_seen: 176, mercado_livre: 176, with_valid_code: 176, valid: 176,
          inserted: 0, updated: 0, unchanged: 0, expired: 0, missing_disabled: 0, ignored: {}, errors: [],
          capture: { complete: true, state: "complete", items_captured: 176, total_reported: 176, pages_expected: 4, pages_fetched: 4, reasons: [], written: false, held_for_validation: false, allow_partial: false },
        }) });
      }
      return route.fulfill({ status: 404, headers: cors, body: "{}" });
    });

    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    await page.goto("https://ofertachina.com.br/cupons");

    // 1) o painel aparece sozinho e a coleta automática rola a página até carregar tudo (o teste NÃO rola nada)
    await page.locator("#panel").waitFor();
    await page.waitForFunction(() => window.__done === true, null, { timeout: 60_000 });
    await page.locator("#n-pages").filter({ hasText: "4/4" }).waitFor({ timeout: 20_000 });
    assert.equal(await page.locator("#n-items").textContent(), "176");
    assert.equal(await page.locator("#n-ml").textContent(), "176");
    assert.match(await page.locator("#info").textContent(), /Captura completa: 176 cupons/);
    assert.deepEqual(await page.evaluate(() => window.__results), [50, 50, 50, 26]);
    assert.equal(await page.evaluate(() => window.scrollY), 0); // a página volta para onde o usuário estava
    assert.equal(await page.evaluate(() => window.__rejected), true);
    assert.deepEqual(pageErrors, []);
    assert.ok((await page.locator("#list .item").count()) > 0);

    // 2) sem login nada pode ser enviado
    assert.equal(await page.locator("#dry").isDisabled(), true);
    assert.equal(await page.locator("#send").isDisabled(), true);
    assert.equal(sent.length, 0);

    // 3) login pela engrenagem
    await page.locator("#gear").click();
    await page.locator("#email").fill("a@b.c");
    await page.locator("#password").fill("senha-de-teste");
    await page.locator("#login button[type=submit]").click();
    await page.locator("#status").filter({ hasText: "Conectado" }).waitFor();
    await page.locator("#back").click().catch(() => {});

    // 4) dry run: JWT no cabeçalho, allow_partial=false e nenhum status de cupom no corpo
    await page.locator("#dry").click();
    await page.locator("#result").filter({ hasText: "Validação concluída" }).waitFor();
    assert.equal(sent.length, 1);
    assert.match(sent[0].auth, /^Bearer h\./);
    assert.equal(sent[0].apikey, true);
    assert.equal(sent[0].body.dry_run, true);
    assert.equal(sent[0].body.allow_partial, false);
    assert.equal(sent[0].body.captures.length, 4);
    assert.ok(!("status" in sent[0].body));
    assert.match(await page.locator("#detail").textContent(), /a importar: 176/);

    // 5) envio real só habilita após a confirmação explícita
    assert.equal(await page.locator("#send").isDisabled(), true);
    await page.locator("#confirm-real").check();
    assert.equal(await page.locator("#send").isDisabled(), false);

    // 6) minimizar mantém o ícone; limpar zera a captura
    await page.locator("#min").click();
    assert.equal(await page.locator("#fab").isVisible(), true);
    await page.locator("#fab").click();
    await page.locator("#clear").click();
    assert.equal(await page.locator("#n-items").textContent(), "0");
  } finally {
    await cleanup();
  }
});

test("Chromium + extensão: em outro site nada é injetado nem capturado", { skip: !chromium, timeout: 60_000 }, async () => {
  const { context, cleanup } = await launch();
  try {
    await context.route("https://exemplo.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>x</title><script>fetch('/api/coupons?skip=0').catch(()=>{});window.__flag=window.__ofertixCouponInterceptor;</script>" }));
    const page = await context.newPage();
    await page.goto("https://exemplo.com/cupons");
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.__flag), undefined);
    assert.equal(await page.evaluate(() => window.__ofertixCouponInterceptor), undefined);
  } finally {
    await cleanup();
  }
});

test("Chromium + extensão no Mercado Livre: coleta produtos, copia os links e aplica os links de afiliado colados", { skip: !chromium, timeout: 120_000 }, async () => {
  const { context, cleanup } = await launch();
  const requests = [];
  try {
    await context.route("https://**/*", async (route) => {
      const u = new URL(route.request().url());
      requests.push(u.host);
      if (u.host === "lista.mercadolivre.com.br") return route.fulfill({ contentType: "text/html", body: readFileSync(join(root, "tests/fixtures/ml-listing.html"), "utf8") });
      return route.fulfill({ status: 204, body: "" }); // imagens e o resto: vazio
    });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://lista.mercadolivre.com.br" }).catch(() => {});
    const page = await context.newPage();
    await page.goto("https://lista.mercadolivre.com.br/tenis");

    // painel de produtos aparece sozinho; nada coletado ainda
    await page.locator("#panel").waitFor();
    assert.equal(await page.locator("#tab-products").isVisible(), true);
    assert.equal(await page.locator("#p-total").textContent(), "0");
    assert.equal(await page.locator("#p-copy-pending").isDisabled(), true);
    const before = requests.length;

    // 1) coletar
    await page.locator("#p-collect").click();
    await page.locator("#p-total").filter({ hasText: "4" }).waitFor({ timeout: 30_000 });
    assert.equal(await page.locator("#p-pend").textContent(), "4");
    assert.equal(await page.locator("#p-list .prod").count(), 4);
    assert.match(await page.locator("#p-list").textContent(), /Tênis Runner X Masculino Corrida/);
    assert.match(await page.locator("#p-list").textContent(), /R\$\s?999,90/);

    // 2) copiar todos os links (limpos) — o painel guarda a ordem do lote
    await page.locator("#p-copy-pending").click();
    await page.locator("#p-result").filter({ hasText: "4 links copiados" }).waitFor();
    const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
    if (clip !== null) {
      const lines = clip.split("\n");
      assert.equal(lines.length, 4);
      assert.ok(lines.every((l) => /^https:\/\/[a-z.]*mercadolivre\.com\.br\/[^?#]*$/.test(l)), clip);
    }

    // 3) colar links de afiliado: quantidade errada => nada aplicado
    await page.locator("#p-paste").fill("https://meli.la/AAA\nhttps://meli.la/BBB");
    await page.locator("#p-apply").click();
    await page.locator("#p-result").filter({ hasText: /colados 2 links/ }).waitFor();
    assert.equal(await page.locator("#p-aff").textContent(), "0");

    // 3b) gerador recusou a linha 2: "Copiar todos" do gerador traz só 3 links, mas a caixa do gerador está na página com
    // o aviso => a extensão conta sozinha a linha recusada, sem o usuário informar
    await page.evaluate(() => {
      const ta = document.createElement("textarea");
      ta.id = "gerador-ml";
      ta.value = "https://meli.la/AAA\n⚠️ Este produto não cumpre com os requisitos do Programa de Afiliados\nhttps://meli.la/CCC\nhttps://meli.la/DDD";
      document.body.appendChild(ta);
    });
    await page.locator("#p-read").click();
    await page.locator("#p-result").filter({ hasText: /Li 4 linhas.*3 links.*linha 2/ }).waitFor();
    assert.equal(await page.locator("#p-rej").inputValue(), "2");
    await page.locator("#p-rej").fill("");
    await page.locator("#p-paste").fill("https://meli.la/AAA\nhttps://meli.la/CCC\nhttps://meli.la/DDD");
    await page.locator("#p-apply").click();
    await page.locator("#p-result").filter({ hasText: /3 links de afiliado aplicados.*linha 2/ }).waitFor();
    assert.equal(await page.locator("#p-aff").textContent(), "3");
    assert.match(await page.locator("#p-list").textContent(), /RECUSADO/);
    await page.evaluate(() => document.getElementById("gerador-ml").remove());

    // 4) quantidade certa => aplicado na ordem do lote
    await page.locator("#p-paste").fill("https://meli.la/AAA\nhttps://meli.la/BBB\nhttps://meli.la/CCC\nhttps://meli.la/DDD");
    await page.locator("#p-apply").click();
    await page.locator("#p-aff").filter({ hasText: "4" }).waitFor();
    assert.equal(await page.locator("#p-pend").textContent(), "0");
    assert.match(await page.locator("#p-list").textContent(), /meli\.la\/AAA/);
    // a lista do painel segue a mesma ordem dos links copiados (linha 1 no topo)
    const rows = await page.locator("#p-list .prod").allTextContents();
    assert.match(rows[0], /linha 1/); assert.match(rows[3], /linha 4/);
    assert.ok(!rows.some((r) => /MLB456111|MLB438364|Mais vendidos/.test(r))); // cartões de ranking/categoria não são produtos

    // 5) exportar CSV com os links de afiliado
    const [dl] = await Promise.all([page.waitForEvent("download"), page.locator("#p-csv").click()]);
    const csv = readFileSync(await dl.path(), "utf8");
    assert.match(csv, /link_afiliado/); assert.match(csv, /https:\/\/meli\.la\/AAA/);

    // 6) a coleta é só leitura: nenhuma requisição saiu da extensão para o Supabase nem para a Ofertas da China
    await page.waitForTimeout(500);
    assert.ok(!requests.some((h) => /supabase|ofertachina/.test(h)), requests.join(","));
    assert.ok(requests.length - before <= 16, String(requests.length - before)); // fotos dos 4 produtos, recarregadas a cada redesenho da lista (inclui o passo 3b)

    // a aba Cupons no Mercado Livre, sem captura salva, só mostra o aviso
    await page.locator("#tab-c").click();
    assert.match(await page.locator("#info").textContent(), /ofertachina\.com\.br\/cupons/);
  } finally { await cleanup(); }
});

test("Chromium + extensão: cupons capturados na Ofertas da China continuam no painel do Mercado Livre, separados por loja", { skip: !chromium, timeout: 120_000 }, async () => {
  const { context, cleanup } = await launch();
  try {
    const mixed = (skip) => { const b = pageBody(skip, 60, 50); b.items = b.items.map((it, i) => (i % 3 === 0 ? { ...it, store: { id: 3, name: "AliExpress", slug: "aliexpress" } } : it)); return b; };
    await context.route("https://ofertachina.com.br/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === "/cupons") return route.fulfill({ contentType: "text/html", body: PAGE_HTML.replace("skips = [0, 50, 100, 150]", "skips = [0, 50]") });
      if (u.searchParams.get("skip") === "999") return route.abort("failed");
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(mixed(Number(u.searchParams.get("skip") ?? 0))) });
    });
    await context.route("https://lista.mercadolivre.com.br/**", (r) => r.fulfill({ contentType: "text/html", body: readFileSync(join(root, "tests/fixtures/ml-listing.html"), "utf8") }));
    await context.route("https://pndbombvfrxpyqnraqsy.supabase.co/**", (r) => r.fulfill({ status: 404, body: "{}" }));

    const oc = await context.newPage();
    await oc.goto("https://ofertachina.com.br/cupons");
    await oc.locator("#n-pages").filter({ hasText: "2/2" }).waitFor({ timeout: 40_000 });
    const total = await oc.locator("#n-items").textContent();
    const ml = await oc.locator("#n-ml").textContent();
    assert.equal(total, "60"); assert.ok(Number(ml) < 60 && Number(ml) > 0);
    // etiqueta por loja: filtro "Outras lojas" mostra só AliExpress, com aviso de que não será importado
    await oc.locator("#f-ot").click();
    assert.match(await oc.locator("#list").textContent(), /NÃO são do Mercado Livre/);
    assert.match(await oc.locator("#list .tag").first().textContent(), /AliExpress/);
    assert.equal(await oc.locator("#f-ml").textContent(), `Mercado Livre (${ml})`);
    await oc.waitForTimeout(800); // a captura é salva no navegador

    // vai para o Mercado Livre: a captura continua lá
    const mlp = await context.newPage();
    await mlp.goto("https://lista.mercadolivre.com.br/tenis");
    await mlp.locator("#panel").waitFor();
    await mlp.locator("#tab-c").click();
    await mlp.locator("#n-items").filter({ hasText: "60" }).waitFor({ timeout: 10_000 });
    assert.equal(await mlp.locator("#n-ml").textContent(), ml);
    assert.match(await mlp.locator("#info").textContent(), /Captura salva da Ofertas da China/);
    assert.equal(await mlp.locator("#collect").isDisabled(), true);
    await mlp.locator("#f-ot").click();
    assert.match(await mlp.locator("#list .tag").first().textContent(), /AliExpress/);
    // Limpar no Mercado Livre apaga também a captura salva
    await mlp.locator("#clear").click();
    await mlp.locator("#n-items").filter({ hasText: /^0$/ }).waitFor();
  } finally { await cleanup(); }
});

test("Chromium + extensão: consulta extra vazia do site não zera a captura e o painel volta se o site o remover", { skip: !chromium, timeout: 120_000 }, async () => {
  const { context, cleanup } = await launch();
  try {
    await context.route("https://ofertachina.com.br/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === "/cupons") return route.fulfill({ contentType: "text/html", body: PAGE_HTML.replace("skips = [0, 50, 100, 150]", "skips = [0, 50]") });
      if (u.searchParams.get("skip") === "999") return route.abort("failed");
      if (u.searchParams.get("limit") === "1") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ total: 0, page: 1, per_page: 1, items: [] }) });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(pageBody(Number(u.searchParams.get("skip") ?? 0), 60, 50)) });
    });
    const page = await context.newPage();
    await page.goto("https://ofertachina.com.br/cupons");
    await page.locator("#n-pages").filter({ hasText: "2/2" }).waitFor({ timeout: 40_000 });
    await page.waitForFunction(() => window.__done === true);
    // depois de carregar, o site faz uma consulta diferente e vazia (contagem/filtro)
    await page.evaluate(() => fetch("/api/coupons?status=active&skip=0&limit=1&has_code=false").then((r) => r.json()));
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#n-items").textContent(), "60");
    assert.equal(await page.locator("#n-pages").textContent(), "2/2");
    // o site apaga elementos estranhos da página: o painel se recoloca sozinho
    await page.evaluate(() => document.getElementById("ofertix-collector-host").remove());
    await page.locator("#panel").waitFor({ timeout: 5_000 });
    assert.equal(await page.locator("#n-items").textContent(), "60");
  } finally { await cleanup(); }
});
