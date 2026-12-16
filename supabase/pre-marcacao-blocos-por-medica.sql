-- pre-marcacao-blocos-por-medica.sql  (16/12/2026, revisado em 16/12/2026 pela reunião de regras)  —  APLICADO no banco em 16/12/2026 (migração pre_marcacao_blocos_por_medica; a ativação foi gravada junto com a de pre-marcacao-regras-medicas.sql), com a aprovação da clínica. Vem ANTES de pre-marcacao-regras-medicas.sql.
--
-- Pedido da clínica: quantos horários (blocos) a PRIMEIRA consulta ocupa passa a depender da médica (e, para a Dra. Ludmila, da consulta e da idade):
--   * Dra. Ludmila: consulta de NEUROPEDIATRA = 2 horários em TODAS as consultas (primeira ou não); RN (recém-nascido, até 28 dias) = 2 horários SÓ na primeira consulta;
--                   qualquer outra idade/consulta = 1 horário. (Decisão da reunião de 16/12/2026; a versão anterior dava 1 horário do retorno em diante, inclusive na neuropediatria.)
--   * Dra. Lívia:   toda consulta de primeira vez = 2 horários (como já era).
--   * Dra. Geanne:  primeira vez = 1 horário só, mas continua valendo o limite de 2 primeiras consultas por dia (primeira_consulta_limites, já no ar).
-- Antes: toda médica da lista primeira_consulta_medicas ocupava 2 blocos na primeira vez.
--
-- Config nova primeira_consulta_blocos = JSON {"nome da médica, como na lista": regra}:
--   regra = N                                  -> a 1ª consulta ocupa N blocos (1 ou 2), sempre;
--   regra = {"blocos": 2, "consultas": [1472], "rn": true} -> "consultas": ocupa "blocos" em TODAS as consultas desses procedimentos (primeira vez ou não);
--                                                "rn": ocupa "blocos" na PRIMEIRA consulta de um RN; fora disso, 1 bloco.
--                                                (sem "consultas" nem "rn" na regra = "blocos" só na primeira consulta, sempre.)
--   médica da lista SEM entrada na config = 2 blocos (o comportamento de antes: nada muda sem a config).
-- Config primeira_consulta_rn_dias = até quantos dias de vida o paciente é RN (padrão 28), contados até HOJE (a consulta que o paciente está pedindo).
--
-- O limite por dia/turno precisava contar do site só as marcações com voucher2 (2 blocos). Com 1 bloco (Geanne) isso deixaria as do site fora da conta até o Klingo devolver o
-- profissional (~10 min). Por isso pre_marcacao_real ganha a coluna `primeira` (a função de borda v1.6 grava true em toda primeira consulta marcada pelo site) e a contagem usa
-- (voucher2 is not null OR primeira).
--
-- DESFAZER: recriar primeira_consulta_checar (4 e 5 parâmetros) e pre_marcacao_real_gravar com as definições salvas em painel_funcao_backup (passo 0); apagar as configs novas;
--           a coluna `primeira` pode ficar (inofensiva) ou: alter table public.pre_marcacao_real drop column primeira;

-- 0) Cópia das definições atuais (para desfazer)
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de pre-marcacao-blocos-por-medica (16/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('primeira_consulta_checar', 'pre_marcacao_real_gravar');

-- 1) Coluna: a marcação do site é uma primeira consulta (conta no limite por dia/turno mesmo com 1 bloco)
alter table public.pre_marcacao_real add column if not exists primeira boolean not null default false;

-- 2) pre_marcacao_real_gravar: aceita `primeira` (igual à versão no ar, só com a coluna nova)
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
    insert into public.pre_marcacao_real (protocolo, chave_cliente, titular_id, filho_id, voucher, id_externo, voucher2, id_externo2, hora2, primeira, consulta, plano, pagador, data, hora, profissional, profissional_id, unidade, estado, remarcacoes)
    values (v_proto, v_chave, nullif(p->>'titular_id', '')::uuid, nullif(p->>'filho_id', '')::uuid, p->>'voucher', coalesce(p->>'id_externo', ''),
            nullif(p->>'voucher2', ''), nullif(p->>'id_externo2', ''), nullif(left(coalesce(p->>'hora2', ''), 5), ''), coalesce((p->>'primeira')::boolean, false),
            (p->>'consulta')::int, nullif(p->>'plano', '')::int,
            left(coalesce(p->>'pagador', ''), 80), (p->>'data')::date, left(p->>'hora', 5), left(coalesce(p->>'profissional', ''), 120), left(coalesce(p->>'profissional_id', ''), 40),
            left(coalesce(p->>'unidade', ''), 120), v_estado, coalesce((p->>'remarcacoes')::int, 0))
    on conflict (protocolo) do update set voucher = excluded.voucher, id_externo = excluded.id_externo, voucher2 = excluded.voucher2, id_externo2 = excluded.id_externo2, hora2 = excluded.hora2,
        primeira = excluded.primeira or public.pre_marcacao_real.primeira,   -- remarcar não reavalia a regra (vem false): não perde a marca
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

