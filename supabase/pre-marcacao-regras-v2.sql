-- pre-marcacao-regras-v2.sql  (08/12/2026)  —  NADA aqui foi aplicado no banco. Aplicar só com a aprovação da clínica, na ordem das partes A, B e C.
--
-- O que muda:
--  A) Retorno recente: o dia 30 passa a BLOQUEAR (libera a partir do dia 31); a função devolve o último atendimento/consulta marcada e a data
--     a partir da qual libera, para a tela avisar "seu último atendimento foi em X; você pode marcar a partir de Y".
--     Consultas já marcadas e ainda não realizadas (p_agendadas, vindas dos vouchers ativos do Klingo) passam a contar.
--  B) Primeira consulta, modo "blocos": em vez de mandar o pedido para a equipe, a pessoa marca direto, mas com 2 horários seguidos
--     (as médicas da lista querem 2 blocos). Quem já foi atendida pela médica dentro da janela (primeira_consulta_dias) marca 1 horário, como qualquer outra.
--     Interruptor: config primeira_consulta_modo = 'sim' (comportamento antigo: vai para a equipe) | 'blocos' (novo) | 'nao' (sem regra).
--  C) pre_marcacao_real passa a guardar o 2º voucher da marcação dupla (voucher2, id_externo2, hora2).
--  D) Consultas extras liberadas SÓ para a pré-marcação (config pre_marcacao_consultas_extra, JSON {"id da consulta": "CBOS"}).
--     Não mexe em klingo_especialidade.liberada_api, que também liga o chat (WhatsApp) a essas consultas.
--
-- DESFAZER: recriar as funções com as definições anteriores (cópias em painel_funcao_backup feitas pelo passo 0) e
--           alter table public.pre_marcacao_real drop column voucher2, drop column id_externo2, drop column hora2;
--           update public.config set valor = 'sim' where chave = 'primeira_consulta_modo'; (volta ao modo antigo)

