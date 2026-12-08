// Testa o SQL do ciclo diário (supabase/migrations/20261205000000_daily_offer_cycle.sql) num Postgres real em memória (PGlite),
// com um esquema reduzido das tabelas do Ofertix (mesmas chaves estrangeiras e a mesma trava de duplicados).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let PGlite = null;
try { ({ PGlite } = await import("@electric-sql/pglite")); } catch { /* sem PGlite: ignorado */ }
const migration = readFileSync(new URL("../migrations/20261205000000_daily_offer_cycle.sql", import.meta.url), "utf8");

const BASE = `
create role anon; create role authenticated; create role service_role;
create schema cron;
create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text, active boolean default true);
create function cron.alter_job(job_id bigint, schedule text default null, command text default null, active boolean default null) returns void language sql as
  $$ update cron.job set schedule = coalesce(alter_job.schedule, job.schedule), active = coalesce(alter_job.active, job.active) where jobid = job_id $$;
create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as
  $$ insert into cron.job (jobname, schedule, command) values (job_name, schedule, command) on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid $$;
create function cron.unschedule(job_id bigint) returns boolean language sql as $$ delete from cron.job where jobid = job_id returning true $$;

create table marketplaces (id uuid primary key default gen_random_uuid(), name text);
create table offer_categories (id uuid primary key default gen_random_uuid(), name text);
create table offer_rules (id uuid primary key default gen_random_uuid(), name text, category text, active boolean default true, auto_approve boolean default false, auto_approve_max_price numeric, max_price numeric, min_discount_percent numeric);
create table products (id uuid primary key default gen_random_uuid(), marketplace_id uuid references marketplaces(id), title text, category text,
  discount_percent numeric, active boolean default true, availability_status text default 'unknown', commercial_category_id uuid,
  price numeric, original_price numeric, image_url text, last_seen_at timestamptz);
create table offers (id uuid primary key default gen_random_uuid(), product_id uuid references products(id) on delete cascade, rule_id uuid,
  status text default 'draft', approval_status text default 'pending', affiliate_url text, scheduled_at timestamptz,
  price_snapshot numeric, original_price_snapshot numeric, approved_at timestamptz, approved_by uuid);
create table channel_publications (id uuid primary key default gen_random_uuid(), offer_id uuid references offers(id) on delete cascade, status text, updated_at timestamptz default now());
create table affiliate_links (id uuid primary key default gen_random_uuid(), product_id uuid references products(id) on delete cascade, affiliate_url text, status text default 'ready');
create table marketplace_listings (id uuid primary key default gen_random_uuid(), product_id uuid references products(id) on delete cascade);
create table coupons (id uuid primary key default gen_random_uuid(), coupon_code text, status text default 'pending_review');
create table coupon_publications (id uuid primary key default gen_random_uuid(), coupon_id uuid references coupons(id) on delete restrict, status text, updated_at timestamptz default now());
create table automation_runs (id uuid primary key default gen_random_uuid(), function_name text, status text, started_at timestamptz, finished_at timestamptz, duration_ms int, items_processed int, metrics jsonb default '{}');
-- a trava real de duplicados recusa com check_violation; aqui ela recusa um produto marcado
create function guard() returns trigger language plpgsql as $$ begin
  if new.status in ('approved','scheduled') and exists (select 1 from products p where p.id = new.product_id and p.title = 'DUPLICADO') then raise exception 'duplicado' using errcode = '23514'; end if; return new; end $$;
create trigger offers_guard before insert or update on offers for each row execute function guard();
insert into cron.job (jobname, schedule, active) values
  ('ofertix-mercado-livre-sync','15 */3 * * *',true), ('ofertix-mercado-livre-sync-offset','45 1-23/3 * * *',true),
  ('ofertix-shopee-sync','10 */3 * * *',true), ('ofertix-shopee-sync-offset','40 1-23/3 * * *',true), ('ofertix-publication-worker','*/30 * * * *',true);
`;

async function db() {
  const d = new PGlite();
  await d.exec(BASE);
  await d.exec(migration);
  return d;
}
const q = async (d, sql, params) => (await d.query(sql, params)).rows;
const one = async (d, sql, params) => (await q(d, sql, params))[0];