-- 3) Regra de blocos de uma médica (nome já normalizado com norm_nome). Sem entrada / config ilegível = {"blocos": 2} (como antes). Nunca derruba a marcação.
create or replace function public.primeira_consulta_blocos_regra(p_med text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; k text; x jsonb; n text; cons jsonb;
begin
  if p_med is null then return jsonb_build_object('blocos', 2); end if;
  begin
    select valor::jsonb into v from public.config where chave = 'primeira_consulta_blocos';
  exception when others then return jsonb_build_object('blocos', 2);
  end;
  if v is null or jsonb_typeof(v) <> 'object' then return jsonb_build_object('blocos', 2); end if;
  for k, x in select key, value from jsonb_each(v) loop
    if public.norm_nome(k) <> p_med then continue; end if;
    if jsonb_typeof(x) = 'object' then
      n := x->>'blocos';
      cons := case when jsonb_typeof(x->'consultas') = 'array' then x->'consultas' else '[]'::jsonb end;
      return jsonb_build_object('blocos', case when n = '1' then 1 else 2 end, 'consultas', cons, 'rn', coalesce(x->>'rn', 'false') = 'true');
    end if;
    n := trim(both '"' from x::text);
    return jsonb_build_object('blocos', case when n = '1' then 1 else 2 end, 'consultas', '[]'::jsonb, 'rn', false);
  end loop;
  return jsonb_build_object('blocos', 2);
end $$;
revoke all on function public.primeira_consulta_blocos_regra(text) from public, anon, authenticated;
grant execute on function public.primeira_consulta_blocos_regra(text) to service_role;

-- 4) primeira_consulta_checar (4 parâmetros): igual à versão no ar, mas `blocos` vem da regra da médica (1 ou 2) em vez de sempre 2;
--    quem NÃO é primeira vez recebe `blocos` só nas consultas que a regra manda ocupar sempre (`consultas`), sem `primeira`
create or replace function public.primeira_consulta_checar(p_cpf text, p_nasc date, p_proc integer, p_medico text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_lista text[]; v_med text; v_chave text; v_dias int; v_modo text; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
        v_reg jsonb; v_blocos int; v_rn_dias int; v_cond boolean;
begin
  v_modo := coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao');
  if v_modo not in ('sim', 'blocos') then return jsonb_build_object('bloqueia', false); end if;
  v_med := public.norm_nome(p_medico);
  v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
  v_dias := least(greatest(coalesce((select case when valor ~ '^\d{1,4}$' then valor::int end from public.config where chave = 'primeira_consulta_dias'), 90), 1), 3650);
  select coalesce(array_agg(public.norm_nome(x)) filter (where public.norm_nome(x) is not null), '{}') into v_lista
    from unnest(string_to_array(coalesce((select valor from public.config where chave = 'primeira_consulta_medicas'), ''), ';')) x;
  if v_med is null or not (v_med = any (v_lista)) then return jsonb_build_object('bloqueia', false); end if;   -- qualquer outra médica marca direto
  if v_modo = 'blocos' then v_reg := public.primeira_consulta_blocos_regra(v_med); end if;
  if exists (select 1 from public.primeira_consulta_liberada l where l.chave = v_chave)
     or exists (select 1 from public.consulta_feita c where c.chave = v_chave and public.norm_nome(c.profissional) = v_med
                 and c.atendido_em > v_hoje - v_dias and c.atendido_em <= v_hoje) then
    -- já foi atendido(a) por ela dentro da janela: não é a primeira, marca 1 horário — EXCETO nas consultas que a regra manda ocupar sempre (ex.: neuropediatra da Dra. Ludmila: 2 horários)
    if v_modo = 'blocos' and exists (select 1 from jsonb_array_elements_text(coalesce(v_reg->'consultas', '[]'::jsonb)) c where c = p_proc::text) then
      return jsonb_build_object('bloqueia', false, 'blocos', coalesce((v_reg->>'blocos')::int, 2));
    end if;
    return jsonb_build_object('bloqueia', false);
  end if;
  if v_modo = 'blocos' then
    v_blocos := coalesce((v_reg->>'blocos')::int, 2);
    -- regra com condições (consultas / rn): na primeira consulta só ocupa os blocos da regra se a consulta está na lista OU o paciente é RN; senão 1 bloco
    if jsonb_array_length(coalesce(v_reg->'consultas', '[]'::jsonb)) > 0 or coalesce((v_reg->>'rn')::boolean, false) then
      v_rn_dias := least(greatest(coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'primeira_consulta_rn_dias'), 28), 1), 90);
      v_cond := exists (select 1 from jsonb_array_elements_text(coalesce(v_reg->'consultas', '[]'::jsonb)) c where c = p_proc::text)
                or (coalesce((v_reg->>'rn')::boolean, false) and p_nasc is not null and p_nasc <= v_hoje and v_hoje - p_nasc <= v_rn_dias);
      if not v_cond then v_blocos := 1; end if;
    end if;
    return jsonb_build_object('bloqueia', false, 'primeira', true, 'blocos', v_blocos, 'dias', v_dias);
  end if;
  return jsonb_build_object('bloqueia', true, 'motivo', 'primeira_consulta', 'dias', v_dias);
