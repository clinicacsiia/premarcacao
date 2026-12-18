-- Pré-marcação: lembretes por WhatsApp de "prazo chegando" (aviso de 6 h e aviso final de 1 h) feitos pelo n8n (18/12/2026)
-- Pedido da chefia: quem caiu na pré-marcação por FALTA DE DADOS tem 24 h para completar. Quando faltarem 6 h, o n8n manda uma
--   mensagem com o que falta; quando faltar 1 h, manda outra lembrando de voltar ao site e fazer a configuração.
-- O que já funciona sozinho NÃO muda (registro, prazo de 24 h, vencimento pela rotina pre-marcacao-vigia, botão de WhatsApp do site).
--
-- Fluxo: entrada (n8n chama a cada ~5 min pre_marcacao_lembretes_pendentes)
--   -> validação (segredo conferido dentro da função; só pedido aberto, sem atendimento da equipe, com pendência do paciente,
--                 com telefone e prazo ainda não vencido)
--   -> processamento (decide "aviso" [faltam <= pre_marcacao_whatsapp_aviso_horas, padrão 6] ou "final" [faltam <= pre_marcacao_lembrete_final_horas, padrão 1])
--   -> persistência (n8n envia o WhatsApp e SÓ DEPOIS chama pre_marcacao_lembrete_marcar; uma linha por pedido e tipo => nunca repete)
--   -> saída (texto pronto em "mensagem", telefone com 55, prazo, pendências)
--
-- Regras:
--   * "falta de dados" = pedido com pendência que SÓ o paciente resolve (pendencias não vazia). Pré-marcação que só aguarda a equipe
--     (pendencias vazia) não recebe lembrete.
--   * fila 'novo' apenas: se a equipe já está em contato (em_contato), resolveu ou descartou, não manda lembrete automático.
--   * pedido de teste (origem 'teste') não recebe.
--   * se o pedido já nasceu dentro da janela final (ex.: prazo curto), manda só o "final"; nunca manda os dois seguidos.
--   * se o n8n falhar ao enviar, o pedido NÃO é marcado e entra de novo na próxima rodada (até o prazo acabar).
--   * o segredo fica em public.config (chave pre_marcacao_lembrete_segredo). SEM o segredo cadastrado a função recusa tudo (lembretes desligados).
--
-- Ligar (uma vez, no SQL Editor; troque o texto por um segredo longo e aleatório e use o mesmo no n8n):
--   insert into public.config (chave, valor) values ('pre_marcacao_lembrete_segredo', 'COLE-AQUI-UM-SEGREDO-LONGO')
--     on conflict (chave) do update set valor = excluded.valor;
-- Desligar:  delete from public.config where chave = 'pre_marcacao_lembrete_segredo';
-- Ver o que ia sair agora, sem enviar nada:  select public.pre_marcacao_lembretes_pendentes('<o segredo>');
--
-- DESFAZER:
--   drop function public.pre_marcacao_lembretes_pendentes(text);
--   drop function public.pre_marcacao_lembrete_marcar(text, uuid, text);
--   drop function public.pre_marcacao_lembrete_segredo_ok(text);
--   drop table public.pre_marcacao_lembrete;
--   delete from public.config where chave in ('pre_marcacao_lembrete_segredo', 'pre_marcacao_lembrete_final_horas');

create table if not exists public.pre_marcacao_lembrete (
  pre_marcacao_id uuid not null references public.pre_marcacao (id) on delete cascade,
  tipo            text not null check (tipo in ('aviso', 'final')),
  enviado_em      timestamptz not null default now(),
  faltavam_min    integer,
  primary key (pre_marcacao_id, tipo)
);
comment on table public.pre_marcacao_lembrete is 'Lembretes de prazo da pré-marcação já enviados pelo WhatsApp (n8n): aviso = faltavam ~6 h, final = faltava ~1 h. Uma linha por pedido e tipo. Sem dado pessoal. Só as funções pre_marcacao_lembrete* acessam.';
alter table public.pre_marcacao_lembrete enable row level security;
revoke all on public.pre_marcacao_lembrete from public, anon, authenticated;

insert into public.config (chave, valor) values ('pre_marcacao_lembrete_final_horas', '1')
  on conflict (chave) do nothing;

