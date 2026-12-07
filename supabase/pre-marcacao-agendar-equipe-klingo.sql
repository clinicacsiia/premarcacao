-- Pré-marcação: a EQUIPE agenda no Klingo de verdade, pelo painel (07/12/2026)
-- Fluxo: entrada (função de borda pre-marcacao-klingo, ação agendar_equipe, com o login da equipe)
--   -> validação (só service_role executa; só devolve a pessoa se telefone E nome batem com UM único cadastro do aplicativo)
--   -> processamento (a função de borda marca no Klingo) -> persistência (pre_marcacao_real, já existente) -> saída (situação do pedido)
-- Por que existe: o pedido (pre_marcacao) não guarda a qual cadastro do aplicativo pertence; o CPF e o nascimento (que o Klingo exige)
--   ficam em app_paciente / app_filho. Quem marca sozinho usa o código do aparelho; a equipe não tem esse código, então o pedido é ligado ao cadastro
--   pelo telefone + nome do paciente. Se não achar exatamente 1 cadastro, devolve erro e a função de borda NÃO marca nada.
--
-- DESFAZER (não apaga marcações já feitas no Klingo):
--   drop function public.pre_marcacao_identidade_pedido(text); drop function public.pre_marcacao_nome_norm(text);

create or replace function public.pre_marcacao_nome_norm(p text)
returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(translate(lower(coalesce(p, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '\s+', ' ', 'g'))
$$;

create or replace function public.pre_marcacao_identidade_pedido(p_protocolo text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  t public.pre_marcacao; r public.pre_marcacao_real; a public.app_paciente; f public.app_filho;
  v_tel text; v_nome text; v_n integer; v_ids uuid[];
begin
  select * into t from public.pre_marcacao where protocolo = upper(btrim(coalesce(p_protocolo, '')));
  if not found then return jsonb_build_object('ok', false, 'erro', 'pedido'); end if;
  v_nome := public.pre_marcacao_nome_norm(t.nome_paciente);
  v_tel := right(regexp_replace(coalesce(t.telefone, ''), '\D', '', 'g'), 10);
  if length(v_nome) < 3 then return jsonb_build_object('ok', false, 'erro', 'nao_identificado'); end if;

  -- 1) pedido que já teve marcação real: a pessoa é a que o servidor guardou
  select * into r from public.pre_marcacao_real where protocolo = t.protocolo and titular_id is not null;
  if found then
    select * into a from public.app_paciente where id = r.titular_id;
    if r.filho_id is not null then select * into f from public.app_filho where id = r.filho_id and responsavel_id = r.titular_id; end if;
  else
    -- 2) senão, telefone + nome do paciente (precisa dar exatamente 1 cadastro)
    if length(v_tel) < 10 then return jsonb_build_object('ok', false, 'erro', 'nao_identificado'); end if;
    if t.tipo_ident = 'filho' then
      select array_agg(x.id), count(*) into v_ids, v_n from public.app_filho x join public.app_paciente p on p.id = x.responsavel_id
       where x.removido_em is null and right(regexp_replace(coalesce(p.telefone, ''), '\D', '', 'g'), 10) = v_tel and public.pre_marcacao_nome_norm(x.nome) = v_nome;
      if v_n = 0 then return jsonb_build_object('ok', false, 'erro', 'nao_identificado'); end if;
      if v_n > 1 then return jsonb_build_object('ok', false, 'erro', 'ambiguo'); end if;
      select * into f from public.app_filho where id = v_ids[1];
      select * into a from public.app_paciente where id = f.responsavel_id;
    else
      select array_agg(p.id), count(*) into v_ids, v_n from public.app_paciente p
       where right(regexp_replace(coalesce(p.telefone, ''), '\D', '', 'g'), 10) = v_tel and public.pre_marcacao_nome_norm(p.nome) = v_nome;
      if v_n = 0 then return jsonb_build_object('ok', false, 'erro', 'nao_identificado'); end if;
      if v_n > 1 then return jsonb_build_object('ok', false, 'erro', 'ambiguo'); end if;
      select * into a from public.app_paciente where id = v_ids[1];
    end if;
  end if;
  if a.id is null then return jsonb_build_object('ok', false, 'erro', 'nao_identificado'); end if;

  if f.id is not null then   -- mesmo formato de pre_marcacao_identidade (a do código do aparelho)
    return jsonb_build_object('ok', true, 'titular_id', a.id, 'filho_id', f.id, 'nome', f.nome, 'nascimento', f.nascimento, 'cpf', f.cpf,
      'sexo', f.sexo, 'mae', f.mae, 'telefone', a.telefone, 'email', a.email, 'cpf_compartilhado', (f.cpf is not null and a.cpf is not null and f.cpf = a.cpf),
      'repetido_com', case when f.cpf is not null then public.app_cpf_repetido_com(a.id, f.id::text, f.cpf) end, 'chave', t.chave_cliente, 'situacao', t.situacao);
  end if;
  return jsonb_build_object('ok', true, 'titular_id', a.id, 'filho_id', null, 'nome', a.nome, 'nascimento', a.nascimento, 'cpf', a.cpf,
    'sexo', a.sexo, 'mae', a.mae, 'telefone', a.telefone, 'email', a.email, 'cpf_compartilhado', false,
    'repetido_com', case when a.cpf is not null then public.app_cpf_repetido_com(a.id, 'eu', a.cpf) end, 'chave', t.chave_cliente, 'situacao', t.situacao);
end $$;

-- CPF e nascimento saem desta função: só o servidor (função de borda) pode executá-la, nunca o navegador.
revoke all on function public.pre_marcacao_identidade_pedido(text) from public, anon, authenticated;
grant execute on function public.pre_marcacao_identidade_pedido(text) to service_role;
revoke all on function public.pre_marcacao_nome_norm(text) from public, anon, authenticated;
grant execute on function public.pre_marcacao_nome_norm(text) to service_role;
