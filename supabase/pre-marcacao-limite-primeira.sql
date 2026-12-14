-- pre-marcacao-limite-primeira.sql  (14/12/2026)  —  APLICADO no banco em 14/12/2026 (migração pre_marcacao_limite_primeira_mes), com a aprovação da clínica.
--
-- O que muda: LIMITE DE PRIMEIRAS CONSULTAS POR MÊS, por médica (ex.: Dra. Geanne atende no máximo 2 pacientes de primeira vez por mês).
--  * Config nova: primeira_consulta_limites = JSON {"nome da médica, como na lista": N}. Médica fora do JSON = sem limite.
--  * Quem conta: marcações feitas PELO SITE que são "primeira consulta" (as de 2 blocos, com voucher2) e seguem marcadas (estado = 'marcado') naquele MÊS (pela data da consulta), com aquela médica.
--    Cancelou -> libera a vaga. Marcação feita direto no Klingo pela recepção NÃO entra na conta (o site não enxerga quem é primeira vez nelas).
--  * Só vale para as médicas da lista primeira_consulta_medicas, e só para quem é primeira vez com elas. Só no modo 'blocos' (o modo 'sim' já manda toda primeira consulta para a equipe).
--  * Mês lotado: a tela não mostra os dias daquele mês para quem é primeira vez com aquela médica (a função devolve a lista `lotados`, com meses 'AAAA-MM');
--    se alguém ainda tentar marcar nele (tela velha, duas pessoas ao mesmo tempo), o servidor recusa com o motivo `primeira_lotada` e a pessoa escolhe outro mês.
--  * Quem já foi atendido pela médica (não é primeira vez) NÃO é limitado.
--  * Painel: a aba "Primeira consulta" ganha "Máx. 1ª vez/mês" em cada médica da lista (vazio = sem limite).
-- Limite conhecido: duas pessoas tocando em "marcar" no mesmo instante, na última vaga, podem passar juntas (a conferência e a marcação são passos separados).
--
-- DESFAZER: update public.config set valor = '{}' where chave = 'primeira_consulta_limites';   (zera os limites, sem apagar funções)
--           ou recriar as funções com as definições salvas em painel_funcao_backup pelo passo 0.

-- 0) Cópia das definições atuais (para desfazer)
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de pre-marcacao-limite-primeira (14/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('pre_marcacao_regras', 'primeira_consulta_config_ler');

-- 1) Limite mensal de uma médica (nome já normalizado com norm_nome). NULL = sem limite. JSON quebrado = sem limite (nunca derruba a marcação).
create or replace function public.primeira_consulta_limite_mes(p_med text)
returns integer language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; k text; n text;
begin
  if p_med is null then return null; end if;
  begin
    select valor::jsonb into v from public.config where chave = 'primeira_consulta_limites';
  exception when others then return null;
  end;
  if v is null or jsonb_typeof(v) <> 'object' then return null; end if;
  for k, n in select key, value from jsonb_each_text(v) loop
    if public.norm_nome(k) = p_med and n ~ '^\d{1,3}$' and n::int >= 1 then return n::int; end if;
  end loop;
  return null;
end $$;
revoke all on function public.primeira_consulta_limite_mes(text) from public, anon, authenticated;
grant execute on function public.primeira_consulta_limite_mes(text) to service_role;

-- 2) Quantas primeiras consultas do site estão marcadas no mês da data informada com a médica (nome normalizado)
create or replace function public.primeira_consulta_marcadas_no_mes(p_med text, p_data date)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.pre_marcacao_real r
   where r.estado = 'marcado' and r.voucher2 is not null and r.data >= date_trunc('month', p_data)::date and r.data < (date_trunc('month', p_data) + interval '1 month')::date and public.norm_nome(r.profissional) = p_med
$$;
revoke all on function public.primeira_consulta_marcadas_no_mes(text, date) from public, anon, authenticated;
grant execute on function public.primeira_consulta_marcadas_no_mes(text, date) to service_role;

