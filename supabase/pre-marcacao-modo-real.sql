-- Pré-marcação: interruptor "ambiente de teste" e marcação REAL no Klingo (01/12/2026)
-- Fluxo: entrada (admin liga/desliga no painel; o paciente consulta o modo ao abrir) -> validação (só admin muda; só service_role lê CPF)
--   -> processamento (função de borda pre-marcacao-klingo marca/cancela/remarca no Klingo) -> persistência (pre_marcacao_real) -> saída (situação do pedido)
-- Padrão: pre_marcacao_ambiente_teste = 'sim' (nada é marcado no Klingo até o administrador desligar o teste).
--
-- DESFAZER (volta ao comportamento anterior; não apaga marcações já feitas no Klingo):
--   update public.config set valor = 'sim' where chave = 'pre_marcacao_ambiente_teste';
--   (para remover de vez: drop function public.pre_marcacao_modo(), public.pre_marcacao_modo_definir(boolean),
--    public.pre_marcacao_identidade(text, text), public.pre_marcacao_regras(text, date, integer, text); drop table public.pre_marcacao_real;
--    e recriar pre_marcacao_registrar / pre_marcacao_listar sem as linhas marcadas "marcação real")

-- 1) Configurações (valores padrão; só insere se ainda não existirem)
insert into public.config (chave, valor) values
  ('pre_marcacao_ambiente_teste', 'sim'),
  ('pre_marcacao_antecedencia_horas', '24'),
  ('pre_marcacao_cancelamento_horas', '24'),
  ('pre_marcacao_max_remarcacoes', '2')
on conflict (chave) do nothing;

-- 2) Ler o modo (qualquer pessoa: não tem dado pessoal)
create or replace function public.pre_marcacao_modo()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'teste', coalesce((select valor from public.config where chave = 'pre_marcacao_ambiente_teste'), 'sim') <> 'nao',
    'antecedencia_horas', coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'pre_marcacao_antecedencia_horas'), 24),
    'cancelamento_horas', coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'pre_marcacao_cancelamento_horas'), 24),
    'max_remarcacoes', coalesce((select case when valor ~ '^\d{1,2}$' then valor::int end from public.config where chave = 'pre_marcacao_max_remarcacoes'), 2))
$$;
revoke all on function public.pre_marcacao_modo() from public;
grant execute on function public.pre_marcacao_modo() to anon, authenticated, service_role;

