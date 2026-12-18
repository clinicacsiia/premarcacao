-- Teste do SQL supabase/base-duvidas-rag.sql num Postgres LOCAL (nada de produção). Rodar com testes/base-duvidas-rag.test.sh
-- Cria tabelas de mentira (agentes, conversas, mensagens), aplica o SQL e confere cada regra com "assert".
\set ON_ERROR_STOP on
drop schema if exists public cascade; create schema public;
drop schema if exists extensions cascade; create schema extensions;
drop schema if exists auth cascade; create schema auth;
create extension pg_trgm with schema extensions; create extension unaccent with schema extensions; create extension pgcrypto with schema extensions;
do $$ begin if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if; if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if; end $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;

create table public.agentes (id uuid primary key, nome text, papel text, ativo boolean default true);
create table public.conversas (id uuid primary key default gen_random_uuid(), teste boolean default false, nome_informado text, paciente_nome text);
create table public.mensagens (id bigint generated always as identity primary key, conversa_id uuid, autor text, agente_id uuid, texto text, criado_em timestamptz default now(), excluida_em timestamptz);
create function public.papel_atual() returns text language sql stable security definer set search_path = '' as $$ select papel from public.agentes where id = (select auth.uid()) and ativo $$;

insert into public.agentes values ('00000000-0000-0000-0000-0000000000a1', 'Admin', 'admin'), ('00000000-0000-0000-0000-0000000000b2', 'Carla', 'atendente'),
  ('00000000-0000-0000-0000-0000000000c3', 'Inativa', 'atendente');
update public.agentes set ativo = false where nome = 'Inativa';

\i supabase/base-duvidas-rag.sql

-- ===== funções puras
do $$ begin
  assert public.kb_norm('  Convênio: AMIL?! ') = 'convenio amil', 'kb_norm';
  assert public.kb_anonimizar('Meu CPF 123.456.789-09, fone (71) 99876-5432, mail ana@x.com.br, carteirinha 00123456') = 'Meu CPF [CPF], fone [telefone], mail [e-mail], carteirinha [número]', 'anonimizar: ' || public.kb_anonimizar('Meu CPF 123.456.789-09, fone (71) 99876-5432, mail ana@x.com.br, carteirinha 00123456');
  assert public.kb_anonimizar('Consulta dia 09/12/2026 às 14:20') = 'Consulta dia 09/12/2026 às 14:20', 'data não é telefone';
  assert public.kb_tirar_nomes('Oi Geovanna, a Guilherme vai? Geovannaa não.', array['Geovanna', 'Guilherme Nery', null]) = 'Oi [nome], a [nome] vai? Geovannaa não.', 'tirar_nomes: ' || public.kb_tirar_nomes('Oi Geovanna, a Guilherme vai? Geovannaa não.', array['Geovanna', 'Guilherme Nery', null]);
  assert public.kb_alertas('Custa R$ 450,00') = array['valor'], 'alerta valor';
  assert public.kb_alertas('Volta dia 02/12 ou em Dezembro') = array['data', 'mês'], 'alerta data/mês';
  assert public.kb_alertas('Atendemos de segunda a sexta') = '{}', 'sem alerta';
end $$;

-- ===== mineração (como admin)
insert into public.conversas (id, nome_informado, paciente_nome) values ('11111111-0000-0000-0000-000000000001', 'Maria Souza', 'Pedro Souza'), ('11111111-0000-0000-0000-000000000002', null, null);
insert into public.conversas (id, teste) values ('11111111-0000-0000-0000-000000000003', true);
insert into public.mensagens (conversa_id, autor, agente_id, texto, criado_em) values
 ('11111111-0000-0000-0000-000000000001', 'cliente', null, 'Vocês aceitam o plano Amil para o Pedro?', now() - interval '60 min'),
 ('11111111-0000-0000-0000-000000000001', 'agente', '00000000-0000-0000-0000-0000000000b2', 'Maria, aceitamos sim o convênio Amil na consulta com pediatra. Traga a carteirinha 00123456 e um documento com foto.', now() - interval '58 min'),
 ('11111111-0000-0000-0000-000000000001', 'cliente', null, 'Qual o valor da consulta particular?', now() - interval '50 min'),
 ('11111111-0000-0000-0000-000000000001', 'agente', '00000000-0000-0000-0000-0000000000b2', 'A consulta particular com a Dra. Lívia custa R$ 450,00 e dura cerca de 40 minutos.', now() - interval '49 min'),
 ('11111111-0000-0000-0000-000000000001', 'cliente', null, 'Aceita mesmo o plano Promedica?', now() - interval '40 min'),
 ('11111111-0000-0000-0000-000000000001', 'agente', '00000000-0000-0000-0000-0000000000b2', E'Paciente: PEDRO SOUZA\n----\nCONSULTA - PEDIATRIA 09/12/2026 14:20 No.: M30581 dados dados dados', now() - interval '39 min'),
 -- resposta de robô (agente_id nulo) não conta
 ('11111111-0000-0000-0000-000000000002', 'cliente', null, 'Onde fica a clínica de vocês?', now() - interval '30 min'),
 ('11111111-0000-0000-0000-000000000002', 'agente', null, 'A clínica fica na Rua Teixeira Barros, 37, primeiro andar, em Brotas, Salvador.', now() - interval '29 min'),
 -- resposta humana mas pergunta sem cara de pergunta
 ('11111111-0000-0000-0000-000000000002', 'cliente', null, 'Obrigada pela atenção de vocês hoje', now() - interval '20 min'),
 ('11111111-0000-0000-0000-000000000002', 'agente', '00000000-0000-0000-0000-0000000000b2', 'Por nada, estamos à disposição para ajudar sempre que precisar de algo.', now() - interval '19 min'),
 -- conversa de teste não conta
 ('11111111-0000-0000-0000-000000000003', 'cliente', null, 'Vocês atendem sábado de manhã?', now() - interval '10 min'),
 ('11111111-0000-0000-0000-000000000003', 'agente', '00000000-0000-0000-0000-0000000000b2', 'Atendemos sim aos sábados pela manhã com agendamento prévio na recepção.', now() - interval '9 min');

