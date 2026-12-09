-- Pré-marcação: o status do paciente passa a vir do Klingo (09/12/2026)
-- Problema: "mandei a mensagem" não quer dizer "está marcado". E quando a equipe marcava direto no Klingo, o pedido
--   continuava "aguardando a equipe" para o paciente.
-- Fluxo: entrada (relatório 14359 lido pela função de borda sync-jornada-klingo -> tabela jornada_exame, a cada ~30 s)
--   -> validação (só liga quando o telefone [hash] E o nome do paciente batem com UMA marcação de consulta criada depois do pedido)
--   -> processamento (pre_marcacao_conciliar_klingo, 1x por minuto)
--   -> persistência (colunas klingo_* em pre_marcacao; situação/horário do pedido) -> saída (pre_marcacao_consultar devolve "klingo" ao site).
-- Regras de segurança:
--   * nunca conclui "cancelado/sumiu" por AUSÊNCIA de dado; só muda o que o Klingo mostrou de fato;
--   * se houver mais de uma candidata e o horário do pedido não desempata, NÃO liga (conta como "ambíguo");
--   * pedido cancelado pelo próprio paciente nunca é reaberto;
--   * só consulta (procedimento CONSULTA*); exame não é ligado automaticamente.
-- Teste a seco (não grava nada):  select public.pre_marcacao_conciliar_klingo(false);
-- DESFAZER:
--   select cron.unschedule('pre-marcacao-conciliar');
--   drop function public.pre_marcacao_conciliar_klingo(boolean);
--   (as colunas klingo_* podem ficar; e o pre_marcacao_consultar volta à versão anterior removendo o campo 'klingo')

alter table public.pre_marcacao
  add column if not exists klingo_marcacao_id text,
  add column if not exists klingo_status text,
  add column if not exists klingo_confirm text,
  add column if not exists klingo_para timestamptz,
  add column if not exists klingo_visto_em timestamptz,
  add column if not exists klingo_origem text;

create index if not exists pre_marcacao_klingo_marcacao_idx on public.pre_marcacao (klingo_marcacao_id) where klingo_marcacao_id is not null;