test("aplicar a migração não muda nada: ciclo e exclusões nascem desligados", { skip: !PGlite }, async () => {
  const d = await db();
  const mk = (await one(d, "insert into marketplaces (name) values ('Shopee') returning id")).id;
  const p = await one(d, "insert into products (marketplace_id, title) values ($1, 'A') returning *", [mk]);
  assert.equal((await one(d, "select publish_date from products where id = $1", [p.id])).publish_date, null);
  const s = await one(d, "select enabled, purge_enabled from daily_cycle_settings");
  assert.deepEqual(s, { enabled: false, purge_enabled: false });
  assert.equal((await one(d, "select purge_daily_cycle(true) r")).r.dry_run, true);
  const refused = (await one(d, "select purge_daily_cycle(false, true, 'APAGAR TUDO') r")).r;
  assert.equal(refused.ok, false); assert.match(refused.error, /desligadas/);
  assert.equal((await one(d, "select count(*)::int n from products")).n, 1);
});

test("registros novos entram com o dia de publicação = amanhã (ou hoje, de madrugada); ofertas herdam do produto", { skip: !PGlite }, async () => {
  const d = await db();
  await d.exec("update daily_cycle_settings set enabled = true");
  const mk = (await one(d, "insert into marketplaces (name) values ('ML') returning id")).id;
  const p = await one(d, "insert into products (marketplace_id, title) values ($1, 'A') returning id, publish_date::text pd", [mk]);
  const next = (await one(d, "select daily_cycle_next_publish_date()::text d")).d;
  const today = (await one(d, "select daily_cycle_today()::text d")).d;
  assert.equal(p.pd, next);
  assert.ok(next === today || next > today);
  // produto de "hoje" (ex.: achado de madrugada) gera oferta de hoje, não de amanhã
  await d.exec(`update products set publish_date = daily_cycle_today() where id = '${p.id}'`);
  const o = await one(d, "insert into offers (product_id) values ($1) returning publish_date::text pd", [p.id]);
  assert.equal(o.pd, today);
  // regra da madrugada
  await d.exec("update daily_cycle_settings set rollover_hour = 12");
  const early = (await one(d, "select daily_cycle_next_publish_date()::text d")).d;
  const hour = (await one(d, "select extract(hour from now() at time zone 'America/Sao_Paulo')::int h")).h;
  assert.equal(early, hour < 12 ? today : (await one(d, "select (daily_cycle_today() + 1)::text d")).d);
});

test("distribuição: só ofertas aprovadas do dia, por categoria, em intervalos iguais dentro da janela, sem tocar nas demais", { skip: !PGlite }, async () => {
  const d = await db();
  const mk = (await one(d, "insert into marketplaces (name) values ('Shopee') returning id")).id;
  // janela larga para o teste não depender da hora em que roda: hoje 00:00 a 23:59 e "agora + 5 min" como início efetivo
  await d.exec("update daily_cycle_settings set publish_window_start = '00:00', publish_window_end = '23:59:59'");
  const mkOffer = async (title, cat, disc, over = {}) => {
    const p = await one(d, "insert into products (marketplace_id, title, category, discount_percent, availability_status) values ($1,$2,$3,$4,$5) returning id", [mk, title, cat, disc, over.avail || "available"]);
    const o = await one(d, "insert into offers (product_id, approval_status, status, affiliate_url, publish_date) values ($1,$2,$3,$4,daily_cycle_today()) returning id",
      [p.id, over.approval || "approved", over.status || "approved", over.aff === undefined ? "https://x/aff" : over.aff]);
    return o.id;
  };
  const casa = [await mkOffer("c1", "Casa", 10), await mkOffer("c2", "Casa", 50), await mkOffer("c3", "Casa", 30)];
  const tech = [await mkOffer("t1", "Tech", 5)];
  const skip = [await mkOffer("pendente", "Casa", 90, { approval: "pending", status: "draft" }),
                await mkOffer("sem-link", "Casa", 90, { aff: null }),
                await mkOffer("indisponivel", "Casa", 90, { avail: "unavailable" })];
  // oferta que ficou aprovada e depois ganhou um duplicado mais barato: a trava passa a recusá-la ao agendar
  await d.exec("alter table offers disable trigger offers_guard");
  const dup = await mkOffer("DUPLICADO", "Casa", 1);
  await d.exec("alter table offers enable trigger offers_guard");

  const dry = (await one(d, "select schedule_daily_publications(null, true) r")).r;
  assert.equal(dry.dry_run, true); assert.equal(dry.would_schedule, 5); // 3 casa + 1 tech + o duplicado (a trava só age ao gravar)
  assert.equal((await one(d, "select count(*)::int n from offers where status = 'scheduled'")).n, 0);

  const r = (await one(d, "select schedule_daily_publications(null, false) r")).r;
  assert.equal(r.scheduled, 4); assert.equal(r.skipped_duplicates, 1);
  const rows = await q(d, "select o.id, o.status, o.scheduled_at, p.title from offers o join products p on p.id = o.product_id order by p.title");
  const by = Object.fromEntries(rows.map((x) => [x.title, x]));
  for (const t of ["pendente", "sem-link", "indisponivel", "DUPLICADO"]) assert.notEqual(by[t].status, "scheduled", t);
  // melhor desconto primeiro, em ordem crescente de horário, com intervalos iguais
  const slots = ["c2", "c3", "c1"].map((t) => new Date(by[t].scheduled_at).getTime());
  assert.ok(slots[0] < slots[1] && slots[1] < slots[2]);
  assert.ok(Math.abs((slots[1] - slots[0]) - (slots[2] - slots[1])) < 1000);
  assert.ok(slots[0] > Date.now() + 4 * 60_000); // nunca no passado: começa a partir de agora + 5 min
  // idempotente
  const again = (await one(d, "select schedule_daily_publications(null, false) r")).r;
  assert.equal(again.scheduled, 0);
});