-- 3) primeira_consulta_checar com a data escolhida (5 parâmetros). A de 4 parâmetros continua como estava.
create or replace function public.primeira_consulta_checar(p_cpf text, p_nasc date, p_proc integer, p_medico text, p_data date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_base jsonb; v_med text; v_lim integer; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_lot jsonb;
begin
  v_base := public.primeira_consulta_checar(p_cpf, p_nasc, p_proc, p_medico);
  if not coalesce((v_base->>'primeira')::boolean, false) then return v_base; end if;   -- bloqueada, ou não é primeira vez: nada a limitar
  v_med := public.norm_nome(p_medico);
  v_lim := public.primeira_consulta_limite_mes(v_med);
  if v_lim is null then return v_base; end if;
  select coalesce(jsonb_agg(d order by d), '[]'::jsonb) into v_lot from (
    select to_char(r.data, 'YYYY-MM') as d from public.pre_marcacao_real r
     where r.estado = 'marcado' and r.voucher2 is not null and r.data >= date_trunc('month', v_hoje)::date and public.norm_nome(r.profissional) = v_med
     group by to_char(r.data, 'YYYY-MM') having count(*) >= v_lim) q;
  if p_data is not null and public.primeira_consulta_marcadas_no_mes(v_med, p_data) >= v_lim then
    return jsonb_build_object('bloqueia', true, 'motivo', 'primeira_lotada', 'limite_mes', v_lim, 'dia', p_data, 'lotados', v_lot);
  end if;
  return v_base || jsonb_build_object('limite_mes', v_lim, 'lotados', v_lot);
end $$;
revoke all on function public.primeira_consulta_checar(text, date, integer, text, date) from public, anon, authenticated;
grant execute on function public.primeira_consulta_checar(text, date, integer, text, date) to service_role;

-- 4) pre_marcacao_regras (6 parâmetros) passa a usar a versão com data e a repassar `limite_mes` e `lotados`
create or replace function public.pre_marcacao_regras(p_cpf text, p_nasc date, p_proc integer, p_medico text, p_data date, p_agendadas jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_med text; v_chave text; v_dias int; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_ref date; v_esp text[]; v_perto date; v_origem text; p jsonb; v_prim jsonb := '{}'::jsonb;
begin
  v_med := public.norm_nome(p_medico);
  v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
  v_ref := coalesce(p_data, v_hoje);
  p := public.primeira_consulta_checar(p_cpf, p_nasc, p_proc, p_medico, p_data);
  if (p->>'bloqueia')::boolean then return p; end if;
  if coalesce((p->>'primeira')::boolean, false) then
    v_prim := jsonb_build_object('primeira', true, 'blocos', coalesce((p->>'blocos')::int, 2))
              || case when p ? 'limite_mes' then jsonb_build_object('limite_mes', p->'limite_mes', 'lotados', coalesce(p->'lotados', '[]'::jsonb)) else '{}'::jsonb end;
  end if;
  if coalesce((select valor from public.config where chave = 'retorno_dias_modo'), 'nao') = 'sim' then
    v_dias := coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'retorno_dias_limite'), 30);
    if v_dias >= 1 then
      select coalesce(array_agg(distinct public.norm_nome(a.especialidade)) filter (where public.norm_nome(a.especialidade) is not null), '{}') into v_esp
        from public.catalogo_agenda a where a.procedimento_id = p_proc and a.vig_fim >= v_hoje and (v_med is null or public.norm_nome(a.profissional) = v_med);
      if cardinality(v_esp) = 0 then
        select coalesce(array_agg(distinct public.norm_nome(a.especialidade)) filter (where public.norm_nome(a.especialidade) is not null), '{}') into v_esp
          from public.catalogo_agenda a where a.procedimento_id = p_proc and a.vig_fim >= v_hoje;
      end if;
      if cardinality(v_esp) > 0 then
        select x.dia, x.origem into v_perto, v_origem from (
            select c.atendido_em as dia, c.profissional, 'feita'::text as origem
              from public.consulta_feita c
             where c.chave = v_chave and c.atendido_em <= v_hoje
            union all
            select case when g->>'data' ~ '^\d{4}-\d{2}-\d{2}' then left(g->>'data', 10)::date end, g->>'profissional', 'agendada'::text
              from jsonb_array_elements(case when jsonb_typeof(p_agendadas) = 'array' then p_agendadas else '[]'::jsonb end) g
             where coalesce(g->>'procedimento', '') ~* '^\s*consulta'
          ) x
         where x.dia is not null and abs(v_ref - x.dia) <= v_dias
           and exists (select 1 from public.catalogo_agenda a join public.catalogo_procedimento p2 on p2.id = a.procedimento_id and p2.classe = 'CONSULTAS'
                        where public.norm_nome(a.profissional) = public.norm_nome(x.profissional) and public.norm_nome(a.especialidade) = any (v_esp))
         order by abs(v_ref - x.dia) limit 1;
        if v_perto is not null then
          return jsonb_build_object('bloqueia', true, 'motivo', 'retorno_recente', 'dias_desde', abs(v_ref - v_perto), 'limite', v_dias,
                                    'ultimo', v_perto, 'origem', v_origem,
                                    'liberada_a_partir', v_perto + v_dias + 1,
                                    'liberada_ate', case when v_origem = 'agendada' then v_perto - v_dias - 1 end) || v_prim;
        end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('bloqueia', false) || v_prim;