create or replace function public.pre_marcacao_conciliar_klingo(p_aplicar boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t record; e record; c record;
  v_sal text := (select valor from public.config where chave = 'ia_segredo');
  v_hash text; v_slot timestamptz; v_a text[]; v_b text; v_tot integer; v_casam integer;
  v_ligados jsonb := '[]'::jsonb; v_atualizados integer := 0; v_ambiguos integer := 0; v_relig integer := 0; v_cancel integer := 0;
  v_txt text; v_novo text; v_por text := 'Klingo (automático)';
  v_para_local timestamp;
begin
  -- 1) pedido feito pelo próprio site (marcação real): o voucher é o número da marcação no Klingo -> ligação exata
  for t in
    select p.id, 'm' || r.voucher as novo
      from public.pre_marcacao p join public.pre_marcacao_real r on r.protocolo = p.protocolo
     where r.voucher is not null and p.criado_em > now() - interval '120 days'
       and p.klingo_marcacao_id is distinct from 'm' || r.voucher
       and exists (select 1 from public.jornada_exame x where x.marcacao_id = 'm' || r.voucher)
  loop
    if p_aplicar then
      update public.pre_marcacao set klingo_marcacao_id = t.novo, klingo_origem = coalesce(klingo_origem, 'site'), atualizado_em = now() where id = t.id;
    end if;
    v_relig := v_relig + 1;
  end loop;

  -- 2) pedido que a equipe atendeu direto no Klingo: telefone (hash) + nome + consulta criada depois do pedido
  for t in
    select * from public.pre_marcacao
     where tipo = 'pre_marcacao' and situacao in ('aguardando_equipe', 'vencido') and klingo_marcacao_id is null
       and criado_em > now() - interval '45 days'
       and length(regexp_replace(coalesce(telefone, ''), '\D', '', 'g')) >= 8
  loop
    v_hash := encode(sha256(convert_to(right(regexp_replace(t.telefone, '\D', '', 'g'), 8) || coalesce(v_sal, ''), 'UTF8')), 'hex');
    v_a := array(select x from unnest(string_to_array(coalesce(public.norm_nome(t.nome_paciente), ''), ' ')) x where length(x) > 2);
    if coalesce(array_length(v_a, 1), 0) = 0 then continue; end if;
    v_slot := case when t.horario_data is not null and t.horario_hora ~ '^\d{2}:\d{2}$'
                   then (t.horario_data::text || ' ' || t.horario_hora)::timestamp at time zone 'America/Sao_Paulo' end;
    select count(*), count(*) filter (where v_slot is not null and z.agendado_para = v_slot)
      into v_tot, v_casam
      from (
        select e2.marcacao_id, e2.agendado_para
          from public.jornada_paciente p
          join public.jornada_card c2 on c2.paciente_chave = p.prontuario
          join public.jornada_exame e2 on e2.card_id = c2.id
         where p.fone_chave = v_hash
           and e2.procedimento ilike 'CONSULTA%'
           and e2.status in ('agendado', 'confirmado', 'atendido', 'faltou')
           and e2.agendado_em >= t.criado_em - interval '10 minutes'
           and (string_to_array(coalesce(public.norm_nome(p.nome), ''), ' '))[1] = v_a[1]
           and (select count(*) from unnest(v_a) y where y = any (string_to_array(coalesce(public.norm_nome(p.nome), ''), ' '))) >= least(2, array_length(v_a, 1))
           and not exists (select 1 from public.pre_marcacao o where o.klingo_marcacao_id = e2.marcacao_id)
           and not exists (select 1 from public.pre_marcacao_real r where 'm' || r.voucher = e2.marcacao_id or 'm' || r.voucher2 = e2.marcacao_id)
      ) z;
    if v_tot = 0 then continue; end if;
    if v_tot > 1 and v_casam <> 1 then v_ambiguos := v_ambiguos + 1; continue; end if;

    select e2.* into e
      from public.jornada_paciente p
      join public.jornada_card c2 on c2.paciente_chave = p.prontuario
      join public.jornada_exame e2 on e2.card_id = c2.id
     where p.fone_chave = v_hash
       and e2.procedimento ilike 'CONSULTA%'
       and e2.status in ('agendado', 'confirmado', 'atendido', 'faltou')
       and e2.agendado_em >= t.criado_em - interval '10 minutes'
       and (string_to_array(coalesce(public.norm_nome(p.nome), ''), ' '))[1] = v_a[1]
       and (select count(*) from unnest(v_a) y where y = any (string_to_array(coalesce(public.norm_nome(p.nome), ''), ' '))) >= least(2, array_length(v_a, 1))
       and not exists (select 1 from public.pre_marcacao o where o.klingo_marcacao_id = e2.marcacao_id)
       and not exists (select 1 from public.pre_marcacao_real r where 'm' || r.voucher = e2.marcacao_id or 'm' || r.voucher2 = e2.marcacao_id)
       and (v_tot = 1 or e2.agendado_para = v_slot)
     order by e2.agendado_em limit 1;
    if not found then continue; end if;

    v_para_local := e.agendado_para at time zone 'America/Sao_Paulo';
    v_txt := 'Marcação encontrada no Klingo (n° ' || substr(e.marcacao_id, 2) || '): ' || to_char(v_para_local, 'DD/MM/YYYY') || ' às ' || to_char(v_para_local, 'HH24:MI') || '.';
    v_ligados := v_ligados || jsonb_build_object('protocolo', t.protocolo, 'marcacao', e.marcacao_id, 'para', v_para_local, 'status', e.status);
    if p_aplicar then
      update public.pre_marcacao
         set situacao = 'marcado', fila = 'resolvido', horario_data = v_para_local::date, horario_hora = to_char(v_para_local, 'HH24:MI'),
             pendencias = '{}', vence_em = null, agendado_em = coalesce(agendado_em, now()),
             klingo_marcacao_id = e.marcacao_id, klingo_status = e.status, klingo_confirm = e.confirm_status, klingo_para = e.agendado_para,
             klingo_visto_em = now(), klingo_origem = 'equipe_klingo',
             obs = left(concat_ws(E'\n', nullif(obs, ''), to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' · ' || v_txt), 2000),
             historico = (case when jsonb_typeof(historico) = 'array' then historico else '[]'::jsonb end)
                         || jsonb_build_array(jsonb_build_object('em', now(), 'por', v_por, 'acao', 'agendou', 'texto', v_txt)),
             atualizado_em = now()
       where id = t.id;
    end if;
  end loop;

  -- 3) pedidos já ligados: acompanha o que o Klingo mostra (confirmado, atendido, faltou, cancelado, horário trocado, remarcado)
  for t in
    select * from public.pre_marcacao
     where klingo_marcacao_id is not null and criado_em > now() - interval '120 days'
       and coalesce(klingo_status, '') not in ('atendido', 'faltou', 'cancelado')
  loop
    select * into e from public.jornada_exame where marcacao_id = t.klingo_marcacao_id;
    if not found then continue; end if;   -- sem dado não se conclui nada

    if e.status = 'remarcado' then         -- o Klingo cria uma marcação nova: procura a única sucessora
      select count(*) into v_tot
        from public.jornada_exame e2 join public.jornada_card c2 on c2.id = e2.card_id
       where c2.paciente_chave = (select c0.paciente_chave from public.jornada_card c0 where c0.id = e.card_id)
         and e2.marcacao_id <> e.marcacao_id and e2.procedimento ilike 'CONSULTA%'
         and e2.status in ('agendado', 'confirmado', 'atendido', 'faltou')
         and e2.agendado_em >= e.agendado_em
         and not exists (select 1 from public.pre_marcacao o where o.klingo_marcacao_id = e2.marcacao_id and o.id <> t.id)
         and not exists (select 1 from public.pre_marcacao_real r where 'm' || r.voucher2 = e2.marcacao_id);
      if v_tot = 1 then
        select e2.* into c
          from public.jornada_exame e2 join public.jornada_card c2 on c2.id = e2.card_id
         where c2.paciente_chave = (select c0.paciente_chave from public.jornada_card c0 where c0.id = e.card_id)
           and e2.marcacao_id <> e.marcacao_id and e2.procedimento ilike 'CONSULTA%'
           and e2.status in ('agendado', 'confirmado', 'atendido', 'faltou')
           and e2.agendado_em >= e.agendado_em
           and not exists (select 1 from public.pre_marcacao o where o.klingo_marcacao_id = e2.marcacao_id and o.id <> t.id)
           and not exists (select 1 from public.pre_marcacao_real r where 'm' || r.voucher2 = e2.marcacao_id);
        e := c;
        v_novo := e.marcacao_id;
      else
        v_novo := null;
      end if;
    else
      v_novo := null;
    end if;

    if v_novo is not null or (e.status, e.confirm_status, e.agendado_para) is distinct from (t.klingo_status, t.klingo_confirm, t.klingo_para) then
      v_para_local := e.agendado_para at time zone 'America/Sao_Paulo';
      v_txt := case
        when v_novo is not null then 'O Klingo remarcou a consulta (n° ' || substr(e.marcacao_id, 2) || '): ' || to_char(v_para_local, 'DD/MM/YYYY') || ' às ' || to_char(v_para_local, 'HH24:MI') || '.'
        when e.status = 'cancelado' then 'O Klingo mostra a marcação ' || substr(e.marcacao_id, 2) || ' CANCELADA.'
        when e.status = 'atendido' then 'O Klingo mostra o paciente ATENDIDO.'
        when e.status = 'faltou' then 'O Klingo mostra que o paciente NÃO COMPARECEU.'
        when e.agendado_para is distinct from t.klingo_para then 'O Klingo mudou o horário para ' || to_char(v_para_local, 'DD/MM/YYYY') || ' às ' || to_char(v_para_local, 'HH24:MI') || '.'
        when e.confirm_status is distinct from t.klingo_confirm and e.confirm_status = 'Confirmado' then 'O Klingo mostra a presença CONFIRMADA.'
        else null end;
      if v_novo is not null then v_relig := v_relig + 1; end if;
      if e.status = 'cancelado' then v_cancel := v_cancel + 1; end if;
      if p_aplicar then
        update public.pre_marcacao
           set klingo_marcacao_id = e.marcacao_id, klingo_status = e.status, klingo_confirm = e.confirm_status, klingo_para = e.agendado_para, klingo_visto_em = now(),
               horario_data = case when e.status in ('cancelado', 'remarcado') then horario_data else v_para_local::date end,
               horario_hora = case when e.status in ('cancelado', 'remarcado') then horario_hora else to_char(v_para_local, 'HH24:MI') end,
               situacao = case when e.status = 'cancelado' and situacao <> 'cancelado' then 'cancelado' else situacao end,
               fila = case when e.status = 'cancelado' then 'resolvido' else fila end,
               obs = case when v_txt is null then obs
                          else left(concat_ws(E'\n', nullif(obs, ''), to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' · ' || v_txt), 2000) end,
               historico = case when v_txt is null then historico
                                else (case when jsonb_typeof(historico) = 'array' then historico else '[]'::jsonb end)
                                     || jsonb_build_array(jsonb_build_object('em', now(), 'por', v_por, 'acao', 'klingo', 'texto', v_txt)) end,
               atualizado_em = now()
         where id = t.id;
      end if;
      v_atualizados := v_atualizados + 1;
    elsif p_aplicar then
      update public.pre_marcacao set klingo_visto_em = now() where id = t.id and (klingo_visto_em is null or klingo_visto_em < now() - interval '5 minutes');
    end if;
  end loop;

  return jsonb_build_object('aplicado', p_aplicar, 'ligados', v_ligados, 'ligacoes_exatas', v_relig, 'atualizados', v_atualizados, 'ambiguos', v_ambiguos, 'cancelados_no_klingo', v_cancel);
