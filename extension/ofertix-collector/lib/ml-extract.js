// Lê os produtos que a página do Mercado Livre JÁ mostra (cartões de busca, categoria, ofertas ou a página do produto).
// Só lê o DOM: nenhuma requisição. Cada produto = foto, nome, preço, preço anterior, desconto, frete grátis e link limpo.
// Os seletores seguem os componentes atuais (poly-card/andes-money-amount) e os antigos (ui-search-*); como o site muda,
// o ponto de partida são os LINKS de produto (MLB…), e os campos ausentes ficam vazios (nada é inventado).
(function (root) {
  "use strict";
  const K = root.OfertixCollector;
  const MONEY = ".andes-money-amount";

  function money(el) {
    if (!el) return null;
    const f = el.querySelector(".andes-money-amount__fraction");
    if (!f) return null;
    const whole = f.textContent.replace(/\D/g, "");
    if (!whole) return null;
    const c = el.querySelector(".andes-money-amount__cents");
    const cents = c ? c.textContent.replace(/\D/g, "").slice(0, 2).padEnd(2, "0") : "00";
    return Number(`${whole}.${cents}`);
  }
  const isPrevious = (el) => !!el.closest("s, .andes-money-amount--previous, [class*='previous'], [class*='original']");
  const isInstallment = (el) => !!el.closest("[class*='installments'], [class*='pix'], [class*='coupon'], [class*='cupom']");

  function prices(card) {
    const all = [...card.querySelectorAll(MONEY)];
    const cur = all.find((el) => !isPrevious(el) && !isInstallment(el));
    const prev = all.find((el) => isPrevious(el));
    return { price: money(cur), old: money(prev) };
  }

  function imageOf(card) {
    for (const img of card.querySelectorAll("img")) {
      const cands = [img.currentSrc, img.getAttribute("src"), img.getAttribute("data-src"), img.getAttribute("data-lazy"), (img.getAttribute("srcset") || "").split(/\s+/)[0]];
      const url = cands.find((u) => u && /^https?:\/\//i.test(u) && !/pixel|blank|placeholder/i.test(u));
      if (url) return url;
    }
    return null;
  }

  const text = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");

  function titleOf(card, anchors) {
    const named = card.querySelector(".poly-component__title, .ui-search-item__title, .ui-pdp-title, h2, h3");
    const cands = [text(named), ...anchors.map((a) => text(a)), (card.querySelector("img[alt]") || {}).alt];
    return cands.map((t) => (t || "").trim()).find((t) => t.length >= 4) || null;
  }

  function linksOf(doc, base, skipEl) {
    const groups = new Map(); // id -> [{a, url}]
    for (const a of doc.querySelectorAll("a[href]")) {
      if (skipEl && skipEl.contains(a)) continue;
      const url = K.canonicalUrl(a.getAttribute("href"), base);
      if (!url) continue;
      const id = K.mlId(new URL(url).pathname);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push({ a, url });
    }
    return groups;
  }

  /** Menor ancestral que tem foto e preço e que só contém links deste produto. */
  function cardFor(anchors, id, base) {
    for (const { a } of anchors) {
      let node = a;
      while (node && node.tagName !== "BODY") {
        const ids = new Set();
        for (const x of node.querySelectorAll ? node.querySelectorAll("a[href]") : []) {
          const u = K.canonicalUrl(x.getAttribute("href"), base);
          if (u) ids.add(K.mlId(new URL(u).pathname));
        }
        if (ids.size > 1 || (ids.size === 1 && !ids.has(id))) break;
        if (node.querySelector(MONEY) && node.querySelector("img")) return node;
        node = node.parentElement;
      }
    }
    return anchors[0].a.closest("li, article, .poly-card, [class*='card']") || anchors[0].a.parentElement;
  }

  function extractListing(doc, base, skipEl) {
    const out = [];
    for (const [id, anchors] of linksOf(doc, base, skipEl)) {
      const card = cardFor(anchors, id, base);
      const { price, old } = prices(card);
      const cardText = text(card);
      // o selo de desconto tem elemento próprio; no texto corrido ele pode colar nos centavos ("90" + "23% OFF")
      const discEl = card.querySelector("[class*='discount'], [class*='disc_label']");
      const disc = /(?<!\d)(\d{1,3})\s*%\s*OFF/i.exec(text(discEl)) || /(?<!\d)(\d{1,3})\s*%\s*OFF/i.exec(cardText);
      out.push({
        id,
        title: titleOf(card, anchors.map((x) => x.a)),
        image: imageOf(card),
        price,
        old_price: old,
        discount: disc ? `${disc[1]}% OFF` : null,
        free_shipping: /frete\s+gr[aá]tis|chegar[aá]\s+gr[aá]tis/i.test(cardText),
        url: anchors[0].url,
      });
    }
    return out;
  }

  /** Página de um produto: só o produto principal (os carrosséis de "relacionados" não entram). */
  function extractProductPage(doc, base) {
    const h1 = doc.querySelector("h1.ui-pdp-title, h1");
    const url = K.canonicalUrl(base, base);
    if (!h1 || !url) return null;
    const id = K.mlId(new URL(url).pathname);
    const box = doc.querySelector(".ui-pdp-price, [class*='ui-pdp-price']") || doc;
    const all = [...box.querySelectorAll(MONEY)];
    const cur = all.find((el) => !isPrevious(el) && !isInstallment(el));
    const prev = all.find((el) => isPrevious(el));
    const img = doc.querySelector(".ui-pdp-gallery__figure img, figure img");
    const og = doc.querySelector('meta[property="og:image"]');
    return {
      id, title: text(h1) || null, image: (img && (img.currentSrc || img.src)) || (og && og.content) || null,
      price: money(cur), old_price: money(prev), discount: null, free_shipping: false, url,
    };
  }

  function extractProducts(doc, base, skipEl) {
    const isPdp = !!doc.querySelector("h1.ui-pdp-title") && !!K.mlId(new URL(base).pathname);
    if (isPdp) {
      const p = extractProductPage(doc, base);
      return p ? [p] : [];
    }
    return extractListing(doc, base, skipEl);
  }

  const api = { extractProducts, extractListing, extractProductPage };
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = root.OfertixCollector;
})(typeof globalThis !== "undefined" ? globalThis : self);
