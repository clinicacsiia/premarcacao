-- pre-marcacao-regras-medicas.sql  (16/12/2026)  —  regras de agendamento decididas na reunião de 16/12/2026 (revisão 1.2 do registro de decisões).
-- APLICADO no banco em 16/12/2026 (migrações pre_marcacao_regras_medicas e pre_marcacao_regras_medicas_ativacao), depois de pre-marcacao-blocos-por-medica.sql; função de borda v1.7 publicada (versão 15 no Supabase); a tela sai com o PR.
--
-- ATENÇÃO (16/12/2026, depois das respostas da clínica): a função e o bloco de ativação (passo 4) abaixo já mostram o estado NOVO (Geanne com "pacientes": "todos" e sem a regra de adulto;
-- só Linley e Maira sem CNU/Promédica). No banco, essa mudança só entra com pre-marcacao-regras-medicas-respostas.sql (aplicado em 16/12/2026).
--
-- O que muda:
--  A) Config nova `medico_restricoes` = JSON {"nome da médica": {regras}}. Regras aceitas (todas opcionais; idades em anos completos NA DATA DA CONSULTA):
--       idade_min / idade_max        faixa de idade que a médica atende;
--       idade_primeira_max           teto de idade só para a PRIMEIRA consulta com a médica (acompanhados seguem em idade_max);
--       adulto_particular_a_partir   a partir desta idade só atende Particular;
--       so_particular                só atende Particular;
--       convenios_nao                lista de operadoras que NÃO atende;
--       convenios_so                 lista exclusiva de operadoras atendidas (Particular sempre permitido);
--       antecedencia                 {"dias": 10, "contem": "UNIMED", "exceto": ["UNIMED SEGUROS"]}: operadora cujo nome contém `contem` (e não contém nenhum de `exceto`)
--                                    exige que a consulta seja pelo menos `dias` dias depois de hoje (hoje = dia da solicitação);
--       limite_convenio_dia          {"max": 1, "operadoras": [...], "conjunto": false, "pacientes": "todos"}: máximo de pacientes dessas operadoras por dia com a médica;
--                                    conjunto=false conta cada operadora separada, true conta todas juntas; sem "pacientes" conta só os JÁ ACOMPANHADOS (não primeira vez),
--                                    com "pacientes": "todos" conta QUALQUER paciente (Dra. Geanne, decidido em 16/12/2026);
--       retorno_excecao              {"gratis_dias": 15, "pago_ate_dias": 30, "valor": 100}: a médica atende retorno antes do prazo da trava de retorno recente (a trava é pulada)
--                                    e o paciente recebe o aviso do valor (até 15 dias sem custo; de 16 a 30 dias R$ 100, cobrados na recepção).
--     Quem não cumpre uma regra NÃO é barrado de vez: o pedido vai para a pré-marcação com aviso (a equipe conclui), como decidido na reunião.
--     Exceção: limite_convenio_dia lotado faz o paciente escolher outro dia.
--  B) medico_restricoes_checar(...): avalia as regras acima (só leitura). Chamada pela função de borda ao marcar e ao escolher a médica.
--  C) pre_marcacao_regras (6 parâmetros): (1) devolve `blocos` também para quem não é primeira vez quando a regra da médica manda a consulta ocupar 2 horários;
--     (2) pula a trava de retorno recente para médica com `retorno_excecao`.
--  D) Ativação: configs primeira_consulta_blocos, primeira_consulta_rn_dias e medico_restricoes (valores abaixo).
--
-- Dra. Ludmila: SÓ PARTICULAR (decidido depois da reunião, em 16/12/2026; `so_particular` aplicado direto na config `medico_restricoes`).
-- NÃO decidido na reunião (configurado pela proposta): limite conjunto ou individual de Seguros Unimed/Camed da Dra. Geanne (configurado INDIVIDUAL: "conjunto": false);
-- idade de adulto da Dra. Geanne (configurado 18, a proposta do registro); marco inicial dos 10 dias do Dr. Alexandre (configurado: do dia da solicitação até a consulta).
-- Nomes: "Junieva Guanaes" do registro = JUNIEVA GOMES do Klingo; "Camila Lessa" = CAMILA CARINE SANTOS LESSA DANTAS SILVA; "Maira" = MAIRA SUELI SOUZA (conferir com a clínica).
--
-- DESFAZER: recriar pre_marcacao_regras (6 parâmetros) com a definição salva em painel_funcao_backup (passo 0);
--           drop function public.medico_restricoes_checar(text, date, text, text, date, boolean); drop function public.medico_restricao(text);
--           delete from public.config where chave = 'medico_restricoes';  (e, se quiser, as configs de blocos: ver pre-marcacao-blocos-por-medica.sql)