end $$;

revoke all on function public.pre_marcacao_conciliar_klingo(boolean) from public, anon, authenticated;
grant execute on function public.pre_marcacao_conciliar_klingo(boolean) to service_role;

-- O site (consulta a cada 15 s) passa a receber também o que o Klingo mostra.
create or replace function public.pre_marcacao_consultar(p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_chaves text[];
begin
  if p is null or jsonb_typeof(p) <> 'object' or length(p::text) > 8000 then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  select coalesce(array_agg(distinct k), '{}') into v_chaves
    from (select left(btrim(x), 80) k from jsonb_array_elements_text(
            case when jsonb_typeof(p->'chaves') = 'array' then p->'chaves' else '[]'::jsonb end) x
          union
          select left(btrim(coalesce(p->>'chave', '')), 80)) c
   where length(k) >= 16;
  if coalesce(array_length(v_chaves, 1), 0) = 0 or array_length(v_chaves, 1) > 30 then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'protocolo', t.protocolo,
             'tipo', t.tipo,
             'situacao', t.situacao,
             'fila', t.fila,
             'vence_em', t.vence_em,
             'atualizado_em', t.atualizado_em,
             'agendado', case when t.agendado_em is not null and t.situacao = 'marcado' and t.horario_data is not null
                              then jsonb_build_object('data', t.horario_data, 'hora', t.horario_hora, 'medico', t.medico, 'local', t.horario_local)
                              else null end,
             'klingo', case when t.klingo_marcacao_id is not null
                            then jsonb_build_object('status', t.klingo_status, 'confirmacao', t.klingo_confirm, 'origem', t.klingo_origem, 'visto_em', t.klingo_visto_em)
                            else null end) order by t.criado_em desc)
      from (select * from public.pre_marcacao where chave_cliente = any (v_chaves) order by criado_em desc limit 60) t
  ), '[]'::jsonb);
end $$;

-- 1x por minuto (a leitura do Klingo roda a cada ~30 s; o pedido muda para "marcado" em até ~1,5 min depois de a equipe marcar)
select cron.unschedule('pre-marcacao-conciliar') where exists (select 1 from cron.job where jobname = 'pre-marcacao-conciliar');
select cron.schedule('pre-marcacao-conciliar', '* * * * *', $cron$select public.pre_marcacao_conciliar_klingo()$cron$);