-- 0) Cópia das definições atuais (para desfazer)
-- (a tabela public.painel_funcao_backup já existe no projeto: colunas id, nome, args, def, motivo, salvo_em)
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de pre-marcacao-regras-v2 (08/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('pre_marcacao_regras', 'primeira_consulta_checar', 'primeira_consulta_config_ler', 'primeira_consulta_config_gravar', 'pre_marcacao_real_gravar');

-- ===== PARTE C: colunas do 2º voucher =====
alter table public.pre_marcacao_real add column if not exists voucher2 text;
alter table public.pre_marcacao_real add column if not exists id_externo2 text;
alter table public.pre_marcacao_real add column if not exists hora2 text;

create or replace function public.pre_marcacao_real_gravar(p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_proto text; v_chave text; v_estado text; v_texto text; v_por text; v_real public.pre_marcacao_real;
begin
  v_proto := upper(left(btrim(coalesce(p->>'protocolo', '')), 40));
  v_chave := left(btrim(coalesce(p->>'chave', '')), 80);
  v_estado := coalesce(p->>'estado', '');
  v_texto := left(btrim(coalesce(p->>'texto', '')), 300);
  v_por := left(btrim(coalesce(nullif(p->>'por', ''), 'paciente')), 80);
  if v_proto !~ '^[A-Z0-9-]{6,40}$' or length(v_chave) < 16 or v_estado not in ('marcado', 'cancelado') then raise exception 'dados_invalidos' using errcode = '22023'; end if;

  if coalesce(p->>'modo', 'gravar') = 'gravar' then
    insert into public.pre_marcacao_real (protocolo, chave_cliente, titular_id, filho_id, voucher, id_externo, voucher2, id_externo2, hora2, consulta, plano, pagador, data, hora, profissional, profissional_id, unidade, estado, remarcacoes)
    values (v_proto, v_chave, nullif(p->>'titular_id', '')::uuid, nullif(p->>'filho_id', '')::uuid, p->>'voucher', coalesce(p->>'id_externo', ''),
            nullif(p->>'voucher2', ''), nullif(p->>'id_externo2', ''), nullif(left(coalesce(p->>'hora2', ''), 5), ''),
            (p->>'consulta')::int, nullif(p->>'plano', '')::int,
            left(coalesce(p->>'pagador', ''), 80), (p->>'data')::date, left(p->>'hora', 5), left(coalesce(p->>'profissional', ''), 120), left(coalesce(p->>'profissional_id', ''), 40),
            left(coalesce(p->>'unidade', ''), 120), v_estado, coalesce((p->>'remarcacoes')::int, 0))
    on conflict (protocolo) do update set voucher = excluded.voucher, id_externo = excluded.id_externo, voucher2 = excluded.voucher2, id_externo2 = excluded.id_externo2, hora2 = excluded.hora2,
        plano = excluded.plano, pagador = excluded.pagador, data = excluded.data, hora = excluded.hora,
        profissional = excluded.profissional, profissional_id = excluded.profissional_id, unidade = excluded.unidade, estado = excluded.estado, remarcacoes = excluded.remarcacoes, atualizado_em = now()
      where public.pre_marcacao_real.chave_cliente = excluded.chave_cliente;
  else
    update public.pre_marcacao_real set estado = v_estado, atualizado_em = now() where protocolo = v_proto and chave_cliente = v_chave;
  end if;

  select * into v_real from public.pre_marcacao_real where protocolo = v_proto and chave_cliente = v_chave;
  update public.pre_marcacao t
     set situacao = case when v_estado = 'marcado' then 'marcado' else 'cancelado' end,
         fila = case when v_estado = 'marcado' then 'resolvido' else t.fila end,
         tipo = case when v_estado = 'marcado' then 'marcacao' else t.tipo end,
         horario_data = coalesce(v_real.data, t.horario_data), horario_hora = coalesce(v_real.hora, t.horario_hora), horario_local = coalesce(v_real.unidade, t.horario_local),
         medico = coalesce(nullif(v_real.profissional, ''), t.medico), pendencias = case when v_estado = 'marcado' then '{}' else t.pendencias end,
         vence_em = case when v_estado = 'marcado' then null else t.vence_em end,
         historico = (case when jsonb_typeof(t.historico) = 'array' then t.historico else '[]'::jsonb end)
                     || case when v_texto <> '' then jsonb_build_array(jsonb_build_object('em', now(), 'por', v_por, 'acao', case when v_estado = 'marcado' then 'marcou_klingo' else 'cancelou_klingo' end, 'texto', v_texto)) else '[]'::jsonb end,
         atualizado_em = now()
   where t.protocolo = v_proto and t.chave_cliente = v_chave;
end $$;
revoke all on function public.pre_marcacao_real_gravar(jsonb) from public, anon, authenticated;
grant execute on function public.pre_marcacao_real_gravar(jsonb) to service_role;

-- ===== PARTE B: primeira consulta com o modo "blocos" =====
create or replace function public.primeira_consulta_checar(p_cpf text, p_nasc date, p_proc integer, p_medico text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_lista text[]; v_med text; v_chave text; v_dias int; v_modo text; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  v_modo := coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao');
  if v_modo not in ('sim', 'blocos') then return jsonb_build_object('bloqueia', false); end if;
  v_med := public.norm_nome(p_medico);
  v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
  v_dias := least(greatest(coalesce((select case when valor ~ '^\d{1,4}$' then valor::int end from public.config where chave = 'primeira_consulta_dias'), 90), 1), 3650);
  select coalesce(array_agg(public.norm_nome(x)) filter (where public.norm_nome(x) is not null), '{}') into v_lista
    from unnest(string_to_array(coalesce((select valor from public.config where chave = 'primeira_consulta_medicas'), ''), ';')) x;
  if v_med is null or not (v_med = any (v_lista)) then return jsonb_build_object('bloqueia', false); end if;   -- qualquer outra médica marca direto
  if exists (select 1 from public.primeira_consulta_liberada l where l.chave = v_chave)
     or exists (select 1 from public.consulta_feita c where c.chave = v_chave and public.norm_nome(c.profissional) = v_med
                 and c.atendido_em > v_hoje - v_dias and c.atendido_em <= v_hoje) then
    return jsonb_build_object('bloqueia', false);   -- já foi atendida por ela dentro da janela: não é a primeira, marca 1 horário
  end if;
  if v_modo = 'blocos' then return jsonb_build_object('bloqueia', false, 'primeira', true, 'blocos', 2, 'dias', v_dias); end if;
  return jsonb_build_object('bloqueia', true, 'motivo', 'primeira_consulta', 'dias', v_dias);
end $$;
revoke all on function public.primeira_consulta_checar(text, date, integer, text) from public, anon, authenticated;
grant execute on function public.primeira_consulta_checar(text, date, integer, text) to service_role;

-- O painel (aba "Primeira consulta") continua ligando/desligando sem apagar o modo "blocos"
create or replace function public.primeira_consulta_config_ler()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce((select public.papel_atual()), '') not in ('admin', 'atendente') then raise exception 'Sem acesso.' using errcode = '42501'; end if;
  return jsonb_build_object(
    'ligado', coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao') in ('sim', 'blocos'),
    'blocos', coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao') = 'blocos',
    'medicas', coalesce((select array_agg(trim(x)) filter (where trim(x) <> '') from unnest(string_to_array(coalesce((select valor from public.config where chave = 'primeira_consulta_medicas'), ''), ';')) x), '{}'),
    'dias', least(greatest(coalesce((select case when valor ~ '^\d{1,4}$' then valor::int end from public.config where chave = 'primeira_consulta_dias'), 90), 1), 3650));
end $$;
revoke all on function public.primeira_consulta_config_ler() from public, anon;
grant execute on function public.primeira_consulta_config_ler() to authenticated;

create or replace function public.primeira_consulta_config_gravar(p_ligado boolean, p_medicas text[], p_dias integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_antes jsonb; v_lista text; v_modo_atual text;
begin
  if coalesce((select public.papel_atual()), '') <> 'admin' then raise exception 'Apenas administradores.' using errcode = '42501'; end if;
  if p_ligado is null or p_dias is null or p_dias < 1 or p_dias > 3650 or coalesce(cardinality(p_medicas), 0) > 50 then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  select string_agg(distinct n, ';') into v_lista from (select regexp_replace(trim(x), '[;\s]+', ' ', 'g') n from unnest(coalesce(p_medicas, '{}')) x) q where n <> '' and length(n) <= 120;
  v_antes := public.primeira_consulta_config_ler();
  v_modo_atual := coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao');
  insert into public.config (chave, valor) values ('primeira_consulta_modo', case when p_ligado then (case when v_modo_atual = 'blocos' then 'blocos' else 'sim' end) else 'nao' end), ('primeira_consulta_medicas', coalesce(v_lista, '')), ('primeira_consulta_dias', p_dias::text)
    on conflict (chave) do update set valor = excluded.valor;
  insert into public.org_alteracao_log (por, acao, alvo, antes, depois) values ((select auth.uid()), 'primeira_consulta_config', 'config', v_antes, public.primeira_consulta_config_ler());
  return public.primeira_consulta_config_ler();
end $$;
revoke all on function public.primeira_consulta_config_gravar(boolean, text[], integer) from public, anon;
grant execute on function public.primeira_consulta_config_gravar(boolean, text[], integer) to authenticated;

-- ===== PARTE A: retorno recente (6 parâmetros) =====
create or replace function public.pre_marcacao_regras(p_cpf text, p_nasc date, p_proc integer, p_medico text, p_data date, p_agendadas jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_med text; v_chave text; v_dias int; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_ref date; v_esp text[]; v_perto date; v_origem text; p jsonb; v_prim jsonb := '{}'::jsonb;
begin
  v_med := public.norm_nome(p_medico);
  v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
  v_ref := coalesce(p_data, v_hoje);
  p := public.primeira_consulta_checar(p_cpf, p_nasc, p_proc, p_medico);
  if (p->>'bloqueia')::boolean then return p; end if;
  if coalesce((p->>'primeira')::boolean, false) then v_prim := jsonb_build_object('primeira', true, 'blocos', coalesce((p->>'blocos')::int, 2)); end if;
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
         where x.dia is not null and abs(v_ref - x.dia) <= v_dias      -- dia 30 BLOQUEADO (antes: < v_dias)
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

-- ===== PARTE D e ATIVAÇÃO (rodar por último, depois de publicar as funções e a tela) =====
-- Consultas extras só para a pré-marcação (cardiopediatra 416 -> CBOS 225120; gastropediatra 1471 -> 225165; ortopediatra 1474 -> 225270):
-- insert into public.config (chave, valor) values ('pre_marcacao_consultas_extra', '{"416":"225120","1471":"225165","1474":"225270"}') on conflict (chave) do update set valor = excluded.valor;
-- Primeira consulta: janela de 365 dias e modo "blocos":
-- update public.config set valor = '365' where chave = 'primeira_consulta_dias';
-- update public.config set valor = 'blocos' where chave = 'primeira_consulta_modo';
-- Voltar ao que era:
-- update public.config set valor = 'sim' where chave = 'primeira_consulta_modo'; update public.config set valor = '180' where chave = 'primeira_consulta_dias';
-- delete from public.config where chave = 'pre_marcacao_consultas_extra';