end $$;
revoke all on function public.primeira_consulta_checar(text, date, integer, text) from public, anon, authenticated;
grant execute on function public.primeira_consulta_checar(text, date, integer, text) to service_role;

-- 5) primeira_consulta_checar (5 parâmetros): igual à de pre-marcacao-limite-primeira-klingo.sql; só a parte (b) muda: o site conta se tem voucher2 OU `primeira`
create or replace function public.primeira_consulta_checar(p_cpf text, p_nasc date, p_proc integer, p_medico text, p_data date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_base jsonb; v_med text; v_reg jsonb; v_lim integer; v_turno boolean; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_lot jsonb; v_dias int;
begin
  v_base := public.primeira_consulta_checar(p_cpf, p_nasc, p_proc, p_medico);
  if not coalesce((v_base->>'primeira')::boolean, false) then return v_base; end if;
  v_med := public.norm_nome(p_medico);
  v_reg := public.primeira_consulta_limite_regra(v_med);
  if v_reg is null then return v_base; end if;
  v_lim := (v_reg->>'max')::int; v_turno := v_reg->>'por' = 'turno';
  v_dias := coalesce((v_base->>'dias')::int, 365);
  select coalesce(jsonb_agg(d order by d), '[]'::jsonb) into v_lot from (
    select to_char(x.data, 'YYYY-MM-DD') || case when v_turno then case when x.manha then '/M' else '/T' end else '' end as d
      from (
        -- (a) Klingo: uma linha por pessoa e dia (com 1 ou 2 blocos = 1 primeira consulta), só quem é primeira vez com a médica
        select k.data, case when v_turno then k.hora < time '12:00' end as manha
          from (select c.paciente_chave, (e.agendado_para at time zone 'America/Sao_Paulo')::date as data, min((e.agendado_para at time zone 'America/Sao_Paulo')::time) as hora
                  from public.jornada_exame e join public.jornada_card c on c.id = e.card_id
                 where e.profissional is not null and e.agendado_para >= v_hoje::timestamp at time zone 'America/Sao_Paulo'
                   and e.status not in ('cancelado', 'remarcado') and public.norm_nome(e.profissional) = v_med
                   and not exists (select 1 from public.consulta_feita f where f.prontuario = c.paciente_chave and public.norm_nome(f.profissional) = v_med
                                    and f.atendido_em > v_hoje - v_dias and f.atendido_em <= v_hoje)
                 group by c.paciente_chave, (e.agendado_para at time zone 'America/Sao_Paulo')::date) k
        union all
        -- (b) site: primeiras consultas (2 blocos OU marcadas com `primeira`) que o Klingo ainda não devolveu com esta médica
        select r.data, case when v_turno then r.hora < '12:00' end as manha
          from public.pre_marcacao_real r
         where r.estado = 'marcado' and (r.voucher2 is not null or r.primeira) and r.data >= v_hoje and public.norm_nome(r.profissional) = v_med
           and not exists (select 1 from public.jornada_exame e where e.marcacao_id = 'm' || r.voucher and e.profissional is not null and public.norm_nome(e.profissional) = v_med)
      ) x
     group by x.data, x.manha
    having count(*) >= v_lim) q;
  return v_base || jsonb_build_object('limite_dia', v_lim, 'lotados', v_lot);
end $$;
revoke all on function public.primeira_consulta_checar(text, date, integer, text, date) from public, anon, authenticated;
grant execute on function public.primeira_consulta_checar(text, date, integer, text, date) to service_role;

-- ===== ATIVAÇÃO (JÁ APLICADA em 16/12/2026, depois de publicar a função de borda v1.7; os valores estão em pre-marcacao-regras-medicas.sql, parte 4) =====
-- Sem estas linhas nada muda (médica sem entrada = 2 blocos). Nomes EXATAMENTE como em primeira_consulta_medicas (a comparação ignora maiúsculas e acentos).
-- 1472 = "Consulta com neuropediatra". RN = até 28 dias de vida.
-- insert into public.config (chave, valor) values
--   ('primeira_consulta_blocos', '{"GEANNE CHRISTINA PINHEIRO": 1, "LIVIA NASCIMENTO SENA": 2, "LUDMILA MENDONÇA ROSAS CARNEIRO": {"blocos": 2, "consultas": [1472], "rn": true}}'),
--   ('primeira_consulta_rn_dias', '28')
-- on conflict (chave) do update set valor = excluded.valor;
-- Voltar ao que era: delete from public.config where chave in ('primeira_consulta_blocos', 'primeira_consulta_rn_dias');
