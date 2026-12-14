-- pre-marcacao-limite-primeira-dia.sql  (14/12/2026)  —  APLICADO no banco em 14/12/2026 (migração pre_marcacao_limite_primeira_dia_turno), com a aprovação da clínica; função de borda v1.5 publicada (versão 14 no Supabase). Sem os `drop function` do passo 6 (as funções por mês ficam sem uso).
--
-- O que muda: o limite de primeiras consultas de cada médica deixa de ser POR MÊS e passa a ser POR DIA ou POR TURNO, a escolha é de cada médica.
-- Substitui o comportamento de pre-marcacao-limite-primeira.sql.
--  * Dra. Geanne: no máximo 2 primeiras consultas POR DIA.  Dra. Lívia: no máximo 2 POR TURNO (2 de manhã e 2 à tarde). Manhã = hora do 1º bloco antes das 12:00; tarde = 12:00 em diante.
--  * Config primeira_consulta_limites = JSON {"nome da médica, como na lista": valor}. valor = N (número) → N por dia (igual ao que já existia, nada a migrar);
--    valor = {"max": N, "por": "turno"} → N por turno. (Também aceita {"max": N, "por": "dia"}.)
--  * Quem conta: marcações feitas PELO SITE que são "primeira consulta" (2 blocos, com voucher2), em estado 'marcado', com aquela médica, no mesmo dia (ou dia + turno). Cancelou -> libera a vaga.
--  * Lotado: a tela esconde só o dia (ou só o turno) cheio para quem é primeira vez com a médica. A função devolve `lotados` = lista de 'AAAA-MM-DD' (dia cheio) ou 'AAAA-MM-DD/M' e 'AAAA-MM-DD/T' (manhã / tarde cheias).
--    A recusa de quem ainda tentar marcar num horário lotado (tela velha, duas pessoas ao mesmo tempo) passa a ser decidida pela função de borda (`primeira_lotada`), com base nessa lista.
--  * A chave devolvida passa de `limite_mes` para `limite_dia` (o número do limite; continua valendo por dia ou por turno, conforme a médica).
-- Limite conhecido: duas pessoas tocando em "marcar" no mesmo instante, na última vaga, podem passar juntas.
--
-- DESFAZER: recriar as funções com as definições salvas em painel_funcao_backup pelo passo 0 (e voltar a função de borda e a tela para a v1.4).

-- 0) Cópia das definições atuais (para desfazer)
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de pre-marcacao-limite-primeira-dia (14/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('pre_marcacao_regras', 'primeira_consulta_checar', 'primeira_consulta_limite_mes', 'primeira_consulta_marcadas_no_mes', 'primeira_consulta_limites_gravar');

-- 1) Regra de limite de uma médica (nome já normalizado com norm_nome): {"max": N, "por": "dia"|"turno"} ou NULL = sem limite. JSON quebrado = sem limite (nunca derruba a marcação).
create or replace function public.primeira_consulta_limite_regra(p_med text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; k text; x jsonb; n text; por text;
begin
  if p_med is null then return null; end if;
  begin
    select valor::jsonb into v from public.config where chave = 'primeira_consulta_limites';
  exception when others then return null;
  end;
  if v is null or jsonb_typeof(v) <> 'object' then return null; end if;
  for k, x in select key, value from jsonb_each(v) loop
    if public.norm_nome(k) <> p_med then continue; end if;
    if jsonb_typeof(x) = 'object' then n := x->>'max'; por := case when x->>'por' = 'turno' then 'turno' else 'dia' end;
    else n := trim(both '"' from x::text); por := 'dia'; end if;
    if n ~ '^\d{1,3}$' and n::int >= 1 then return jsonb_build_object('max', n::int, 'por', por); end if;
    return null;
  end loop;
  return null;
end $$;
revoke all on function public.primeira_consulta_limite_regra(text) from public, anon, authenticated;
grant execute on function public.primeira_consulta_limite_regra(text) to service_role;

-- 2) primeira_consulta_checar (5 parâmetros): `lotados` = dias (ou dia/turno) futuros já cheios. p_data não é mais usado aqui (a função de borda confere o horário escolhido).
create or replace function public.primeira_consulta_checar(p_cpf text, p_nasc date, p_proc integer, p_medico text, p_data date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_base jsonb; v_med text; v_reg jsonb; v_lim integer; v_turno boolean; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_lot jsonb;
begin
  v_base := public.primeira_consulta_checar(p_cpf, p_nasc, p_proc, p_medico);
  if not coalesce((v_base->>'primeira')::boolean, false) then return v_base; end if;   -- bloqueada, ou não é primeira vez: nada a limitar
  v_med := public.norm_nome(p_medico);
  v_reg := public.primeira_consulta_limite_regra(v_med);
  if v_reg is null then return v_base; end if;
  v_lim := (v_reg->>'max')::int; v_turno := v_reg->>'por' = 'turno';
  select coalesce(jsonb_agg(d order by d), '[]'::jsonb) into v_lot from (
    select to_char(x.data, 'YYYY-MM-DD') || case when v_turno then case when x.manha then '/M' else '/T' end else '' end as d
      from (select r.data, case when v_turno then r.hora < '12:00' end as manha
              from public.pre_marcacao_real r
             where r.estado = 'marcado' and r.voucher2 is not null and r.data >= v_hoje and public.norm_nome(r.profissional) = v_med) x
     group by x.data, x.manha
    having count(*) >= v_lim) q;
  return v_base || jsonb_build_object('limite_dia', v_lim, 'lotados', v_lot);
end $$;
revoke all on function public.primeira_consulta_checar(text, date, integer, text, date) from public, anon, authenticated;
grant execute on function public.primeira_consulta_checar(text, date, integer, text, date) to service_role;

-- 4) pre_marcacao_regras (6 parâmetros): repassa `limite_dia` e `lotados` (datas)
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
              || case when p ? 'limite_dia' then jsonb_build_object('limite_dia', p->'limite_dia', 'lotados', coalesce(p->'lotados', '[]'::jsonb)) else '{}'::jsonb end;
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

