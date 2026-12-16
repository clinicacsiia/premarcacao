-- jornada-exame-profissional.sql  (15/12/2026)
--
-- O que muda: a tabela jornada_exame (marcações lidas do Klingo pela função de borda sync-jornada-klingo) ganha a coluna `profissional`
-- (o "Profissional" do relatório #14359). Antes o relatório trazia o profissional e a função de borda já o mandava como `q`, mas o banco o ignorava;
-- por isso não dava para contar, por médica, quem tem consulta marcada num dia (ex.: primeiras consultas da Dra. Geanne).
--
--  * jornada_klingo_lote passa a gravar `q` em jornada_exame.profissional. Sem `q` na linha (relatório sem a coluna), o banco mantém o que já tinha.
--  * Nenhuma outra regra muda. Os gatilhos de jornada_exame só reagem a status / confirmação, então preencher o profissional não dispara aviso nem conferência.
--  * Gravar só o profissional NÃO mexe em atualizado_em (a hora do "visto" não anda à toa).
--  * Preenchimento: marcações dentro da janela de leitura (rápido 3 dias / completo 60 dias, por data em que a marcação foi FEITA) recebem o profissional sozinhas
--    em até ~10 min. As já atendidas (consulta_feita) são preenchidas agora, pelo passo 3. Marcação feita há mais de 60 dias e ainda não atendida fica sem profissional.
--  * Dado de paciente: nenhum novo (é o nome do(a) médico(a)).
--
-- DESFAZER: recriar jornada_klingo_lote com a definição salva em painel_funcao_backup (passo 0) e, se quiser, `alter table public.jornada_exame drop column profissional;`.

-- 0) Cópia da definição atual (para desfazer)
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de jornada-exame-profissional (15/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'jornada_klingo_lote';

-- 1) Coluna nova
alter table public.jornada_exame add column if not exists profissional text;
create index if not exists jornada_exame_prof_data_idx on public.jornada_exame (profissional, agendado_para) where profissional is not null;

