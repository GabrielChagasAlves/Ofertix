// Configuração pública da extensão. A chave "publishable" do Supabase é pública por desenho (a mesma da extensão
// "Ofertix — Aprovações"); o acesso é protegido por login, RLS e pela permissão `coupons.import`.
// NUNCA coloque aqui chaves de serviço do servidor, tokens, senhas ou segredos de automação.
globalThis.OFERTIX_COLLECTOR_CONFIG = {
  supabaseUrl: "https://pndbombvfrxpyqnraqsy.supabase.co",
  publishableKey: "sb_publishable_JjDXEKtOOiGu10tEab_t-w_8xbwtfWe",
  importFunction: "coupon-extension-import",
  // Modo de teste: o envio real só ocorre após confirmação explícita no popup. O servidor ainda recusa gravar
  // enquanto a fonte `ofertachina_mercado_livre` estiver desabilitada.
  testMode: true,
};