set app.uid = '00000000-0000-0000-0000-0000000000b2';  -- atendente NÃO minera
do $$ begin
  begin perform public.kb_minerar_historico(); assert false, 'atendente não pode minerar'; exception when insufficient_privilege then null; end;
end $$;

set app.uid = '00000000-0000-0000-0000-0000000000a1';  -- admin
do $$ declare r jsonb; c public.kb_duvida; begin
  r := public.kb_minerar_historico();
  assert (r->>'pares_encontrados')::int = 2 and (r->>'candidatas_novas')::int = 2, 'mineração: ' || r::text;
  r := public.kb_minerar_historico();  -- repetir não duplica
  assert (r->>'candidatas_novas')::int = 0, 'mineração repetida duplicou: ' || r::text;
  select * into c from public.kb_duvida where pergunta like '%plano Amil%';
  assert c.status = 'candidata' and c.origem = 'historico', 'nasce candidata';
  assert c.pergunta = 'Vocês aceitam o plano Amil para o [nome]?', 'nome tirado da pergunta: ' || c.pergunta;
  assert c.resposta like '[nome], aceitamos sim%' and c.resposta like '%carteirinha [número]%', 'resposta anonimizada: ' || c.resposta;
  select * into c from public.kb_duvida where pergunta like '%valor da consulta%';
  assert c.alertas = array['valor'], 'alerta de valor na candidata';
end $$;

-- candidata não aparece na busca
do $$ begin assert public.kb_buscar('aceita amil') = '[]'::jsonb, 'candidata não pode ser usada'; end $$;

-- ===== curadoria (como atendente)
set app.uid = '00000000-0000-0000-0000-0000000000b2';
do $$ declare v_amil uuid; v_valor uuid; r jsonb; begin
  select id into v_amil from public.kb_duvida where pergunta like '%plano Amil%';
  select id into v_valor from public.kb_duvida where pergunta like '%valor da consulta%';
  -- valor sem validade é barrado
  begin perform public.kb_curar(v_valor, 'aprovar'); assert false, 'valor sem validade devia falhar'; exception when invalid_parameter_value then null; end;
  -- validade no passado é barrada
  begin perform public.kb_curar(v_valor, 'aprovar', null, null, null, current_date - 1); assert false, 'validade vencida devia falhar'; exception when invalid_parameter_value then null; end;
  perform public.kb_curar(v_valor, 'aprovar', 'Qual o valor da consulta particular?', 'A consulta particular com a Dra. Lívia custa R$ 450,00 (valor de dezembro).', 'valores', current_date + 30);
  perform public.kb_curar(v_amil, 'aprovar', 'Vocês aceitam o plano Amil?', 'Aceitamos sim o convênio Amil na consulta com pediatra. Traga a carteirinha e um documento com foto.', 'convenio', null);
  assert (select status from public.kb_duvida where id = v_amil) = 'aprovada', 'aprovou';
  -- anonimiza de novo na aprovação
  perform public.kb_curar(v_amil, 'aprovar', null, 'Aceitamos sim o convênio Amil na consulta com pediatra. Dúvidas: (71) 99876-5432. Traga a carteirinha e um documento com foto.');
  assert (select resposta from public.kb_duvida where id = v_amil) like '%[telefone]%', 'anonimizou ao aprovar';
  perform public.kb_curar(v_amil, 'aprovar', null, 'Aceitamos sim o convênio Amil na consulta com pediatra. Traga a carteirinha e um documento com foto.');
  r := public.kb_criar('Vocês atendem aos sábados?', 'Atendemos aos sábados somente para exames, com agendamento prévio.', 'horario', null);
  assert (r->>'ok')::boolean, 'criar';
  begin perform public.kb_criar('Vocês atendem aos sábados?', 'Atendemos aos sábados somente para exames, com agendamento prévio.'); assert false, 'duplicada'; exception when unique_violation then null; end;