-- 0) Cópia da definição atual (para desfazer)
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de pre-marcacao-regras-medicas (16/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'pre_marcacao_regras';

-- 1) Regras de uma médica (nome já normalizado com norm_nome). Sem entrada / config ilegível = NULL (sem regras). Nunca derruba a marcação.
create or replace function public.medico_restricao(p_med text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; k text; x jsonb;
begin
  if p_med is null then return null; end if;
  begin
    select valor::jsonb into v from public.config where chave = 'medico_restricoes';
  exception when others then return null;
  end;
  if v is null or jsonb_typeof(v) <> 'object' then return null; end if;
  for k, x in select key, value from jsonb_each(v) loop
    if public.norm_nome(k) = p_med and jsonb_typeof(x) = 'object' then return x; end if;
  end loop;
  return null;
end $$;
revoke all on function public.medico_restricao(text) from public, anon, authenticated;
grant execute on function public.medico_restricao(text) to service_role;

-- 2) Avalia as regras da médica para este paciente, operadora e data.
--    Devolve {"bloqueia": false[, "aviso": {...}]} ou {"bloqueia": true, "motivo": "idade" | "adulto_particular" | "so_particular" | "convenio_nao_atendido" | "convenio_fora_da_lista" | "antecedencia" | "convenio_lotado", ...}.
--    p_pagador: "Particular" ou "OPERADORA#plano" (como o site manda); vazio/desconhecido = as regras de convênio não se aplicam.
--    p_data: dia da consulta (null = ainda não escolheu: antecedência e limite por dia não são avaliados). p_primeira: é a primeira consulta com a médica.
create or replace function public.medico_restricoes_checar(p_cpf text, p_nasc date, p_medico text, p_pagador text, p_data date, p_primeira boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_med text := public.norm_nome(p_medico);
  r jsonb := public.medico_restricao(public.norm_nome(p_medico));
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_ref date := coalesce(p_data, (now() at time zone 'America/Sao_Paulo')::date);
  v_idade int; v_op text; v_conhecido boolean; v_part boolean; v_lista text[]; v_ops text[]; v_n int; v_max int; v_dias int;
  v_min_i int; v_max_i int; v_chave text; v_ult date; x jsonb; v_aviso jsonb := '{}'::jsonb; v_conj boolean; v_todos boolean;
begin
  if r is null then return jsonb_build_object('bloqueia', false); end if;
  v_idade := case when p_nasc is null then null else extract(year from age(v_ref, p_nasc))::int end;
  v_op := coalesce(public.norm_nome(split_part(coalesce(p_pagador, ''), '#', 1)), '');
  v_part := v_op = 'PARTICULAR';
  v_conhecido := v_op <> '';

  -- idade
  if v_idade is not null then
    v_min_i := case when r ? 'idade_min' then (r->>'idade_min')::int end;
    v_max_i := case when r ? 'idade_max' then (r->>'idade_max')::int end;
    if coalesce(p_primeira, false) and r ? 'idade_primeira_max' then v_max_i := least((r->>'idade_primeira_max')::int, coalesce(v_max_i, 999)); end if;
    if (v_min_i is not null and v_idade < v_min_i) or (v_max_i is not null and v_idade > v_max_i) then
      return jsonb_build_object('bloqueia', true, 'motivo', 'idade', 'idade', v_idade, 'min', v_min_i, 'max', v_max_i, 'primeira', coalesce(p_primeira, false));
    end if;
    if r ? 'adulto_particular_a_partir' and v_idade >= (r->>'adulto_particular_a_partir')::int and v_conhecido and not v_part then
      return jsonb_build_object('bloqueia', true, 'motivo', 'adulto_particular', 'a_partir_de', (r->>'adulto_particular_a_partir')::int);
    end if;
  end if;

  -- convênio
  if v_conhecido and not v_part then
    if coalesce((r->>'so_particular')::boolean, false) then
      return jsonb_build_object('bloqueia', true, 'motivo', 'so_particular');
    end if;
    if jsonb_typeof(r->'convenios_nao') = 'array' then
      select coalesce(array_agg(public.norm_nome(e)), '{}') into v_lista from jsonb_array_elements_text(r->'convenios_nao') e;
      if v_op = any (v_lista) then return jsonb_build_object('bloqueia', true, 'motivo', 'convenio_nao_atendido', 'operadora', split_part(p_pagador, '#', 1)); end if;
    end if;
    if jsonb_typeof(r->'convenios_so') = 'array' then
      select coalesce(array_agg(public.norm_nome(e)), '{}') into v_lista from jsonb_array_elements_text(r->'convenios_so') e;
      if not (v_op = any (v_lista)) then return jsonb_build_object('bloqueia', true, 'motivo', 'convenio_fora_da_lista', 'operadora', split_part(p_pagador, '#', 1)); end if;
    end if;
    -- antecedência mínima para autorização prévia (só com o dia escolhido): conta do dia da solicitação (hoje) até a consulta
    x := r->'antecedencia';
    if jsonb_typeof(x) = 'object' and p_data is not null and coalesce(public.norm_nome(x->>'contem'), '') <> '' and position(public.norm_nome(x->>'contem') in v_op) > 0
       and not exists (select 1 from jsonb_array_elements_text(coalesce(x->'exceto', '[]'::jsonb)) e where coalesce(public.norm_nome(e), '') <> '' and position(public.norm_nome(e) in v_op) > 0)
       and (p_data - v_hoje) < coalesce((x->>'dias')::int, 0) then
      return jsonb_build_object('bloqueia', true, 'motivo', 'antecedencia', 'dias', (x->>'dias')::int, 'liberada_a_partir', v_hoje + (x->>'dias')::int, 'operadora', split_part(p_pagador, '#', 1));
    end if;
  end if;

  -- limite de pacientes por operadora e por dia (só com o dia escolhido). Padrão: só pacientes já acompanhados (a primeira consulta tem o limite próprio).
  -- "pacientes": "todos" (decidido em 16/12/2026 para a Dra. Geanne): vale para QUALQUER paciente, primeira vez ou não.
  x := r->'limite_convenio_dia';
  v_todos := jsonb_typeof(x) = 'object' and coalesce(x->>'pacientes', '') = 'todos';
  if jsonb_typeof(x) = 'object' and (v_todos or not coalesce(p_primeira, false)) and p_data is not null and v_conhecido then
    select coalesce(array_agg(public.norm_nome(e)), '{}') into v_ops from jsonb_array_elements_text(coalesce(x->'operadoras', '[]'::jsonb)) e;
    if v_op = any (v_ops) then
      v_max := coalesce((x->>'max')::int, 1);
      v_conj := coalesce((x->>'conjunto')::boolean, false);
      v_dias := least(greatest(coalesce((select case when valor ~ '^\d{1,4}$' then valor::int end from public.config where chave = 'primeira_consulta_dias'), 365), 1), 3650);
      select count(*) into v_n from (
        -- Klingo: uma linha por paciente com marcação ativa com a médica no dia (com "pacientes": "todos", qualquer um; senão só quem já foi atendido por ela dentro da janela da primeira consulta)
        select c.paciente_chave as k
          from public.jornada_exame e join public.jornada_card c on c.id = e.card_id
         where e.profissional is not null and public.norm_nome(e.profissional) = v_med
           and (e.agendado_para at time zone 'America/Sao_Paulo')::date = p_data
           and e.status not in ('cancelado', 'remarcado')
           and (case when v_conj then public.norm_nome(e.operadora) = any (v_ops) else public.norm_nome(e.operadora) = v_op end)
           and (v_todos or exists (select 1 from public.consulta_feita f where f.prontuario = c.paciente_chave and public.norm_nome(f.profissional) = v_med
                        and f.atendido_em > v_hoje - v_dias and f.atendido_em <= v_hoje))
         group by c.paciente_chave
        union all
        -- site: marcações (com "pacientes": "todos", todas; senão só as de 1 bloco, sem `primeira`) que o Klingo ainda não devolveu com esta médica
        select z.chave_cliente
          from public.pre_marcacao_real z
         where z.estado = 'marcado' and z.data = p_data and (v_todos or not (z.voucher2 is not null or z.primeira)) and public.norm_nome(z.profissional) = v_med
           and (case when v_conj then public.norm_nome(split_part(z.pagador, '#', 1)) = any (v_ops) else public.norm_nome(split_part(z.pagador, '#', 1)) = v_op end)
           and not exists (select 1 from public.jornada_exame e2 where e2.marcacao_id = 'm' || z.voucher and e2.profissional is not null and public.norm_nome(e2.profissional) = v_med)
      ) t;
      if v_n >= v_max then
        return jsonb_build_object('bloqueia', true, 'motivo', 'convenio_lotado', 'max', v_max, 'dia', p_data, 'operadora', split_part(p_pagador, '#', 1));
      end if;
    end if;
  end if;

  -- retorno com a médica que pode atender antes do prazo: só avisa o valor (a cobrança é na recepção)
  x := r->'retorno_excecao';
  if jsonb_typeof(x) = 'object' and p_nasc is not null then
    v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
    select max(c.atendido_em)::date into v_ult from public.consulta_feita c where c.chave = v_chave and public.norm_nome(c.profissional) = v_med and c.atendido_em <= v_hoje;
    if v_ult is not null and v_ref >= v_ult then
      v_dias := v_ref - v_ult;
      if v_dias <= coalesce((x->>'gratis_dias')::int, 15) then
        v_aviso := jsonb_build_object('aviso', jsonb_build_object('tipo', 'retorno_gratis', 'dias', v_dias, 'ultimo', v_ult, 'gratis_dias', coalesce((x->>'gratis_dias')::int, 15)));
      elsif v_dias <= coalesce((x->>'pago_ate_dias')::int, 30) then
        v_aviso := jsonb_build_object('aviso', jsonb_build_object('tipo', 'retorno_pago', 'dias', v_dias, 'ultimo', v_ult, 'de', coalesce((x->>'gratis_dias')::int, 15) + 1,
                                                                   'ate', coalesce((x->>'pago_ate_dias')::int, 30), 'valor', coalesce((x->>'valor')::numeric, 100)));
      end if;
    end if;
  end if;
  return jsonb_build_object('bloqueia', false) || v_aviso;
end $$;
revoke all on function public.medico_restricoes_checar(text, date, text, text, date, boolean) from public, anon, authenticated;
grant execute on function public.medico_restricoes_checar(text, date, text, text, date, boolean) to service_role;

-- 3) pre_marcacao_regras (6 parâmetros): igual à versão no ar, com `blocos` para quem não é primeira vez (consultas que ocupam sempre 2 horários) e a exceção de retorno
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
  elsif coalesce((p->>'blocos')::int, 0) >= 2 then   -- não é a primeira vez, mas a regra da médica manda esta consulta ocupar 2 horários (neuropediatra da Dra. Ludmila)
    v_prim := jsonb_build_object('blocos', (p->>'blocos')::int);
  end if;
  -- médica com `retorno_excecao` (Dra. Ludmila) pode atender antes do prazo: pula a trava do retorno recente (o aviso do valor vem de medico_restricoes_checar)
  if coalesce((select valor from public.config where chave = 'retorno_dias_modo'), 'nao') = 'sim' and (public.medico_restricao(v_med) -> 'retorno_excecao') is null then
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

