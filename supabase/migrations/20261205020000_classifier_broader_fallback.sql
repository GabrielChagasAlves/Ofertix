-- Categorização 100% automática dos produtos importados (extensão, Shopee, qualquer origem).
-- Antes: títulos fora das listas de palavras ficavam SEM categoria e era preciso classificar na mão.
-- Agora: mais palavras para Tecnologia / Casa e Utilidades / Beleza e, se nada casar, cai em "Outros".
-- A classificação manual continua sendo respeitada (commercial_category_source = 'manual' não é tocada).
-- Implementado como acréscimo ao corpo atual da função (sem reescrever as regras que já existem). Idempotente.
do $m$
declare
  v_def text;
  v_extra constant text := $x$
  -- auto-extra:begin
  IF v_title ~ '(smart tv|\mtv\M|tv box|roku|chromecast|fire ?tv|caixa de som|soundbar|soundcore|\mjbl\M|bluetooth|c.mera (inteligente|de seguran.a|ip|wi.?fi|wifi)|c.meras de seguran.a|carregador|power ?bank|cabo (usb|hdmi|lightning|type)|alexa|echo dot|controle sem fio|dualsense|kindle|apple watch|airpods|galaxy|motorola|xiaomi|samsung|intelbras|starlink|gamer|webcam|pendrive|cart.o de mem.ria|energia solar|projetor)' THEN
    SELECT id INTO v_id FROM public.offer_categories WHERE slug='tecnologia' AND active LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  IF v_title ~ '(escada|micro.?ondas|ar condicionado|geladeira|refrigerador|fog.o|m.quina de lavar|lavadora|secadora|panela|grill|sanduicheira|natal|pisca|cascata|\mled\M|furadeira|parafusadeira|ferramenta|bicicleta|esteira|colch.o|travesseiro|len.ol|edredom|garrafa t.rmica|cooler|mala |bolsa|mochila|aspirador|purificador|umidificador|climatizador|forno|batedeira|processador|mixer|chaleira|jarra|pote|copo|lixeira|vassoura|rodo|mop)' THEN
    SELECT id INTO v_id FROM public.offer_categories WHERE slug='casa-e-utilidades' AND active LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  IF v_title ~ '(shampoo|condicionador|hidratante|protetor solar|barbeador|aparador de pelos|escova (secadora|alisadora)|prancha de cabelo|creme (facial|corporal)|sabonete|desodorante)' THEN
    SELECT id INTO v_id FROM public.offer_categories WHERE slug='beleza' AND active LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  -- Nada casou: "Outros" (categoria de reserva) em vez de ficar sem categoria.
  SELECT id INTO v_id FROM public.offer_categories WHERE slug='outros' AND active LIMIT 1;
  RETURN v_id;
  -- auto-extra:end
$x$;
begin
  select pg_get_functiondef('public.classify_product_commercial_category(text,text)'::regprocedure) into v_def;
  if position('auto-extra:begin' in v_def) = 0 then
    v_def := replace(v_def, E'  RETURN NULL;\nEND;', v_extra || E'END;');
    if position('auto-extra:begin' in v_def) = 0 then raise exception 'não foi possível localizar o final da função de classificação'; end if;
    execute v_def;
  end if;
end
$m$;