end $$;
revoke all on function public.pre_marcacao_regras(text, date, integer, text, date, jsonb) from public, anon, authenticated;
grant execute on function public.pre_marcacao_regras(text, date, integer, text, date, jsonb) to service_role;

-- 5) Painel: ler devolve também os limites; gravar os limites é função própria (só admin; fica no registro de alterações)
create or replace function public.primeira_consulta_config_ler()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_lim jsonb;
begin
  if coalesce((select public.papel_atual()), '') not in ('admin', 'atendente') then raise exception 'Sem acesso.' using errcode = '42501'; end if;
  begin
    select valor::jsonb into v_lim from public.config where chave = 'primeira_consulta_limites';
  exception when others then v_lim := null;
  end;
  if v_lim is null or jsonb_typeof(v_lim) <> 'object' then v_lim := '{}'::jsonb; end if;
  return jsonb_build_object(
    'ligado', coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao') in ('sim', 'blocos'),
    'blocos', coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao') = 'blocos',
    'medicas', coalesce((select array_agg(trim(x)) filter (where trim(x) <> '') from unnest(string_to_array(coalesce((select valor from public.config where chave = 'primeira_consulta_medicas'), ''), ';')) x), '{}'),
    'dias', least(greatest(coalesce((select case when valor ~ '^\d{1,4}$' then valor::int end from public.config where chave = 'primeira_consulta_dias'), 90), 1), 3650),
    'limites', v_lim);
end $$;
revoke all on function public.primeira_consulta_config_ler() from public, anon;
grant execute on function public.primeira_consulta_config_ler() to authenticated;

create or replace function public.primeira_consulta_limites_gravar(p_limites jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_antes jsonb; v_novo jsonb := '{}'::jsonb; k text; n text;
begin
  if coalesce((select public.papel_atual()), '') <> 'admin' then raise exception 'Apenas administradores.' using errcode = '42501'; end if;
  if p_limites is null or jsonb_typeof(p_limites) <> 'object' then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  for k, n in select key, value from jsonb_each_text(p_limites) loop
    k := regexp_replace(trim(k), '[;\s]+', ' ', 'g');
    if k = '' or length(k) > 120 then continue; end if;
    if n !~ '^\d{1,3}$' or n::int < 1 then continue; end if;   -- vazio / zero / texto = sem limite
    v_novo := v_novo || jsonb_build_object(k, n::int);
  end loop;
  if (select count(*) from jsonb_object_keys(v_novo)) > 50 then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  v_antes := public.primeira_consulta_config_ler();
  insert into public.config (chave, valor) values ('primeira_consulta_limites', v_novo::text) on conflict (chave) do update set valor = excluded.valor;
  insert into public.org_alteracao_log (por, acao, alvo, antes, depois) values ((select auth.uid()), 'primeira_consulta_limites', 'config', v_antes, public.primeira_consulta_config_ler());
  return public.primeira_consulta_config_ler();
end $$;
revoke all on function public.primeira_consulta_limites_gravar(jsonb) from public, anon;
grant execute on function public.primeira_consulta_limites_gravar(jsonb) to authenticated;

-- ===== ATIVAÇÃO (rodar por último, depois de publicar a função de borda e a tela) =====
-- Dra. Geanne: no máximo 2 primeiras consultas por mês. A chave é o nome da médica EXATAMENTE como está na lista primeira_consulta_medicas
-- (o painel, aba Primeira consulta, faz isso sozinho; o comando abaixo é só o equivalente manual):
-- insert into public.config (chave, valor) values ('primeira_consulta_limites', '{"<nome da Dra. Geanne como na lista>": 2}') on conflict (chave) do update set valor = excluded.valor;