end $$;

-- ===== busca
do $$ declare r jsonb; begin
  r := public.kb_buscar('Bom dia! vcs aceitam Amil?');
  assert r->0->>'categoria' = 'convenio', 'amil primeiro: ' || r::text;
  r := public.kb_buscar('quanto custa a consulta particular com a doutora');
  assert r->0->>'categoria' = 'valores', 'valor primeiro: ' || r::text;
  r := public.kb_buscar('tem atendimento no sabado?');
  assert r->0->>'categoria' = 'horario', 'sábado (sem acento): ' || r::text;
  r := public.kb_buscar('qual a cor do céu');
  assert r = '[]'::jsonb, 'sem relação não devolve nada: ' || r::text;
  r := public.kb_buscar('');
  assert r = '[]'::jsonb, 'vazio';
  r := public.kb_buscar('aceita amil; drop table x --');   -- entrada estranha não quebra
  assert jsonb_typeof(r) = 'array', 'entrada estranha';
end $$;

-- validade vencida sai da busca
do $$ declare r jsonb; begin
  update public.kb_duvida set valida_ate = current_date - 1 where categoria = 'valores';
  r := public.kb_buscar('quanto custa a consulta particular');
  assert not exists (select 1 from jsonb_array_elements(r) e where e->>'categoria' = 'valores'), 'vencida não pode aparecer: ' || r::text;
  assert (public.kb_resumo()->>'vencidas')::int = 1, 'resumo conta vencidas';
end $$;

-- ===== feedback
do $$ declare v_amil uuid; r jsonb; d public.kb_duvida; begin
  select id into v_amil from public.kb_duvida where categoria = 'convenio';
  perform public.kb_feedback(v_amil, 'aceitou');
  r := public.kb_feedback(v_amil, 'editou', 'Aceitamos Amil e Bradesco na consulta com pediatra. Traga a carteirinha e um documento com foto.');
  assert (r->>'candidata_nova') is not null, 'editou cria candidata';
  assert (select status from public.kb_duvida where id = (r->>'candidata_nova')::uuid) = 'candidata', 'candidata nova pendente';
  r := public.kb_feedback(v_amil, 'editou', 'Aceitamos Amil e Bradesco na consulta com pediatra. Traga a carteirinha e um documento com foto.');
  assert (r->>'candidata_nova') is null, 'mesmo texto editado não duplica';
  perform public.kb_feedback(v_amil, 'recusou'); perform public.kb_feedback(v_amil, 'recusou');
  assert (select status from public.kb_duvida where id = v_amil) = 'aprovada', '2 recusas ainda não tira';
  r := public.kb_feedback(v_amil, 'recusou');
  assert (r->>'mandada_para_revisao')::boolean, '3 recusas > 1 aceite vai para revisão: ' || r::text;
  assert public.kb_buscar('aceita amil') -> 0 ->> 'categoria' is distinct from 'convenio', 'em revisão não aparece na busca';
  select * into d from public.kb_duvida where id = v_amil;
  assert d.aceitas = 1 and d.editadas = 2 and d.recusadas = 3, 'contadores';
  begin perform public.kb_feedback(v_amil, 'xpto'); assert false; exception when invalid_parameter_value then null; end;
end $$;

-- ===== papéis
set app.uid = '00000000-0000-0000-0000-0000000000c3';  -- atendente inativa
do $$ begin
  begin perform public.kb_buscar('amil'); assert false, 'inativa não busca'; exception when insufficient_privilege then null; end;
  begin perform public.kb_listar(); assert false, 'inativa não lista'; exception when insufficient_privilege then null; end;
end $$;
set app.uid = '';
do $$ begin
  begin perform public.kb_resumo(); assert false, 'sem login não vê'; exception when insufficient_privilege then null; end;
end $$;

-- ===== listar
set app.uid = '00000000-0000-0000-0000-0000000000b2';
do $$ declare r jsonb; begin
  r := public.kb_listar('aprovada');
  assert (r->>'total')::int >= 2 and jsonb_array_length(r->'itens') >= 2, 'listar aprovadas: ' || r::text;
  r := public.kb_listar('candidata', 'sabado');
  assert (r->>'total')::int = 0, 'busca na lista';
end $$;

\echo OK: todos os testes do SQL passaram
