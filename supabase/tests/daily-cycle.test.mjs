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
create table offer_rules (id uuid primary key default gen_random_uuid(), category text);
create table products (id uuid primary key default gen_random_uuid(), marketplace_id uuid references marketplaces(id), title text, category text,
  discount_percent numeric, active boolean default true, availability_status text default 'unknown', commercial_category_id uuid);
create table offers (id uuid primary key default gen_random_uuid(), product_id uuid references products(id) on delete cascade, rule_id uuid,
  status text default 'draft', approval_status text default 'pending', affiliate_url text, scheduled_at timestamptz);
create table channel_publications (id uuid primary key default gen_random_uuid(), offer_id uuid references offers(id) on delete cascade, status text, updated_at timestamptz default now());
create table affiliate_links (id uuid primary key default gen_random_uuid(), product_id uuid references products(id) on delete cascade);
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
  assert.deepEqual(on["ofertix-shopee-sync"], ["0 0 * * *", true]);       // 21:00 São Paulo
  assert.deepEqual(on["ofertix-shopee-sync-offset"], ["30 1 * * *", true]); // 22:30 São Paulo
  assert.deepEqual(on["ofertix-daily-purge"], ["10 3 * * *", true]);        // 00:10 São Paulo
  assert.deepEqual(on["ofertix-daily-schedule"], ["20 * * * *", true]);
  assert.deepEqual(on["ofertix-publication-worker"], before["ofertix-publication-worker"]); // o worker não é tocado
  assert.equal((await one(d, "select enabled from daily_cycle_settings")).enabled, true);
  await d.exec("select daily_cycle_apply_cron(true)"); // repetir não perde as agendas originais
  await d.exec("select daily_cycle_apply_cron(false)");
  assert.deepEqual(await jobs(), before);
  assert.deepEqual(await one(d, "select enabled, purge_enabled from daily_cycle_settings"), { enabled: false, purge_enabled: false });
});
