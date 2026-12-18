-- ============================================================
-- Visites de l'atelier · 来访预约（免费来访 / 产品测试 / 自由创作下午）
-- 新表，不改动也不删除旧的 reservations 表。
-- 规则：一次只接待一组；至少提前 24 小时；周一、周二不开放；13h 到 19h。
-- 网上不付款，到店付款。
-- ============================================================

create table public.studio_visites (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  formule      text not null check (formule in ('visite', 'test', 'aprem')),
  jour         date not null,
  arrivee      smallint not null,              -- 预计到达，从 0 点起的分钟数（13h = 780）
  debut        smallint not null,              -- 占用开始
  fin          smallint not null check (fin > debut),
  personnes    smallint not null check (personnes between 1 and 3),
  sujet        text check (sujet in ('perles', 'feutrage', 'les_deux')),
  nom          text not null,
  email        text not null,
  telephone    text not null,
  langue       text not null default 'fr' check (langue in ('fr', 'zh', 'en')),
  statut       text not null default 'confirmee' check (statut in ('confirmee', 'annulee')),
  jeton        uuid not null unique default gen_random_uuid(),   -- 取消链接用
  rappel_le    timestamptz,
  annulee_le   timestamptz
);
create index studio_visites_jour_idx on public.studio_visites (jour) where statut = 'confirmee';

create table public.studio_fermetures (
  jour date primary key,
  note text
);
insert into public.studio_fermetures (jour, note) values
  ('2026-12-25', 'Noël'), ('2027-01-01', 'Jour de l''An');

-- 没有任何公开权限：网页只能通过 Edge Function 读写
alter table public.studio_visites enable row level security;
alter table public.studio_fermetures enable row level security;
revoke all on public.studio_visites, public.studio_fermetures from anon, authenticated;
grant select, insert, update, delete on public.studio_visites, public.studio_fermetures to service_role;

-- 已占用的时间（不含任何客户信息）
create or replace function public.visites_occupees(p_du date, p_au date)
returns jsonb language sql stable set search_path to '' as $$
  select jsonb_build_object(
    'occupe', coalesce((
      select jsonb_agg(jsonb_build_object('jour', v.jour, 'debut', v.debut, 'fin', v.fin))
        from public.studio_visites v
       where v.statut = 'confirmee' and v.jour between p_du and p_au), '[]'::jsonb),
    'ferme', coalesce((
      select jsonb_agg(distinct x.jour) from (
        select f.jour from public.studio_fermetures f where f.jour between p_du and p_au
        union
        -- 旧系统里如果还有预约，那一天整天不开放
        select r.date::date from public.reservations r
         where r.date ~ '^\d{4}-\d{2}-\d{2}$' and r.date between p_du::text and p_au::text
      ) x), '[]'::jsonb));
$$;

-- 预约：检查和写入在同一个事务里完成，两个人同时约也只会成功一个
create or replace function public.reserver_visite(
  p_formule text, p_jour date, p_arrivee integer, p_personnes integer, p_sujet text,
  p_nom text, p_email text, p_telephone text, p_langue text, p_admin boolean default false)
returns jsonb language plpgsql set search_path to '' as $$
declare
  c_tampon constant integer := 15;       -- 两组之间留 15 分钟
  v_debut integer; v_fin integer; v_max integer; v_row public.studio_visites;
  v_email text := lower(trim(coalesce(p_email, '')));
