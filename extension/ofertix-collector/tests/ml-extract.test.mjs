// Extração dos produtos do Mercado Livre rodando no Chromium real sobre HTML de exemplo (poly-card, layout antigo,
// anúncio patrocinado e página de produto). O HTML é representativo, não uma cópia do site: ver README (limitações).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./helpers.mjs";

const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require("playwright")); } catch { /* sem Playwright: ignorado */ }
const lib = ["product-store", "ml-extract"].map((f) => readFileSync(join(root, "lib", `${f}.js`), "utf8")).join("\n");
const html = (f) => readFileSync(join(root, "tests/fixtures", f), "utf8");

async function extract(page, file, url) {
  await page.route(url, (r) => r.fulfill({ contentType: "text/html", body: html(file) }));
  await page.goto(url);
  await page.addScriptTag({ content: lib });
  return page.evaluate(() => globalThis.OfertixCollector.extractProducts(document, location.href, null));
}

test("lista do Mercado Livre: foto, nome, preço e link limpo de cada produto, sem duplicar e sem inventar", { skip: !chromium, timeout: 60_000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const list = await extract(page, "ml-listing.html", "https://lista.mercadolivre.com.br/tenis");
    const by = Object.fromEntries(list.map((p) => [p.id, p]));
    assert.deepEqual(Object.keys(by).sort(), ["MLB19876543", "MLB3456789012", "MLB555555555", "MLB777777777"]);

    const a = by.MLB19876543; // layout atual
    assert.equal(a.title, "Tênis Runner X Masculino Corrida");
    assert.equal(a.price, 999.9);       // preço atual (não o anterior nem a parcela)
    assert.equal(a.old_price, 1299);
    assert.equal(a.discount, "23% OFF");
    assert.equal(a.free_shipping, true);
    assert.equal(a.image, "https://http2.mlstatic.com/D_Q_NP_2X_111-V.webp");
    assert.equal(a.url, "https://www.mercadolivre.com.br/tenis-runner-x/p/MLB19876543"); // sem ?pdp_filters nem #polycard

    const b = by.MLB3456789012; // layout antigo, imagem preguiçosa, preço sem centavos
    assert.equal(b.title, "Camiseta Básica Algodão");
    assert.equal(b.price, 49);
    assert.equal(b.image, "https://http2.mlstatic.com/D_NQ_NP_222-O.webp"); // data-src, não o gif de placeholder
    assert.equal(b.url, "https://produto.mercadolivre.com.br/MLB-3456789012-camiseta-basica-algodao-_JM");
    assert.equal(b.old_price, null); assert.equal(b.free_shipping, false);

    const c = by.MLB777777777; // patrocinado: link de clique desembrulhado
    assert.equal(c.url, "https://www.mercadolivre.com.br/mochila-viagem/p/MLB777777777");
    assert.equal(c.price, 1250.5);

    const d = by.MLB555555555; // sem preço: fica vazio
    assert.equal(d.price, null); assert.equal(d.title, "Relógio Digital Esportivo");
    // links de menu, categoria, "Seguinte" e de outro domínio não viram produto
    assert.ok(!list.some((p) => /ofertas|afiliados|calcados|evil/.test(p.url)));
  } finally { await browser.close(); }
});

test("página de um produto: só o produto principal (relacionados não entram)", { skip: !chromium, timeout: 60_000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const list = await extract(page, "ml-product.html", "https://www.mercadolivre.com.br/fone-prosound/p/MLB999999999?pdp_filters=x");
    assert.equal(list.length, 1);
    assert.deepEqual({ id: list[0].id, title: list[0].title, price: list[0].price, old: list[0].old_price, url: list[0].url },
      { id: "MLB999999999", title: "Fone Bluetooth ProSound", price: 259.9, old: 399, url: "https://www.mercadolivre.com.br/fone-prosound/p/MLB999999999" });
    assert.equal(list[0].image, "https://http2.mlstatic.com/D_NQ_NP_fone.webp");
  } finally { await browser.close(); }
});
