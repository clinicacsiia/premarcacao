-- Pré-marcação: o painel passa a ver o 2º voucher da 1ª consulta com as médicas que exigem 2 blocos (09/12/2026)
-- Fluxo: entrada (nenhuma: os dados já estão em pre_marcacao_real.voucher2 / hora2, gravados na marcação)
--   -> processamento (nenhum: só leitura) -> saída (pre_marcacao_listar devolve voucher2 e hora2 dentro do campo "klingo"; só a equipe logada lê)
-- Por quê: a 1ª consulta com as médicas de config.primeira_consulta_medicas ocupa DOIS horários seguidos e o Klingo gera DOIS vouchers (ex.: 33412 e 33413), mas o painel mostra 1 pedido.
-- O painel usa o campo para somar os vouchers no indicador "Marcadas pelo paciente" e mostrar os dois na ficha, batendo com o relatório do Klingo.
-- Sem este SQL o painel continua funcionando: só não mostra o 2º voucher (campo ausente = "não sei").
--
-- DESFAZER: recriar pre_marcacao_listar sem  'voucher2', r.voucher2, 'hora2', r.hora2  (versão anterior em pre-marcacao-whatsapp-estado.sql).

create or replace function public.pre_marcacao_listar(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_dias integer; v_out jsonb;
begin
  if coalesce((select public.papel_atual()) in ('admin', 'atendente'), false) is false then
    raise exception 'Sem permissão para as pré-marcações.' using errcode = '42501';
  end if;
  v_dias := least(greatest(coalesce(nullif(p->>'dias', '')::integer, 30), 1), 180);
  select coalesce(jsonb_agg(x order by x.criado_em desc), '[]'::jsonb) into v_out from (
    select t.id, t.protocolo, t.origem, t.tipo, t.situacao, t.fila, t.tipo_ident, t.nome_paciente, t.responsavel, t.telefone, t.email,
           t.consulta, t.pagamento, t.convenio, t.plano, t.medico, t.horario_data, t.horario_hora, t.horario_local, t.periodo, t.dias,
           t.pendencias, t.motivo, t.carteirinha, t.vence_em, t.obs, t.atendido_em, t.agendado_em, t.historico, t.criado_em, t.atualizado_em,
           (select a.nome from public.agentes a where a.id = t.atendido_por) as atendido_por_nome,
           t.dados->>'procId' as proc_id,
           coalesce(nullif(t.dados->'busca'->>'pagador', ''), nullif(t.convenio, ''), 'Particular') as pagador,
           nullif(t.dados->'busca'->>'medicoId', '') as medico_id,
           t.dados->'paciente'->>'nascimento' as nascimento,
           (select jsonb_build_object('voucher', r.voucher, 'estado', r.estado, 'remarcacoes', r.remarcacoes, 'voucher2', r.voucher2, 'hora2', r.hora2) from public.pre_marcacao_real r where r.protocolo = t.protocolo) as klingo,
           jsonb_build_object('abertoEm', t.dados->'whatsapp'->>'abertoEm', 'enviadoEm', t.dados->'whatsapp'->>'enviadoEm') as whatsapp
      from public.pre_marcacao t
     where t.criado_em > now() - make_interval(days => v_dias) or (t.fila in ('novo', 'em_contato') and t.situacao <> 'vencido')
     order by t.criado_em desc
     limit 500
  ) x;
  return v_out;
end $$;
revoke all on function public.pre_marcacao_listar(jsonb) from public, anon;
grant execute on function public.pre_marcacao_listar(jsonb) to authenticated, service_role;
