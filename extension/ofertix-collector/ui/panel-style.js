// Estilo do painel flutuante (dentro de um Shadow DOM: não herda nem vaza CSS da página).
(function (root) {
  "use strict";
  const PANEL_CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: Inter, system-ui, -apple-system, "Segoe UI", sans-serif; }
.wrap { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; color: #e8e9ee; font-size: 13px; line-height: 1.4; }
.panel { width: 372px; max-height: calc(100vh - 32px); overflow: auto; background: #14151b; border: 1px solid #2a2c37; border-radius: 18px; padding: 14px; box-shadow: 0 18px 50px rgba(0,0,0,.55); }
.panel[hidden], .fab[hidden], [hidden] { display: none !important; }
header { display: flex; align-items: center; gap: 10px; }
.logo { width: 32px; height: 32px; border-radius: 9px; background: linear-gradient(135deg,#56F5A9,#08A968); display: grid; place-items: center; flex: none; }
.logo svg { width: 18px; height: 18px; }
.title { flex: 1; min-width: 0; }
.title b { display: block; font-size: 14px; }
.status { display: flex; align-items: center; gap: 6px; color: #8d90a0; font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: #f1b43c; flex: none; }
.dot.ok { background: #3fb950; } .dot.err { background: #f85149; }
.icon-btn { width: 30px; height: 30px; border: 0; background: transparent; color: #9a9db0; border-radius: 8px; cursor: pointer; display: grid; place-items: center; }
.icon-btn:hover { background: #22242e; color: #fff; }
.icon-btn svg { width: 16px; height: 16px; }
.tabs { margin-top: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 4px; background: #1b1d26; border: 1px solid #2a2c37; border-radius: 12px; padding: 4px; }
.tab { display: flex; justify-content: center; align-items: center; gap: 7px; padding: 8px; border-radius: 9px; border: 0; background: transparent; font: inherit; font-weight: 600; color: #8d90a0; cursor: pointer; }
.chip { flex: 1; padding: 6px 8px; border-radius: 8px; border: 1px solid #2c3040; background: transparent; color: #8d90a0; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
.chip.on { background: #262935; color: #fff; border-color: #6e6bf2; }
.tag { font-style: normal; font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 6px; background: #3a2e1f; color: #f0b866; margin-left: 6px; }
.tag.ml { background: #1f3a2c; color: #6fdc9c; }
.tab.on { background: #262935; color: #fff; }
.tab svg { width: 15px; height: 15px; }
.info { display: flex; gap: 8px; margin: 12px 2px 10px; color: #aeb1c0; }
.info svg { width: 15px; height: 15px; flex: none; margin-top: 2px; color: #8d90a0; }
.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.stat { background: #1b1d26; border: 1px solid #2a2c37; border-radius: 12px; padding: 10px; }
.stat b { display: block; font-size: 22px; line-height: 1.1; }
.stat.accent b { color: #8f84f7; }
.stat span { display: block; margin-top: 4px; font-size: 10px; letter-spacing: .06em; color: #8d90a0; text-transform: uppercase; }
.row { display: flex; gap: 8px; margin-top: 10px; }
button.btn { flex: 1; display: flex; justify-content: center; align-items: center; gap: 7px; padding: 11px 12px; border-radius: 11px; border: 1px solid #2a2c37; background: #1d1f29; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
button.btn:hover:not(:disabled) { background: #262935; }
button.btn.small { flex: none; }
button.btn svg { width: 14px; height: 14px; }
button:disabled { opacity: .45; cursor: not-allowed; }
.list { margin-top: 10px; border: 1px dashed #343746; border-radius: 12px; min-height: 96px; max-height: 190px; overflow: auto; }
.empty { display: grid; place-items: center; min-height: 94px; color: #8d90a0; }
.item { padding: 7px 10px; border-bottom: 1px solid #22242e; display: flex; gap: 8px; align-items: baseline; }
.item:last-child { border-bottom: 0; }
.item code { font-weight: 700; color: #cfd2ff; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
.item small { color: #8d90a0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
.more { padding: 6px 10px; color: #8d90a0; font-size: 11.5px; }
.check { display: flex; gap: 8px; align-items: flex-start; margin-top: 10px; color: #aeb1c0; font-size: 12px; }
.check input { margin-top: 2px; }
button.send { width: 100%; margin-top: 10px; padding: 13px; border: 0; border-radius: 12px; color: #fff; font: inherit; font-weight: 700; cursor: pointer; display: flex; justify-content: center; gap: 8px; align-items: center; background: linear-gradient(90deg,#8b7cf6,#5b8def); }
button.send svg { width: 16px; height: 16px; }
.hint { margin: 8px 0 0; text-align: center; color: #8d90a0; font-size: 11.5px; }
.result { margin: 10px 0 0; font-weight: 600; } .result.ok { color: #3fb950; } .result.warn { color: #f1b43c; } .result.err { color: #f85149; }
pre.detail { margin: 8px 0 0; padding: 8px; max-height: 140px; overflow: auto; background: #1b1d26; border-radius: 10px; color: #aeb1c0; font-size: 11px; white-space: pre-wrap; }
.settings h3 { margin: 14px 0 6px; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: #8d90a0; }
.settings label.f { display: block; margin: 8px 0; color: #aeb1c0; }
.settings input[type=email], .settings input[type=password], .settings input.code { width: 100%; margin-top: 3px; padding: 9px 10px; background: #1b1d26; border: 1px solid #2a2c37; border-radius: 9px; color: #fff; font: inherit; }
.prod { padding: 7px 10px; border-bottom: 1px solid #22242e; display: flex; gap: 9px; align-items: center; }
.prod:last-child { border-bottom: 0; }
.prod img { width: 38px; height: 38px; object-fit: cover; border-radius: 8px; background: #22242e; flex: none; }
.prod .t { flex: 1; min-width: 0; }
.prod .t b { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prod .t small { color: #8d90a0; }
.prod .ok.bad { color: #f85149; }
.prod .ok { color: #3fb950; font-size: 11px; font-weight: 700; flex: none; }
textarea.paste { width: 100%; min-height: 72px; margin-top: 4px; padding: 9px 10px; resize: vertical; background: #1b1d26; border: 1px solid #2a2c37; border-radius: 9px; color: #fff; font: 12px ui-monospace, Menlo, Consolas, monospace; }
.fab { width: 48px; height: 48px; border-radius: 15px; border: 1px solid #2a2c37; background: #14151b; cursor: pointer; display: grid; place-items: center; box-shadow: 0 10px 30px rgba(0,0,0,.5); position: relative; }
.fab .logo { width: 34px; height: 34px; }
.fab .badge { position: absolute; top: -6px; right: -6px; min-width: 20px; padding: 1px 5px; border-radius: 99px; background: #f1b43c; color: #14151b; font-weight: 700; font-size: 11px; text-align: center; }
.fab .badge.ok { background: #3fb950; color: #fff; }
`;
  root.OfertixCollector = Object.assign(root.OfertixCollector || {}, { PANEL_CSS });
})(typeof globalThis !== "undefined" ? globalThis : self);