-- 3) Mudar o modo (só administrador); fica no registro de alterações
create or replace function public.pre_marcacao_modo_definir(p_teste boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_antes text; v_depois text;
begin
  if coalesce((select public.papel_atual()), '') <> 'admin' then raise exception 'Apenas administradores.' using errcode = '42501'; end if;
  if p_teste is null then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  v_depois := case when p_teste then 'sim' else 'nao' end;
  select valor into v_antes from public.config where chave = 'pre_marcacao_ambiente_teste';
  insert into public.config (chave, valor) values ('pre_marcacao_ambiente_teste', v_depois) on conflict (chave) do update set valor = excluded.valor;
  insert into public.org_alteracao_log (por, acao, alvo, antes, depois) values ((select auth.uid()), 'pre_marcacao_modo', 'config', to_jsonb(v_antes), to_jsonb(v_depois));
  return public.pre_marcacao_modo();
end $$;
revoke all on function public.pre_marcacao_modo_definir(boolean) from public, anon;
grant execute on function public.pre_marcacao_modo_definir(boolean) to authenticated;

-- 4) Marcações feitas de verdade no Klingo (só a função de borda escreve e lê; ninguém mais)
create table if not exists public.pre_marcacao_real (
  protocolo text primary key,
  chave_cliente text not null,
  titular_id uuid,
  filho_id uuid,
  voucher text not null,
  id_externo text not null default '',
  consulta integer not null,
  plano integer,
  pagador text not null default '',
  data date not null,
  hora text not null,
  profissional text not null default '',
  profissional_id text not null default '',
  unidade text not null default '',
  estado text not null default 'marcado' check (estado in ('marcado', 'cancelado')),
  remarcacoes integer not null default 0,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
alter table public.pre_marcacao_real enable row level security;
revoke all on public.pre_marcacao_real from anon, authenticated;
comment on table public.pre_marcacao_real is 'Marcação feita de verdade no Klingo pela pré-marcação (voucher, horário, quem). Sem CPF: a pessoa é achada por titular_id/filho_id do acesso rápido. Sem policy: só service_role e funções security definer.';

-- 5) Quem é a pessoa (CPF e nascimento) a partir do aparelho do acesso rápido. SÓ service_role: o CPF nunca vai para o navegador.
create or replace function public.pre_marcacao_identidade(p_token text, p_pessoa text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s record; a public.app_paciente%rowtype; f public.app_filho%rowtype;
begin
  select * into s from public.app_aparelho_validar(p_token);   -- exige o PIN destravado (30 min)
  if s.o_erro is not null then return jsonb_build_object('ok', false, 'erro', s.o_erro); end if;
  select * into a from public.app_paciente where id = s.o_pac;
  if not found then return jsonb_build_object('ok', false, 'erro', 'sessao'); end if;
  if coalesce(nullif(p_pessoa, ''), 'eu') = 'eu' then
    return jsonb_build_object('ok', true, 'titular_id', a.id, 'filho_id', null, 'nome', a.nome, 'nascimento', a.nascimento, 'cpf', a.cpf);
  end if;
  if p_pessoa !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return jsonb_build_object('ok', false, 'erro', 'pessoa'); end if;
  select * into f from public.app_filho where id = p_pessoa::uuid and responsavel_id = a.id and removido_em is null;
  if not found then return jsonb_build_object('ok', false, 'erro', 'pessoa'); end if;
  return jsonb_build_object('ok', true, 'titular_id', a.id, 'filho_id', f.id, 'nome', f.nome, 'nascimento', f.nascimento, 'cpf', f.cpf);
end $$;
revoke all on function public.pre_marcacao_identidade(text, text) from public, anon, authenticated;
grant execute on function public.pre_marcacao_identidade(text, text) to service_role;

-- 6) A mesma pessoa, achada pelos ids guardados (para a equipe cancelar no painel). SÓ service_role.
create or replace function public.pre_marcacao_identidade_ref(p_titular uuid, p_filho uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when p_filho is not null then (select jsonb_build_object('ok', true, 'nome', f.nome, 'nascimento', f.nascimento, 'cpf', f.cpf) from public.app_filho f where f.id = p_filho and f.responsavel_id = p_titular)
    else (select jsonb_build_object('ok', true, 'nome', a.nome, 'nascimento', a.nascimento, 'cpf', a.cpf) from public.app_paciente a where a.id = p_titular) end
$$;
revoke all on function public.pre_marcacao_identidade_ref(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pre_marcacao_identidade_ref(uuid, uuid) to service_role;

-- 7) Regras da clínica que valem no chat e agora também aqui (mesmas chaves de configuração):
--    "primeira consulta só com atendente" (médicas da lista) e "retorno recente" (mesma especialidade em até N dias).
--    Aqui a pessoa é achada pelo CPF + nascimento (chave = klingo_hash(cpf|nascimento)), igual ao chat.
create or replace function public.pre_marcacao_regras(p_cpf text, p_nasc date, p_proc integer, p_medico text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_lista text[]; v_med text; v_chave text; v_dias int; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_esp text[]; r record;
begin
  v_med := public.norm_nome(p_medico);
  v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
  -- primeira consulta só com atendente
  if coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao') = 'sim' then
    select coalesce(array_agg(public.norm_nome(x)) filter (where public.norm_nome(x) is not null), '{}') into v_lista
      from unnest(string_to_array(coalesce((select valor from public.config where chave = 'primeira_consulta_medicas'), ''), ';')) x;
    if v_med is not null and v_med = any (v_lista)
       and not exists (select 1 from public.primeira_consulta_liberada l where l.chave = v_chave)
       and not exists (select 1 from public.consulta_feita c where c.chave = v_chave and public.norm_nome(c.profissional) = v_med) then
      return jsonb_build_object('bloqueia', true, 'motivo', 'primeira_consulta');
    end if;
  end if;
  -- retorno recente na mesma especialidade
  if coalesce((select valor from public.config where chave = 'retorno_dias_modo'), 'nao') = 'sim' then
    v_dias := coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'retorno_dias_limite'), 30);
    if v_dias >= 1 then
      select coalesce(array_agg(distinct public.norm_nome(a.especialidade)) filter (where public.norm_nome(a.especialidade) is not null), '{}') into v_esp
        from public.catalogo_agenda a where a.procedimento_id = p_proc and a.vig_fim >= v_hoje and (v_med is null or public.norm_nome(a.profissional) = v_med);
      if cardinality(v_esp) = 0 then
        select coalesce(array_agg(distinct public.norm_nome(a.especialidade)) filter (where public.norm_nome(a.especialidade) is not null), '{}') into v_esp
          from public.catalogo_agenda a where a.procedimento_id = p_proc and a.vig_fim >= v_hoje;
      end if;
      if cardinality(v_esp) > 0 then
        select c.atendido_em into r from public.consulta_feita c
         where c.chave = v_chave and c.atendido_em > v_hoje - v_dias and c.atendido_em <= v_hoje
           and exists (select 1 from public.catalogo_agenda a join public.catalogo_procedimento p on p.id = a.procedimento_id and p.classe = 'CONSULTAS'
                        where public.norm_nome(a.profissional) = public.norm_nome(c.profissional) and public.norm_nome(a.especialidade) = any (v_esp))
         order by c.atendido_em desc limit 1;
        if r.atendido_em is not null then
          return jsonb_build_object('bloqueia', true, 'motivo', 'retorno_recente', 'dias_desde', v_hoje - r.atendido_em, 'limite', v_dias);
        end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('bloqueia', false);