test("limpeza: apaga o que é de dias anteriores (publicado ou não) em cascata e preserva hoje, amanhã e o que está publicando agora", { skip: !PGlite }, async () => {
  const d = await db();
  await d.exec("update daily_cycle_settings set purge_enabled = true");
  const mk = (await one(d, "insert into marketplaces (name) values ('ML') returning id")).id;
  const mkProduct = async (title, offset) => {
    const p = await one(d, "insert into products (marketplace_id, title, publish_date) values ($1,$2, daily_cycle_today() + $3::int) returning id", [mk, title, offset]);
    const o = await one(d, "insert into offers (product_id, publish_date) values ($1, daily_cycle_today() + $2::int) returning id", [p.id, offset]);
    await d.query("insert into affiliate_links (product_id) values ($1)", [p.id]);
    await d.query("insert into marketplace_listings (product_id) values ($1)", [p.id]);
    return { p: p.id, o: o.id };
  };
  const ontem = await mkProduct("ontem-publicado", -1);
  await d.query("insert into channel_publications (offer_id, status) values ($1,'published')", [ontem.o]);
  await mkProduct("ontem-nao-publicado", -1);
  const emAndamento = await mkProduct("ontem-publicando-agora", -1);
  await d.query("insert into channel_publications (offer_id, status) values ($1,'publishing')", [emAndamento.o]);
  await mkProduct("hoje", 0);
  await mkProduct("amanha", 1);
  await d.exec("insert into products (marketplace_id, title) select id, 'legado-sem-data' from marketplaces");

  const dry = (await one(d, "select purge_daily_cycle(true) r")).r;
  assert.deepEqual(dry.would_delete, { products: 2, offers: 2, coupons: 0 });
  assert.equal((await one(d, "select count(*)::int n from products")).n, 6); // dry run não apaga

  const r = (await one(d, "select purge_daily_cycle(false) r")).r;
  assert.deepEqual(r.deleted, { products: 2, offers: 2, coupons: 0 });
  const left = (await q(d, "select title from products order by title")).map((x) => x.title);
  assert.deepEqual(left, ["amanha", "hoje", "legado-sem-data", "ontem-publicando-agora"]);
  assert.equal((await one(d, "select count(*)::int n from affiliate_links")).n, 3); // cascata levou os links dos apagados
  assert.equal((await one(d, "select count(*)::int n from channel_publications")).n, 1);
  assert.equal((await one(d, "select count(*)::int n from automation_runs where function_name = 'daily-cycle-purge'")).n, 1);
});

test("cupons: publicações (FK restrita) saem junto e só vão cupons de dias anteriores", { skip: !PGlite }, async () => {
  const d = await db();
  await d.exec("update daily_cycle_settings set purge_enabled = true");
  const velho = await one(d, "insert into coupons (coupon_code, publish_date) values ('VELHO', daily_cycle_today() - 1) returning id");
  await d.query("insert into coupon_publications (coupon_id, status) values ($1, 'published')", [velho.id]);
  await d.exec("insert into coupons (coupon_code, publish_date) values ('NOVO', daily_cycle_today() + 1)");
  const r = (await one(d, "select purge_daily_cycle(false) r")).r;
  assert.equal(r.deleted.coupons, 1);
  assert.deepEqual((await q(d, "select coupon_code from coupons")).map((x) => x.coupon_code), ["NOVO"]);
});