-- 5) Painel: gravar os limites (só admin; fica no registro de alterações). Aceita N (por dia) ou {"max": N, "por": "dia"|"turno"} para cada médica.
create or replace function public.primeira_consulta_limites_gravar(p_limites jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_antes jsonb; v_novo jsonb := '{}'::jsonb; k text; x jsonb; n text; por text;
begin
  if coalesce((select public.papel_atual()), '') <> 'admin' then raise exception 'Apenas administradores.' using errcode = '42501'; end if;
  if p_limites is null or jsonb_typeof(p_limites) <> 'object' then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  for k, x in select key, value from jsonb_each(p_limites) loop
    k := regexp_replace(trim(k), '[;\s]+', ' ', 'g');
    if k = '' or length(k) > 120 then continue; end if;
    if jsonb_typeof(x) = 'object' then n := x->>'max'; por := case when x->>'por' = 'turno' then 'turno' else 'dia' end;
    else n := trim(both '"' from x::text); por := 'dia'; end if;
    if n is null or n !~ '^\d{1,3}$' or n::int < 1 then continue; end if;   -- vazio / zero / texto = sem limite
    v_novo := v_novo || jsonb_build_object(k, case when por = 'turno' then jsonb_build_object('max', n::int, 'por', 'turno') else to_jsonb(n::int) end);
  end loop;
  if (select count(*) from jsonb_object_keys(v_novo)) > 50 then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  v_antes := public.primeira_consulta_config_ler();
  insert into public.config (chave, valor) values ('primeira_consulta_limites', v_novo::text) on conflict (chave) do update set valor = excluded.valor;
  insert into public.org_alteracao_log (por, acao, alvo, antes, depois) values ((select auth.uid()), 'primeira_consulta_limites', 'config', v_antes, public.primeira_consulta_config_ler());
  return public.primeira_consulta_config_ler();
end $$;
revoke all on function public.primeira_consulta_limites_gravar(jsonb) from public, anon;
grant execute on function public.primeira_consulta_limites_gravar(jsonb) to authenticated;

-- 6) As funções por mês deixam de ser usadas
drop function if exists public.primeira_consulta_limite_mes(text);
drop function if exists public.primeira_consulta_marcadas_no_mes(text, date);

-- ===== ATIVAÇÃO (depois de aplicar tudo acima, publicar a função de borda v1.5 e a tela) =====
-- O painel (aba Primeira consulta) grava isso sozinho; equivalente manual, com os nomes EXATAMENTE como estão na lista primeira_consulta_medicas:
-- insert into public.config (chave, valor) values ('primeira_consulta_limites', '{"<Dra. Geanne como na lista>": 2, "<Dra. Lívia como na lista>": {"max": 2, "por": "turno"}}') on conflict (chave) do update set valor = excluded.valor;
