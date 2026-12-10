-- Reabrir pedido encerrado só porque faltava a foto da carteirinha (pedido do dono, 10/12/2026: o site deixou de pedir a carteirinha).
-- Entrada: p_id do pedido (só a equipe logada: admin/atendente) -> processamento: confere que o pedido é pré-marcação cancelada ou
-- com prazo vencido E que a ÚNICA pendência era a carteirinha -> saída: volta para "Aguardando a equipe", fila "Em contato", +24 h de prazo,
-- sem pendências, com registro no histórico. Não mexe no Klingo. Qualquer outro pedido é recusado (pedido_nao_reabrivel).
-- DESFAZER: drop function public.pre_marcacao_reabrir(uuid, text);
create or replace function public.pre_marcacao_reabrir(p_id uuid, p_motivo text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_nome text; v_texto text; v_n integer;
begin
  if coalesce((select public.papel_atual()) in ('admin', 'atendente'), false) is false then
    raise exception 'Sem permissão para as pré-marcações.' using errcode = '42501';
  end if;
  select coalesce(a.nome, 'equipe') into v_nome from public.agentes a where a.id = (select auth.uid());
  v_texto := 'Pedido reaberto pela equipe (só faltava a foto da carteirinha, que não é mais pedida)' || coalesce(nullif(': ' || left(btrim(coalesce(p_motivo, '')), 200), ': '), '') || '.';
  update public.pre_marcacao
     set situacao = 'aguardando_equipe', fila = 'em_contato', pendencias = '{}', vence_em = now() + interval '24 hours',
         atendido_em = now(), atendido_por = (select auth.uid()),
         obs = left(concat_ws(E'\n', nullif(obs, ''), to_char(now() at time zone 'America/Bahia', 'DD/MM HH24:MI') || ' · ' || v_texto), 2000),
         historico = (case when jsonb_typeof(historico) = 'array' then historico else '[]'::jsonb end)
                     || jsonb_build_array(jsonb_build_object('em', now(), 'por', v_nome, 'acao', 'reabriu', 'texto', v_texto)),
         atualizado_em = now()
   where id = p_id and tipo = 'pre_marcacao' and situacao in ('cancelado', 'vencido') and agendado_em is null
     and cardinality(pendencias) = 1 and pendencias[1] ilike '%carteirinha%'
     and not exists (select 1 from public.pre_marcacao_real r where r.protocolo = pre_marcacao.protocolo and r.estado = 'marcado');
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'pedido_nao_reabrivel' using errcode = '22023'; end if;
  return jsonb_build_object('ok', true, 'texto', v_texto);
end $$;
revoke all on function public.pre_marcacao_reabrir(uuid, text) from public, anon;
grant execute on function public.pre_marcacao_reabrir(uuid, text) to authenticated, service_role;
