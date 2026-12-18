-- 预约截止时间：从「至少提前 24 小时」改为「前一天 20:00（巴黎时间）前」。其余规则不变。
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
    if now() at time zone 'Europe/Paris' >= (p_jour - 1) + time '20:00' then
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
