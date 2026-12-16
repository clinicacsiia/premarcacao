-- APLICADO no banco em 16/12/2026 (migração pre_marcacao_regras_medicas_respostas).
-- pre-marcacao-regras-medicas-respostas.sql  (16/12/2026)  —  respostas da clínica às pendências das regras das médicas.
-- Depende de pre-marcacao-regras-medicas.sql (já aplicado). Só muda a função medico_restricoes_checar (nova opção "pacientes": "todos" no limite_convenio_dia) e a config medico_restricoes.
--
-- Decidido pela clínica:
--   * Dra. Geanne: 1 paciente por convênio (Seguros Unimed e Camed, cada um separado) por dia, para QUALQUER paciente (primeira vez ou não). Limite de 1ª vez continua 2 por dia.
--   * Idade: quem controla é o Klingo; a regra "adultos só Particular" (a partir de 18) da Dra. Geanne SAI da config. As demais faixas de idade ficam como estavam.
--   * Central Nacional Unimed e Promédica: não atendem só Linley e Maira (e Lívia, que já tinha a nota). Camila, Cejana, Vanessa e Junieva: sem regras (saem da config).
--   * Dra. Ludmila só Particular e Dr. Alexandre com 10 dias (Unimed menos Seguros Unimed, da solicitação até a consulta): confirmados, nada muda.
--
-- DESFAZER: recriar medico_restricoes_checar com a definição salva em painel_funcao_backup (passo 0) e voltar a config com o JSON do passo 2 de pre-marcacao-regras-medicas.sql.

-- 0) Cópia da definição atual (para desfazer)
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de pre-marcacao-regras-medicas-respostas (16/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'medico_restricoes_checar';

-- 1) Função com o limite por convênio para qualquer paciente (opção "pacientes": "todos")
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

-- 2) Config: Geanne sem a regra de adulto e com o limite para qualquer paciente; Camila, Cejana, Vanessa e Junieva sem regras; Maira sem CNU nem Promédica
update public.config
   set valor = (
     jsonb_set(
       jsonb_set(
         (valor::jsonb - 'CAMILA CARINE SANTOS LESSA DANTAS SILVA' - 'CEJANA XAVIER' - 'VANESSA REIS' - 'JUNIEVA GOMES'),
         '{GEANNE CHRISTINA PINHEIRO}',
         '{"limite_convenio_dia": {"max": 1, "operadoras": ["UNIMED SEGUROS SAÚDE S/A", "CAMED SAUDE"], "conjunto": false, "pacientes": "todos"}}'::jsonb),
       '{MAIRA SUELI SOUZA}',
       '{"idade_min": 1, "convenios_nao": ["CENTRAL NACIONAL UNIMED", "PROMEDICA"]}'::jsonb)
   )::text
 where chave = 'medico_restricoes';