end $$;
revoke all on function public.pre_marcacao_regras(text, date, integer, text) from public, anon, authenticated;
grant execute on function public.pre_marcacao_regras(text, date, integer, text) to service_role;

-- 8) (aplicado em seguida) pre_marcacao_modo também devolve 'prazo_pre_horas' (config pre_marcacao_prazo_horas, 1 a 168, padrão 24):
--    acrescentar à lista do jsonb_build_object:  'prazo_pre_horas', least(greatest(coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'pre_marcacao_prazo_horas'), 24), 1), 168)

-- 9) (aplicado em seguida) pre_marcacao_registrar: ao final, antes de "return v_proto", a situação e o horário de uma marcação REAL passam a mandar (um reenvio atrasado do aparelho não desfaz nem refaz nada):
--      update public.pre_marcacao t
--         set situacao = case r.estado when 'marcado' then 'marcado' else 'cancelado' end,
--             fila = case when r.estado = 'marcado' then 'resolvido' else t.fila end,
--             tipo = 'marcacao', horario_data = r.data, horario_hora = r.hora, horario_local = r.unidade,
--             medico = coalesce(nullif(r.profissional, ''), t.medico), pendencias = '{}', vence_em = null
--        from public.pre_marcacao_real r
--       where r.protocolo = v_proto and t.protocolo = v_proto and t.chave_cliente = v_chave and r.chave_cliente = v_chave;
--    pre_marcacao_listar: acrescenta a coluna  (select jsonb_build_object('voucher', r.voucher, 'estado', r.estado, 'remarcacoes', r.remarcacoes) from public.pre_marcacao_real r where r.protocolo = t.protocolo) as klingo
--    (as versões anteriores das duas funções estão no histórico de migrações do projeto).

-- 10) (aplicado em seguida) gravação da marcação real e do cancelamento: SÓ service_role (função de borda pre-marcacao-klingo)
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
    insert into public.pre_marcacao_real (protocolo, chave_cliente, titular_id, filho_id, voucher, id_externo, consulta, plano, pagador, data, hora, profissional, profissional_id, unidade, estado, remarcacoes)
    values (v_proto, v_chave, nullif(p->>'titular_id', '')::uuid, nullif(p->>'filho_id', '')::uuid, p->>'voucher', coalesce(p->>'id_externo', ''), (p->>'consulta')::int, nullif(p->>'plano', '')::int,
            left(coalesce(p->>'pagador', ''), 80), (p->>'data')::date, left(p->>'hora', 5), left(coalesce(p->>'profissional', ''), 120), left(coalesce(p->>'profissional_id', ''), 40),
            left(coalesce(p->>'unidade', ''), 120), v_estado, coalesce((p->>'remarcacoes')::int, 0))
    on conflict (protocolo) do update set voucher = excluded.voucher, id_externo = excluded.id_externo, plano = excluded.plano, pagador = excluded.pagador, data = excluded.data, hora = excluded.hora,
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

-- 11) (aplicado depois) paciente NOVO: colunas sexo (M/F) e mae em app_paciente e app_filho; pre_marcacao_identidade passa a devolver sexo, mae, telefone, email e cpf_compartilhado
--     (criança com o mesmo CPF do responsável); nova função pre_marcacao_dados_salvar(p_token, p_pessoa, p_sexo, p_mae), só service_role, que guarda sexo e mãe SEM mexer em atualizado_em
--     (para não disparar nova conferência do cadastro). Para desfazer: alter table public.app_paciente drop column sexo, drop column mae; alter table public.app_filho drop column sexo, drop column mae;
--     drop function public.pre_marcacao_dados_salvar(text, text, text, text); e recriar pre_marcacao_identidade da seção 5.