test("estoque antigo (sem data): só some com purge_enabled e a confirmação exata; antes, o dry run mostra o que seria apagado", { skip: !PGlite }, async () => {
  const d = await db();
  const mk = (await one(d, "insert into marketplaces (name) values ('ML') returning id")).id;
  for (let i = 0; i < 5; i++) await d.query("insert into products (marketplace_id, title) values ($1, $2)", [mk, `legado${i}`]);
  await d.exec("insert into products (marketplace_id, title, publish_date) select id, 'do-ciclo', daily_cycle_today() + 1 from marketplaces");
  const dry = (await one(d, "select purge_daily_cycle(true, true) r")).r;
  assert.equal(dry.would_delete.products, 5);
  await d.exec("update daily_cycle_settings set purge_enabled = true");
  assert.equal((await one(d, "select purge_daily_cycle(false, true) r")).r.ok, false);
  assert.equal((await one(d, "select purge_daily_cycle(false, true, 'apagar tudo') r")).r.ok, false);
  assert.equal((await one(d, "select count(*)::int n from products")).n, 6);
  const r = (await one(d, "select purge_daily_cycle(false, true, 'APAGAR TUDO', 2) r")).r; // lotes pequenos
  assert.equal(r.deleted.products, 5);
  assert.deepEqual((await q(d, "select title from products")).map((x) => x.title), ["do-ciclo"]);
});

test("rotinas: ligar move a Shopee para a noite, desliga o Mercado Livre contínuo e agenda limpeza/distribuição; desligar devolve tudo", { skip: !PGlite }, async () => {
  const d = await db();
  const jobs = async () => Object.fromEntries((await q(d, "select jobname, schedule, active from cron.job order by jobname")).map((j) => [j.jobname, [j.schedule, j.active]]));
  const before = await jobs();
  await d.exec("select daily_cycle_apply_cron(true)");
  const on = await jobs();
  assert.equal(on["ofertix-mercado-livre-sync"][1], false);
  assert.equal(on["ofertix-mercado-livre-sync-offset"][1], false);
  assert.deepEqual(on["ofertix-shopee-sync"], ["*/20 23,0-2 * * *", true]);          // 20:00-23:50 São Paulo, a cada 20 min
  assert.deepEqual(on["ofertix-shopee-sync-offset"], ["10-59/20 23,0-2 * * *", true]); // intercalada: uma execução a cada 10 min
  assert.deepEqual(on["ofertix-daily-purge"], ["10 3 * * *", true]);        // 00:10 São Paulo
  assert.deepEqual(on["ofertix-daily-auto-approve"], ["15 * * * *", true]);   // antes da distribuição
  assert.deepEqual(on["ofertix-daily-schedule"], ["20 * * * *", true]);
  assert.deepEqual(on["ofertix-publication-worker"], before["ofertix-publication-worker"]); // o worker não é tocado
  assert.equal((await one(d, "select enabled from daily_cycle_settings")).enabled, true);
  await d.exec("select daily_cycle_apply_cron(true)"); // repetir não perde as agendas originais
  await d.exec("select daily_cycle_apply_cron(false)");
  assert.deepEqual(await jobs(), before);
  assert.deepEqual(await one(d, "select enabled, purge_enabled from daily_cycle_settings"), { enabled: false, purge_enabled: false });
});

async function seedApproval(d) {
  const mk = (await one(d, "insert into marketplaces (name) values ('Shopee') returning id")).id;
  const rule = (await one(d, "insert into offer_rules (name, category, auto_approve, auto_approve_max_price, min_discount_percent) values ('Casa','Casa',true,200,15) returning id")).id;
  const noAuto = (await one(d, "insert into offer_rules (name, category, auto_approve) values ('Manual','Manual',false) returning id")).id;
  const add = async (title, { price = 100, original = 200, rule: r = rule, link = true, img = "https://img/x.jpg", avail = "available", aff = "https://aff/" } = {}) => {
    const p = await one(d, "insert into products (marketplace_id, title, category, price, original_price, image_url, availability_status) values ($1,$2,'Casa',$3,$4,$5,$6) returning id", [mk, title, price, original, img, avail]);
    if (link) await d.query("insert into affiliate_links (product_id, affiliate_url, status) values ($1,$2,'ready')", [p.id, aff + title]);
    const o = await one(d, "insert into offers (product_id, rule_id, affiliate_url, status, approval_status, publish_date) values ($1,$2,$3,'draft','pending', daily_cycle_today()) returning id", [p.id, r, aff + title]);
    return o.id;
  };
  return { add, rule, noAuto };
}
const stat = async (d) => Object.fromEntries((await q(d, "select p.title, o.approval_status a, o.status s, o.auto_approved aa from offers o join products p on p.id = o.product_id")).map((r) => [r.title, r]));

