import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareItems, isAffiliateUrl, MAX_ITEMS } from "./prepare.ts";

const ok = { id: "MLB7619651892", title: "Fritadeira Elétrica Air Fryer 4L", price: 199.9, old_price: 299.9,
  url: "https://www.mercadolivre.com.br/p/MLB7619651892", image: "https://http2.mlstatic.com/a.webp", affiliate_url: "https://meli.la/1abc" };

test("aceita produto válido e calcula desconto", () => {
  const { items, rejected } = prepareItems([ok]);
  assert.equal(rejected.length, 0);
  assert.equal(items[0].discount_percent, 33.34);
});
test("rejeita sem link de afiliado, link de outro domínio, id ruim, preço ruim e repetido", () => {
  const { items, rejected } = prepareItems([
    { ...ok, id: "MLB7000001", affiliate_url: "" },
    { ...ok, id: "MLB7000002", affiliate_url: "https://evil.example/x" },
    { ...ok, id: "XYZ" },
    { ...ok, id: "MLB7000003", price: 0 },
    ok, ok,
  ]);
  assert.equal(items.length, 1);
  assert.equal(rejected.length, 5);
});
test("preço antigo menor ou igual ao atual é ignorado", () => {
  assert.equal(prepareItems([{ ...ok, old_price: 100 }]).items[0].original_price, null);
});
test("limite de itens e http não é aceito", () => {
  assert.equal(prepareItems(Array(MAX_ITEMS + 50).fill(ok)).items.length, 1);
  assert.equal(isAffiliateUrl("http://meli.la/x"), false);
});
test("a função não publica, exige permissão e a permissão é concedível", () => {
  const src = readFileSync(new URL("../../product-extension-import/index.ts", import.meta.url), "utf8");
  assert.match(src, /has_ofertix_permission/);
  assert.doesNotMatch(src, /publication_queue|telegram|approval_status/i);
  const ui = readFileSync(new URL("../../../../src/pages/Usuarios.tsx", import.meta.url), "utf8");
  const adm = readFileSync(new URL("../../admin-user-management/index.ts", import.meta.url), "utf8");
  assert.match(ui, /\["products\.import",/);
  assert.match(adm, /"products\.import"/);
});