-- 2) jornada_klingo_lote: igual à anterior, mais a coluna `profissional`
create or replace function public.jornada_klingo_lote(p_linhas jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  r         jsonb;
  v_hoje    date := (now() at time zone 'America/Sao_Paulo')::date;
  v_ident   boolean := coalesce((select valor from public.config where chave = 'jornada_identidade_klingo'), 'sim') = 'sim';
  v_para    timestamptz;
  v_dia     date;
  v_unid    text;
  v_status  text;
  v_checkin timestamptz;
  v_prof    text;
  v_id      bigint;
  n_ok      integer := 0;
  n_pula    integer := 0;
  n_cards   integer := 0;
  n_mudou   integer := 0;
  n_linha   integer;
  v_canc    text[] := '{}';
  n_fecha   integer := 0;
begin
  perform set_config('jornada.sem_aviso', '1', true);
  if p_linhas is null or jsonb_typeof(p_linhas) <> 'array' then
    raise exception 'O lote precisa ser uma lista.';
  end if;
  for r in select x from jsonb_array_elements(p_linhas) x loop
    if coalesce(r ->> 'm', '') = '' or coalesce(r ->> 'p', '') = '' or coalesce(r ->> 'd', '') !~ '^\d{4}-\d{2}-\d{2}' then
      n_pula := n_pula + 1;
      continue;
    end if;
    v_para := (r ->> 'd')::timestamp at time zone 'America/Sao_Paulo';
    v_dia := (r ->> 'd')::timestamp::date;
    v_unid := public.jornada_unidade_curta(r ->> 'u');
    v_status := public.jornada_status_exame(r ->> 's', r ->> 't', r ->> 'r', r ->> 'c', v_dia, v_hoje);
    if v_status = 'cancelado' then v_canc := v_canc || (r ->> 'm'); end if;
    v_checkin := case when coalesce(r ->> 'k', '') ~ '^\d{4}-\d{2}-\d{2}' then (r ->> 'k')::timestamp at time zone 'America/Sao_Paulo' end;
    v_prof := nullif(left(trim(coalesce(r ->> 'q', '')), 120), '');

    insert into public.jornada_paciente as p (prontuario, nome, fone_chave)
    values (r ->> 'p', case when v_ident then nullif(trim(r ->> 'n'), '') end, nullif(r ->> 'f', ''))
    on conflict (prontuario) do update
      set nome = coalesce(excluded.nome, p.nome), fone_chave = coalesce(excluded.fone_chave, p.fone_chave), atualizado_em = now()
      where (p.nome, p.fone_chave) is distinct from (coalesce(excluded.nome, p.nome), coalesce(excluded.fone_chave, p.fone_chave));

    select id into v_id from public.jornada_card where paciente_chave = r ->> 'p' and data_ref = v_dia and unidade = v_unid;
    if v_id is null then
      insert into public.jornada_card (paciente_chave, data_ref, unidade, coluna)
      values (r ->> 'p', v_dia, v_unid, public.jornada_coluna_do_card(array[v_status]))
      on conflict (paciente_chave, data_ref, unidade) do nothing
      returning id into v_id;
      if v_id is not null then
        insert into public.jornada_evento (card_id, tipo, origem, para_coluna, detalhe) values (v_id, 'criado', 'klingo', public.jornada_coluna_do_card(array[v_status]), jsonb_build_object('marcacao', r ->> 'm'));
        n_cards := n_cards + 1;
      else
        select id into v_id from public.jornada_card where paciente_chave = r ->> 'p' and data_ref = v_dia and unidade = v_unid;
      end if;
    end if;

    insert into public.jornada_exame as e (card_id, marcacao_id, atendimento_id, procedimento, operadora, unidade, agendado_em, agendado_para, status, confirm_status, cancelamento_motivo, checkin_em, profissional)
    values (v_id, 'm' || (r ->> 'm'), nullif(r ->> 'a', ''), coalesce(nullif(trim(r ->> 'x'), ''), 'Procedimento não informado'), nullif(trim(r ->> 'o'), ''), v_unid,
            case when coalesce(r ->> 'e', '') ~ '^\d{4}-\d{2}-\d{2}' then (r ->> 'e')::timestamp at time zone 'America/Sao_Paulo' end, v_para,
            v_status, nullif(trim(r ->> 'c'), ''), nullif(trim(r ->> 'r'), ''), v_checkin, v_prof)
    on conflict (marcacao_id) do update
      set card_id = excluded.card_id, atendimento_id = excluded.atendimento_id, procedimento = excluded.procedimento, operadora = excluded.operadora, unidade = excluded.unidade,
          agendado_em = excluded.agendado_em, agendado_para = excluded.agendado_para, status = excluded.status, confirm_status = excluded.confirm_status,
          cancelamento_motivo = excluded.cancelamento_motivo, checkin_em = case when r ? 'k' then excluded.checkin_em else e.checkin_em end,
          profissional = case when r ? 'q' then excluded.profissional else e.profissional end,
          -- atualizado_em só anda quando algo além do profissional mudou
          atualizado_em = case when (e.card_id, e.atendimento_id, e.procedimento, e.operadora, e.unidade, e.agendado_em, e.agendado_para, e.status, e.confirm_status, e.cancelamento_motivo, e.checkin_em)
                                    is distinct from (excluded.card_id, excluded.atendimento_id, excluded.procedimento, excluded.operadora, excluded.unidade, excluded.agendado_em, excluded.agendado_para,
                                                      excluded.status, excluded.confirm_status, excluded.cancelamento_motivo, case when r ? 'k' then excluded.checkin_em else e.checkin_em end)
                               then now() else e.atualizado_em end
      where (e.card_id, e.atendimento_id, e.procedimento, e.operadora, e.unidade, e.agendado_em, e.agendado_para, e.status, e.confirm_status, e.cancelamento_motivo, e.checkin_em, e.profissional)
            is distinct from (excluded.card_id, excluded.atendimento_id, excluded.procedimento, excluded.operadora, excluded.unidade, excluded.agendado_em, excluded.agendado_para,
                              excluded.status, excluded.confirm_status, excluded.cancelamento_motivo, case when r ? 'k' then excluded.checkin_em else e.checkin_em end,
                              case when r ? 'q' then excluded.profissional else e.profissional end);
    get diagnostics n_linha = row_count;
    n_mudou := n_mudou + n_linha;
    n_ok := n_ok + 1;
  end loop;
  if coalesce(array_length(v_canc, 1), 0) > 0 then n_fecha := public.pedido_fechar_cancelado_klingo(v_canc); end if;
  return jsonb_build_object('lidas', n_ok, 'puladas', n_pula, 'cartoes_criados', n_cards, 'alteradas', n_mudou, 'pedidos_cancelados', n_fecha);
end;
$function$;

-- 3) Preenche agora o que já se sabe: consultas já atendidas (consulta_feita guarda o profissional; marcacao_id sem o 'm' do início).
update public.jornada_exame e
   set profissional = left(c.profissional, 120)
  from public.consulta_feita c
 where e.profissional is null and nullif(trim(c.profissional), '') is not null and e.marcacao_id = 'm' || c.marcacao_id;