test("aprovação automática: nasce desligada; ligada, aprova só quem cumpre todos os critérios", { skip: !PGlite }, async () => {
  const d = await db();
  const { add, noAuto } = await seedApproval(d);
  await add("bom-produto-1");                                   // 50% de desconto, tudo certo
  await add("sem-desconto-real", { price: 100, original: 100 });
  await add("desconto-pequeno-10", { price: 90, original: 100 }); // abaixo do mínimo
  await add("caro-demais-produto", { price: 300, original: 900 }); // acima do limite da regra (200)
  await add("sem-link-de-afiliado", { link: false });
  await add("sem-imagem-produto", { img: null });
  await add("indisponivel-produto", { avail: "unavailable" });
  await add("regra-manual-produto", { rule: noAuto });
  await add("curto", {});                                        // título com menos de 10 caracteres

  const off = (await one(d, "select auto_approve_daily_offers(null, false) r")).r;
  assert.equal(off.ok, false); assert.match(off.error, /desligada/);
  assert.equal((await one(d, "select auto_approve_daily_offers(null, true) r")).r.would_approve, 1);

  await d.exec("update daily_cycle_settings set auto_approve_enabled = true");
  const r = (await one(d, "select auto_approve_daily_offers(null, false) r")).r;
  assert.equal(r.approved, 1);
  const st = await stat(d);
  assert.deepEqual([st["bom-produto-1"].a, st["bom-produto-1"].s, st["bom-produto-1"].aa], ["approved", "approved", true]);
  for (const t of Object.keys(st).filter((t) => t !== "bom-produto-1")) assert.deepEqual([st[t].a, st[t].s], ["pending", "draft"], t);
  assert.equal((await one(d, "select auto_approve_daily_offers(null, false) r")).r.approved, 0); // idempotente
});

test("aprovação automática: limite por categoria e dia, melhores primeiro, contando as já aprovadas", { skip: !PGlite }, async () => {
  const d = await db();
  const { add } = await seedApproval(d);
  await d.exec("update daily_cycle_settings set auto_approve_enabled = true, daily_limit_per_category = 3");
  await add("desconto-50-produto", { price: 100, original: 200 });
  await add("desconto-70-produto", { price: 60, original: 200 });
  await add("desconto-30-produto", { price: 70, original: 100 });
  await add("desconto-25-produto", { price: 75, original: 100 });
  await d.exec("update offers set approval_status = 'approved', status = 'approved' where product_id in (select id from products where title = 'desconto-25-produto')"); // já aprovada (manual)
  const r = (await one(d, "select auto_approve_daily_offers(null, false) r")).r;
  assert.equal(r.approved, 2); // limite 3 - 1 já aprovada
  const st = await stat(d);
  assert.equal(st["desconto-70-produto"].a, "approved");
  assert.equal(st["desconto-50-produto"].a, "approved");
  assert.equal(st["desconto-30-produto"].a, "pending"); // ficou de fora do limite
});

test("produto achado de novo pela busca vira lote de amanhã (não é apagado com o lote antigo); preço atualizado não mexe", { skip: !PGlite }, async () => {
  const d = await db();
  await d.exec("update daily_cycle_settings set enabled = true");
  const mk = (await one(d, "insert into marketplaces (name) values ('Shopee') returning id")).id;
  const p = await one(d, "insert into products (marketplace_id, title, publish_date, last_seen_at) values ($1,'A', daily_cycle_today() - 1, now() - interval '1 day') returning id", [mk]);
  await d.query("update products set price = 10 where id = $1", [p.id]);
  assert.equal((await one(d, "select (publish_date < daily_cycle_today()) old from products where id = $1", [p.id])).old, true);
  await d.query("update products set last_seen_at = now() where id = $1", [p.id]);
  assert.equal((await one(d, "select (publish_date = daily_cycle_next_publish_date()) ok from products where id = $1", [p.id])).ok, true);
});
