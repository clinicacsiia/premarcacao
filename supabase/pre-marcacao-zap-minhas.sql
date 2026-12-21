-- FLUXOGRAMA: site ("Suas solicitações") -> pre_marcacao_zap_minhas(código do aparelho)
--   -> validação (aparelho conhecido e PIN destravado, como o cancelamento do site)
--   -> processamento (acha as marcações FEITAS PELO ROBÔ DO WHATSAPP, protocolo ZAP-…, que ainda estão marcadas, de hoje em diante, no MESMO telefone da conta;
--      a pessoa é achada pelo NOME do paciente do pedido: o titular ou UM filho cadastrado; nome repetido ou sem par é ignorado)
--   -> persistência (só liga a marcação à conta: preenche titular_id/filho_id de pre_marcacao_real quando estão vazios; nunca troca quem já está ligado)
--   -> saída ({ok, itens:[{protocolo, chave, pessoa, nome, consulta, pagador, data, hora, profissional, unidade, remarcacoes, dupla}]}); `dupla` = a consulta ocupa 2 horários (só cancela; para mudar, cancela e marca de novo).
-- Versão 20/12/2026 / Mudança: função NOVA. Motivo: a marcação feita pelo robô nasce sem titular_id/filho_id e com chave `zap-…` (não é a chave de nenhum aparelho),
--   então o site nunca a listava e o cancelamento do site a recusava ("pessoa_diferente"). Depois de ligada à conta, o cancelamento do site (função pre-marcacao-klingo,
--   sem nenhuma mudança) cancela ou REMARCA no Klingo e grava o resultado em pre_marcacao_real e pre_marcacao, e o robô passa a ver o novo horário (ou deixa de oferecer a consulta cancelada).
-- Segurança: o telefone do pedido tem de ser o da conta (o robô só atende pelo número do WhatsApp do paciente/responsável), a pessoa é conferida pelo nome e o código do aparelho
--   precisa estar destravado. Não devolve CPF, nascimento, voucher nem telefone. A função com a regra, sem token, é `pre_marcacao_zap_minhas_pac` (só service_role/postgres).
-- DESFAZER: drop function public.pre_marcacao_zap_minhas(text); drop function public.pre_marcacao_zap_minhas_pac(uuid, boolean);
--   (as ligações já feitas podem ficar: titular_id/filho_id preenchidos não atrapalham o robô; para soltar uma:
--    update public.pre_marcacao_real set titular_id = null, filho_id = null where protocolo = 'ZAP-…';)

create or replace function public.pre_marcacao_zap_minhas_pac(p_pac uuid, p_adotar boolean default true)
 returns jsonb
 language plpgsql
 volatile security definer
 set search_path to ''
as $function$
declare
  a public.app_paciente%rowtype; r record; v_hoje date := (now() at time zone 'America/Bahia')::date;
  v_nome text; v_eu boolean; v_n int; v_filho uuid; v_pessoa text; v_saida jsonb := '[]'::jsonb;
begin
  select * into a from public.app_paciente where id = p_pac;
  if not found or a.telefone is null then return jsonb_build_object('ok', false, 'erro', 'sessao'); end if;
  for r in
    select re.protocolo, re.chave_cliente, re.titular_id, re.filho_id, re.consulta, re.pagador, re.data, re.hora, re.profissional, re.unidade, re.remarcacoes, (re.voucher2 is not null) as dupla,
           coalesce(p.nome_paciente, p.dados -> 'paciente' ->> 'nome') as nome_pedido
      from public.pre_marcacao_real re
      join public.pre_marcacao p on p.protocolo = re.protocolo and p.chave_cliente = re.chave_cliente
     where re.protocolo like 'ZAP-%' and re.chave_cliente like 'zap-%'
       and re.estado = 'marcado' and p.situacao = 'marcado' and re.voucher is not null
       and re.data >= v_hoje
       and public.zap_tel_norm(p.telefone) = a.telefone
       and (re.titular_id is null or re.titular_id = a.id)
     order by re.data, re.hora
  loop
    v_nome := public.norm_nome(r.nome_pedido);
    if coalesce(v_nome, '') = '' then continue; end if;
    v_eu := public.norm_nome(a.nome) = v_nome;
    select count(*) into v_n from public.app_filho f where f.responsavel_id = a.id and f.removido_em is null and public.norm_nome(f.nome) = v_nome;
    if (v_eu and v_n > 0) or (not v_eu and v_n <> 1) then continue; end if;   -- ambíguo ou sem par: não liga nem mostra
    v_filho := null;
    if not v_eu then select f.id into v_filho from public.app_filho f where f.responsavel_id = a.id and f.removido_em is null and public.norm_nome(f.nome) = v_nome; end if;
    if r.titular_id is not null and r.filho_id is distinct from v_filho then continue; end if;   -- já ligada a outra pessoa
    if r.titular_id is null and p_adotar then
      update public.pre_marcacao_real set titular_id = a.id, filho_id = v_filho where protocolo = r.protocolo and titular_id is null;
    end if;
    v_pessoa := case when v_eu then 'eu' else v_filho::text end;
    v_saida := v_saida || jsonb_build_array(jsonb_build_object('protocolo', r.protocolo, 'chave', r.chave_cliente, 'pessoa', v_pessoa, 'nome', r.nome_pedido,
      'consulta', r.consulta, 'pagador', r.pagador, 'data', r.data, 'hora', r.hora, 'profissional', r.profissional, 'unidade', r.unidade,
      'remarcacoes', r.remarcacoes, 'dupla', r.dupla));
  end loop;
  return jsonb_build_object('ok', true, 'itens', v_saida);
end $function$;

create or replace function public.pre_marcacao_zap_minhas(p_token text)
 returns jsonb
 language plpgsql
 volatile security definer
 set search_path to ''
as $function$
declare s record;
begin
  select * into s from public.app_aparelho_validar(p_token);
  if s.o_erro is not null then return jsonb_build_object('ok', false, 'erro', s.o_erro); end if;
  return public.pre_marcacao_zap_minhas_pac(s.o_pac, true);
exception when others then
  return jsonb_build_object('ok', false, 'erro', 'erro');
end $function$;

revoke all on function public.pre_marcacao_zap_minhas_pac(uuid, boolean) from public, anon, authenticated;
grant execute on function public.pre_marcacao_zap_minhas_pac(uuid, boolean) to service_role;
revoke all on function public.pre_marcacao_zap_minhas(text) from public;
grant execute on function public.pre_marcacao_zap_minhas(text) to anon, authenticated, service_role;