begin
  case p_formule
    when 'visite' then v_debut := p_arrivee; v_fin := p_arrivee + 30;  v_max := 1110;
    when 'test'   then v_debut := p_arrivee; v_fin := p_arrivee + 120; v_max := 1020;
    when 'aprem'  then v_debut := 780;       v_fin := 1140;            v_max := 1080;
    else return jsonb_build_object('statut', 'invalide');
  end case;
  if p_jour is null or p_arrivee is null or p_personnes is null
     or p_arrivee not between 780 and v_max or p_arrivee % 15 <> 0
     or p_personnes not between 1 and 3
     or length(trim(coalesce(p_nom, ''))) not between 1 and 100
     or (p_sujet is not null and p_sujet not in ('perles', 'feutrage', 'les_deux'))
     or p_langue is null or p_langue not in ('fr', 'zh', 'en') then
    return jsonb_build_object('statut', 'invalide');
  end if;
  if not p_admin and (length(v_email) > 200 or v_email !~ '^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$'
     or length(regexp_replace(coalesce(p_telephone, ''), '\D', '', 'g')) not between 9 and 15) then
    return jsonb_build_object('statut', 'invalide');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('studio_visites', 0));

  if not p_admin then
    if (p_jour + make_interval(mins => p_arrivee)) at time zone 'Europe/Paris' < now() + interval '24 hours' then
      return jsonb_build_object('statut', 'trop_tard');
    end if;
    if p_jour > (now() at time zone 'Europe/Paris')::date + 60 then
      return jsonb_build_object('statut', 'invalide');
    end if;
    if extract(isodow from p_jour) in (1, 2)
       or exists (select 1 from public.studio_fermetures f where f.jour = p_jour)
       or exists (select 1 from public.reservations r where r.date = p_jour::text) then
      return jsonb_build_object('statut', 'ferme');
    end if;
    -- 同一个邮箱最多同时有 2 个未来的预约，防止有人占满日历
    if (select count(*) from public.studio_visites v
         where v.email = v_email and v.statut = 'confirmee'
           and v.jour >= (now() at time zone 'Europe/Paris')::date) >= 2 then
      return jsonb_build_object('statut', 'trop_de_reservations');
    end if;
  end if;

  if exists (select 1 from public.studio_visites v
              where v.jour = p_jour and v.statut = 'confirmee'
                and v.debut < v_fin + c_tampon and v.fin + c_tampon > v_debut) then
    return jsonb_build_object('statut', 'complet');
  end if;

  insert into public.studio_visites
    (formule, jour, arrivee, debut, fin, personnes, sujet, nom, email, telephone, langue)
  values (p_formule, p_jour, p_arrivee, v_debut, v_fin, p_personnes,
          case when p_formule = 'visite' then p_sujet end,
          trim(p_nom), v_email, left(trim(coalesce(p_telephone, '')), 30), p_langue)
  returning * into v_row;
  return jsonb_build_object('statut', 'ok', 'visite', to_jsonb(v_row));
end;
$$;

-- 取消：只能取消还没开始的预约
create or replace function public.annuler_visite(p_jeton uuid)
returns jsonb language plpgsql set search_path to '' as $$
declare v_row public.studio_visites;
begin
  update public.studio_visites v
     set statut = 'annulee', annulee_le = now()
   where v.jeton = p_jeton and v.statut = 'confirmee'
     and (v.jour + make_interval(mins => v.arrivee)) at time zone 'Europe/Paris' > now()
  returning * into v_row;
  if found then return jsonb_build_object('statut', 'ok', 'visite', to_jsonb(v_row)); end if;
  if exists (select 1 from public.studio_visites v where v.jeton = p_jeton and v.statut = 'annulee') then
    return jsonb_build_object('statut', 'deja_annulee');
  end if;
  return jsonb_build_object('statut', 'introuvable');
end;
$$;

-- 取出明天需要提醒的预约，并标记为已提醒（重复调用也不会重复发）
create or replace function public.visites_a_rappeler()
returns setof public.studio_visites language sql set search_path to '' as $$
  update public.studio_visites v set rappel_le = now()
   where v.statut = 'confirmee' and v.rappel_le is null and v.email <> ''
     and v.jour = (now() at time zone 'Europe/Paris')::date + 1
     and v.created_at < now() - interval '12 hours'
  returning v.*;
$$;

revoke execute on function
  public.visites_occupees(date, date),
  public.reserver_visite(text, date, integer, integer, text, text, text, text, text, boolean),
  public.annuler_visite(uuid), public.visites_a_rappeler()
  from public, anon, authenticated;
grant execute on function
  public.visites_occupees(date, date),
  public.reserver_visite(text, date, integer, integer, text, text, text, text, text, boolean),
  public.annuler_visite(uuid), public.visites_a_rappeler()
  to service_role;