-- 12) (aplicado depois) cadastro do acesso rápido: app_cpf_repetido_com(p_pac, p_pessoa, p_cpf) (primeiro nome de quem do MESMO cadastro já usa o CPF; uso interno);
--     app_pessoa_cpf_salvar e app_pendencia_responder passam a recusar CPF repetido no mesmo cadastro (erro 'cpf_repetido', com mensagem para a pessoa);
--     app_pendencias_lista deixa de sugerir o CPF do responsável para a criança; app_perfil_json passa a devolver sexo, mae e cpf_repetido_com de cada pessoa;
--     nova app_pessoa_dados_salvar(p_token, p_pessoa, p_sexo, p_mae) (anon/authenticated, com o PIN destravado; devolve o perfil);
--     pre_marcacao_identidade devolve repetido_com. As versões anteriores das funções estão no histórico de migrações do projeto (migração cadastro_sexo_mae_cpf_repetido).
--     Para desfazer a regra do CPF repetido: recriar app_pessoa_cpf_salvar e app_pendencia_responder sem o bloco "v_com := public.app_cpf_repetido_com(...)".

-- 9) (06/12/2026) Primeira consulta, versão nova: a lista de médicas é editada na aba "Primeira consulta" do painel e o paciente só
--    marca sozinho se tiver sido ATENDIDO (consulta_feita) por aquela médica nos últimos N dias (padrão 90). A liberação manual
--    (primeira_consulta_liberada) continua valendo. Interruptor geral: config primeira_consulta_modo.
--    DESFAZER: recriar pre_marcacao_regras sem o filtro de data (versão da seção 7) e
--    drop function public.primeira_consulta_config_ler(), public.primeira_consulta_config_gravar(boolean, text[], integer), public.primeira_consulta_checar(text, date, integer, text);
insert into public.config (chave, valor) values ('primeira_consulta_dias', '90') on conflict (chave) do nothing;

-- 9a) A regra em si (usada na hora de confirmar E na checagem logo depois de escolher a médica)
create or replace function public.primeira_consulta_checar(p_cpf text, p_nasc date, p_proc integer, p_medico text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_lista text[]; v_med text; v_chave text; v_dias int; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao') <> 'sim' then return jsonb_build_object('bloqueia', false); end if;
  v_med := public.norm_nome(p_medico);
  v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
  v_dias := least(greatest(coalesce((select case when valor ~ '^\d{1,4}$' then valor::int end from public.config where chave = 'primeira_consulta_dias'), 90), 1), 3650);
  select coalesce(array_agg(public.norm_nome(x)) filter (where public.norm_nome(x) is not null), '{}') into v_lista
    from unnest(string_to_array(coalesce((select valor from public.config where chave = 'primeira_consulta_medicas'), ''), ';')) x;
  if v_med is null or not (v_med = any (v_lista)) then return jsonb_build_object('bloqueia', false); end if;
  if exists (select 1 from public.primeira_consulta_liberada l where l.chave = v_chave)
     or exists (select 1 from public.consulta_feita c where c.chave = v_chave and public.norm_nome(c.profissional) = v_med
                 and c.atendido_em > v_hoje - v_dias and c.atendido_em <= v_hoje) then
    return jsonb_build_object('bloqueia', false);
  end if;
  return jsonb_build_object('bloqueia', true, 'motivo', 'primeira_consulta', 'dias', v_dias);
end $$;
revoke all on function public.primeira_consulta_checar(text, date, integer, text) from public, anon, authenticated;
grant execute on function public.primeira_consulta_checar(text, date, integer, text) to service_role;

-- 9b) pre_marcacao_regras passa a usar a regra nova para "primeira consulta"; "retorno recente" fica como estava
create or replace function public.pre_marcacao_regras(p_cpf text, p_nasc date, p_proc integer, p_medico text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_med text; v_chave text; v_dias int; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_esp text[]; r record; p jsonb;
begin
  v_med := public.norm_nome(p_medico);
  v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
  p := public.primeira_consulta_checar(p_cpf, p_nasc, p_proc, p_medico);
  if (p->>'bloqueia')::boolean then return p; end if;
  if coalesce((select valor from public.config where chave = 'retorno_dias_modo'), 'nao') = 'sim' then
    v_dias := coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'retorno_dias_limite'), 30);
    if v_dias >= 1 then
      select coalesce(array_agg(distinct public.norm_nome(a.especialidade)) filter (where public.norm_nome(a.especialidade) is not null), '{}') into v_esp
        from public.catalogo_agenda a where a.procedimento_id = p_proc and a.vig_fim >= v_hoje and (v_med is null or public.norm_nome(a.profissional) = v_med);
      if cardinality(v_esp) = 0 then
        select coalesce(array_agg(distinct public.norm_nome(a.especialidade)) filter (where public.norm_nome(a.especialidade) is not null), '{}') into v_esp
          from public.catalogo_agenda a where a.procedimento_id = p_proc and a.vig_fim >= v_hoje;
      end if;
      if cardinality(v_esp) > 0 then
        select c.atendido_em into r from public.consulta_feita c
         where c.chave = v_chave and c.atendido_em > v_hoje - v_dias and c.atendido_em <= v_hoje
           and exists (select 1 from public.catalogo_agenda a join public.catalogo_procedimento p2 on p2.id = a.procedimento_id and p2.classe = 'CONSULTAS'
                        where public.norm_nome(a.profissional) = public.norm_nome(c.profissional) and public.norm_nome(a.especialidade) = any (v_esp))
         order by c.atendido_em desc limit 1;
        if r.atendido_em is not null then
          return jsonb_build_object('bloqueia', true, 'motivo', 'retorno_recente', 'dias_desde', v_hoje - r.atendido_em, 'limite', v_dias);
        end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('bloqueia', false);