-- Confere o segredo (igual e não vazio). Sem segredo cadastrado, tudo é recusado.
create or replace function public.pre_marcacao_lembrete_segredo_ok(p_segredo text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(length(c.valor), 0) >= 16 and p_segredo is not distinct from c.valor
    from (select (select valor from public.config where chave = 'pre_marcacao_lembrete_segredo') as valor) c
$$;
revoke all on function public.pre_marcacao_lembrete_segredo_ok(text) from public, anon, authenticated;

-- Quem precisa de lembrete agora (só leitura). O n8n envia o campo "mensagem" para o campo "telefone".
create or replace function public.pre_marcacao_lembretes_pendentes(p_segredo text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_aviso_h numeric; v_final_h numeric; v_out jsonb;
begin
  if not public.pre_marcacao_lembrete_segredo_ok(p_segredo) then
    raise exception 'segredo_invalido' using errcode = '42501';
  end if;
  -- janela do aviso: reaproveita o "aviso de prazo chegando" do painel (1 a 72 h, padrão 6); o final é menor (1 a 12 h, padrão 1)
  v_aviso_h := least(greatest(coalesce((select case when valor ~ '^\d{1,2}$' then valor::int end from public.config where chave = 'pre_marcacao_whatsapp_aviso_horas'), 6), 1), 72);
  v_final_h := least(greatest(coalesce((select case when valor ~ '^\d{1,2}$' then valor::int end from public.config where chave = 'pre_marcacao_lembrete_final_horas'), 1), 1), 12);
  if v_final_h >= v_aviso_h then v_final_h := 1; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'protocolo', x.protocolo, 'tipo', x.tipo,
           'telefone', x.fone, 'nome', x.primeiro, 'paciente', x.paciente, 'consulta', x.consulta,
           'pendencias', to_jsonb(x.pendencias), 'vence_em', x.vence_em, 'vence_em_texto', x.quando, 'faltam_min', x.falta_min,
           'mensagem', x.saudacao || case when x.tipo = 'final'
              then E' Falta cerca de 1 hora para o prazo da sua pré-marcação' || x.de_quem || E' (' || x.consulta || E') terminar (' || x.quando || E').\n\nVolte ao link agora e faça a configuração que falta:\n' || x.lista ||
                   E'\n\nÉ só abrir o link, tocar em *Acompanhe suas solicitações* e depois em *Completar agora*: https://clinicacsiia.github.io/premarcacao/\nDepois desse horário o pedido é cancelado e será preciso fazer uma nova pré-marcação.'
              else E' Sua pré-marcação' || x.de_quem || E' (' || x.consulta || E') ainda não foi concluída e o prazo termina em cerca de ' || x.horas_txt || E' (' || x.quando || E').\n\nFalta você informar:\n' || x.lista ||
                   E'\n\nPara completar, abra o link, toque em *Acompanhe suas solicitações* e depois em *Completar agora*: https://clinicacsiia.github.io/premarcacao/\nA pré-marcação não garante o horário. Se o prazo passar, o pedido é cancelado e será preciso fazer uma nova.'
           end
         ) order by x.vence_em), '[]'::jsonb)
    into v_out
    from (
      select s.*,
             'Olá, ' || s.primeiro || '! Aqui é da CSI – Clínica de Saúde e Imagem.' as saudacao,
             case when s.tipo_ident = 'filho' and s.paciente <> '' then ' de ' || s.paciente else '' end as de_quem,
             (select string_agg('• ' || p, E'\n') from unnest(s.pendencias) p) as lista,
             to_char(s.vence_em at time zone 'America/Bahia', 'DD/MM "às" HH24:MI') as quando,
             greatest(round(s.falta_min / 60.0), 2)::int || ' horas' as horas_txt
        from (
          select t.id, t.protocolo, t.vence_em, t.tipo_ident, t.pendencias, coalesce(nullif(t.consulta, ''), 'Consulta') as consulta,
                 coalesce(nullif(initcap(split_part(trim(coalesce(nullif(t.responsavel, ''), t.nome_paciente, '')), ' ', 1)), ''), 'tudo bem') as primeiro,
                 coalesce(nullif(initcap(split_part(trim(coalesce(t.nome_paciente, '')), ' ', 1)), ''), '') as paciente,
                 case when length(regexp_replace(t.telefone, '\D', '', 'g')) in (10, 11) then '55' || regexp_replace(t.telefone, '\D', '', 'g')
                      when length(regexp_replace(t.telefone, '\D', '', 'g')) in (12, 13) and regexp_replace(t.telefone, '\D', '', 'g') like '55%' then regexp_replace(t.telefone, '\D', '', 'g') end as fone,
                 floor(extract(epoch from (t.vence_em - now())) / 60)::int as falta_min,
                 case when t.vence_em - now() <= make_interval(hours => v_final_h::int) then 'final' else 'aviso' end as tipo
            from public.pre_marcacao t
           where t.tipo = 'pre_marcacao' and t.situacao = 'aguardando_equipe' and t.fila = 'novo' and t.origem <> 'teste'
             and coalesce(array_length(t.pendencias, 1), 0) > 0
             and t.vence_em > now() + interval '2 minutes'
             and t.vence_em - now() <= make_interval(hours => v_aviso_h::int)
        ) s
       where s.fone is not null
         and not exists (select 1 from public.pre_marcacao_lembrete l where l.pre_marcacao_id = s.id and l.tipo = s.tipo)
       limit 100
    ) x;
  return v_out;
end $$;
revoke all on function public.pre_marcacao_lembretes_pendentes(text) from public;
grant execute on function public.pre_marcacao_lembretes_pendentes(text) to anon, authenticated, service_role;

-- O n8n chama DEPOIS de enviar com sucesso. Repetir a chamada não faz mal (retorna false se já estava marcado).
create or replace function public.pre_marcacao_lembrete_marcar(p_segredo text, p_id uuid, p_tipo text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_n integer; v_vence timestamptz;
begin
  if not public.pre_marcacao_lembrete_segredo_ok(p_segredo) then
    raise exception 'segredo_invalido' using errcode = '42501';
  end if;
  if p_tipo not in ('aviso', 'final') then raise exception 'tipo_invalido' using errcode = '22023'; end if;
  select vence_em into v_vence from public.pre_marcacao where id = p_id and tipo = 'pre_marcacao';
  if not found then raise exception 'pedido_inexistente' using errcode = '22023'; end if;
  insert into public.pre_marcacao_lembrete (pre_marcacao_id, tipo, faltavam_min)
    values (p_id, p_tipo, case when v_vence is null then null else floor(extract(epoch from (v_vence - now())) / 60)::int end)
    on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;
revoke all on function public.pre_marcacao_lembrete_marcar(text, uuid, text) from public;
grant execute on function public.pre_marcacao_lembrete_marcar(text, uuid, text) to anon, authenticated, service_role;