-- 4) ATIVAÇÃO (valores da reunião de 16/12/2026). Nomes como no Klingo (a comparação ignora maiúsculas e acentos).
--    primeira_consulta_blocos: Geanne 1 horário na primeira vez; Lívia 2; Ludmila: neuropediatra (consulta 1472) 2 em TODAS as consultas e RN (até 28 dias) 2 na primeira.
insert into public.config (chave, valor) values
  ('primeira_consulta_blocos', '{"GEANNE CHRISTINA PINHEIRO": 1, "LIVIA NASCIMENTO SENA": 2, "LUDMILA MENDONÇA ROSAS CARNEIRO": {"blocos": 2, "consultas": [1472], "rn": true}}'),
  ('primeira_consulta_rn_dias', '28'),
  ('medico_restricoes', '{
  "LUDMILA MENDONÇA ROSAS CARNEIRO": {"idade_primeira_max": 13, "idade_max": 16, "so_particular": true, "retorno_excecao": {"gratis_dias": 15, "pago_ate_dias": 30, "valor": 100}},
  "ALEXANDRE MAGNO TEIXEIRA MEDEIROS": {"idade_max": 17, "antecedencia": {"dias": 10, "contem": "UNIMED", "exceto": ["UNIMED SEGUROS"]}},
  "LIVIA NASCIMENTO SENA": {"convenios_nao": ["CENTRAL NACIONAL UNIMED", "PROMEDICA"]},
  "LINLEY NATHALIE TEIXEIRA ROCHA": {"convenios_nao": ["CENTRAL NACIONAL UNIMED", "PROMEDICA"]},
  "MAIRA SUELI SOUZA": {"idade_min": 1, "convenios_nao": ["CENTRAL NACIONAL UNIMED", "PROMEDICA"]},
  "GEANNE CHRISTINA PINHEIRO": {"limite_convenio_dia": {"max": 1, "operadoras": ["UNIMED SEGUROS SAÚDE S/A", "CAMED SAUDE"], "conjunto": false, "pacientes": "todos"}},
  "FABIO SILVEIRA MATOS": {"convenios_nao": ["CASSI", "SULAMERICA", "AMIL"]},
  "THARIK MORENO BRANDÃO": {"convenios_so": ["SAUDE CAIXA", "TRT 5", "FACHESF", "GEAP", "PETROBRAS", "BRADESCO SAUDE", "BRADESCO OPERADORA", "CAMED SAUDE"]},
  "GABRIEL FERNANDO DULTRA BASTOS": {"idade_min": 2, "convenios_nao": ["CASSI", "CENTRAL NACIONAL UNIMED"]},
  "BIANCA RECAREY BARRETO": {"so_particular": true},
  "MARIANA SILVA DE OLIVEIRA": {"so_particular": true}
}')
on conflict (chave) do update set valor = excluded.valor;

-- 5) Particular (painel): a Dra. Mariana (dermatologia) passa a constar como só Particular, como a Dra. Bianca
insert into public.medico_particular (profissional) values ('MARIANA SILVA DE OLIVEIRA') on conflict do nothing;