end $$;
revoke all on function public.pre_marcacao_regras(text, date, integer, text) from public, anon, authenticated;
grant execute on function public.pre_marcacao_regras(text, date, integer, text) to service_role;

-- 9c) Painel: ler (admin ou atendente) e gravar (só admin; fica no registro de alterações)
create or replace function public.primeira_consulta_config_ler()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce((select public.papel_atual()), '') not in ('admin', 'atendente') then raise exception 'Sem acesso.' using errcode = '42501'; end if;
  return jsonb_build_object(
    'ligado', coalesce((select valor from public.config where chave = 'primeira_consulta_modo'), 'nao') = 'sim',
    'medicas', coalesce((select array_agg(trim(x)) filter (where trim(x) <> '') from unnest(string_to_array(coalesce((select valor from public.config where chave = 'primeira_consulta_medicas'), ''), ';')) x), '{}'),
    'dias', least(greatest(coalesce((select case when valor ~ '^\d{1,4}$' then valor::int end from public.config where chave = 'primeira_consulta_dias'), 90), 1), 3650));
end $$;
revoke all on function public.primeira_consulta_config_ler() from public, anon;
grant execute on function public.primeira_consulta_config_ler() to authenticated;

create or replace function public.primeira_consulta_config_gravar(p_ligado boolean, p_medicas text[], p_dias integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_antes jsonb; v_lista text;
begin
  if coalesce((select public.papel_atual()), '') <> 'admin' then raise exception 'Apenas administradores.' using errcode = '42501'; end if;
  if p_ligado is null or p_dias is null or p_dias < 1 or p_dias > 3650 or coalesce(cardinality(p_medicas), 0) > 50 then raise exception 'dados_invalidos' using errcode = '22023'; end if;
  select string_agg(distinct n, ';') into v_lista from (select regexp_replace(trim(x), '[;\s]+', ' ', 'g') n from unnest(coalesce(p_medicas, '{}')) x) q where n <> '' and length(n) <= 120;
  v_antes := public.primeira_consulta_config_ler();
  insert into public.config (chave, valor) values ('primeira_consulta_modo', case when p_ligado then 'sim' else 'nao' end), ('primeira_consulta_medicas', coalesce(v_lista, '')), ('primeira_consulta_dias', p_dias::text)
    on conflict (chave) do update set valor = excluded.valor;
  insert into public.org_alteracao_log (por, acao, alvo, antes, depois) values ((select auth.uid()), 'primeira_consulta_config', 'config', v_antes, public.primeira_consulta_config_ler());
  return public.primeira_consulta_config_ler();
end $$;
revoke all on function public.primeira_consulta_config_gravar(boolean, text[], integer) from public, anon;
grant execute on function public.primeira_consulta_config_gravar(boolean, text[], integer) to authenticated;
