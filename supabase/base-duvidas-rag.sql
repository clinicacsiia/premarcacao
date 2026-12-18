-- NÃO APLICADO no banco (preparada em 18/12/2026). Projeto Supabase: webchat-atendimento (nrvuynjwcgwpjdptkiay).
-- base-duvidas-rag.sql — base de conhecimento das DÚVIDAS DOS PACIENTES, com respostas ACEITAS pelas atendentes (RAG).
--
-- Como funciona (resumo; o passo a passo está no LEIAME.md, seção "Base de dúvidas (RAG)"):
--   1) Minerar:   kb_minerar_historico() olha o histórico do chat (mensagens) e guarda como CANDIDATA cada par
--                 "pergunta do paciente -> resposta de atendente humana". Dados pessoais são trocados por marcas ([CPF], [telefone], [nome]...).
--                 Candidata NUNCA é usada para responder.
--   2) Curar:     a atendente (ou o administrador) abre a candidata, edita se quiser e APROVA ou REJEITA (kb_curar).
--                 Resposta com data ou valor em R$ só é aprovada com "vale até" (evita responder com agenda ou preço velho).
--   3) Buscar:    kb_buscar(texto) devolve as respostas APROVADAS e dentro da validade mais parecidas com a pergunta nova
--                 (português sem acento: radical das palavras + trigramas). Só quem tem login ativo de admin/atendente chama.
--   4) Aprender:  a atendente ACEITA, EDITA ou RECUSA a sugestão (kb_feedback). Aceitar sobe o contador; editar cria uma candidata nova
--                 com o texto final (passa de novo pela curadoria); recusar 3 vezes mais do que aceitar manda a resposta para revisão.
--
-- Tudo é ADITIVO: tabelas e funções novas com prefixo kb_. Não altera nada que já existe. Só LÊ mensagens e conversas.
-- Nenhuma tabela tem policy: só as funções abaixo (security definer) acessam; o papel é conferido por public.papel_atual().
-- DESFAZER: drop table public.kb_feedback, public.kb_duvida cascade; drop function public.kb_* ...; drop text search configuration public.kb_pt;
--           (ver o bloco "DESFAZER" no fim do arquivo).

create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;

-- 0) Configuração de busca em português que ignora acento (ex.: "convênio" = "convenio")
do $$ begin
  if not exists (select 1 from pg_ts_config where cfgname = 'kb_pt' and cfgnamespace = 'public'::regnamespace) then
    create text search configuration public.kb_pt (copy = pg_catalog.portuguese);
    alter text search configuration public.kb_pt
      alter mapping for asciiword, asciihword, hword_asciipart, word, hword, hword_part
      with extensions.unaccent, portuguese_stem;
  end if;
end $$;

-- 1) Funções de texto (puras)
-- Minúsculo, sem acento e só letras/números/espaço (usado para comparar e para a busca por trigramas).
create or replace function public.kb_norm(p text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select btrim(regexp_replace(lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(p, ''))), '[^a-z0-9]+', ' ', 'g'))
$$;

-- Troca dado pessoal por marca: e-mail, CPF, telefone, número longo (carteirinha, protocolo, voucher) e a linha "Paciente: ...".
create or replace function public.kb_anonimizar(p text) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare t text := coalesce(p, '');
begin
  t := regexp_replace(t, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[e-mail]', 'g');
  t := regexp_replace(t, '(?i)paciente\s*:[^\n]*', 'Paciente: [nome]', 'g');
  t := regexp_replace(t, '\d{3}\.?\d{3}\.?\d{3}-?\d{2}', '[CPF]', 'g');
  t := regexp_replace(t, '(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}', '[telefone]', 'g');
  t := regexp_replace(t, '\d{6,}', '[número]', 'g');
  return btrim(t);
end $$;

-- Troca por [nome] cada palavra (3+ letras) dos nomes dados (ex.: nome do paciente e de quem escreveu), sem diferenciar maiúscula/acento.
create or replace function public.kb_tirar_nomes(p text, p_nomes text[]) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare t text := coalesce(p, ''); w text; n text;
begin
  if p_nomes is null then return t; end if;
  foreach n in array p_nomes loop
    for w in select x from regexp_split_to_table(coalesce(n, ''), '\s+') x where length(x) >= 3 loop
      t := regexp_replace(t, '(?i)(?<![[:alpha:]])' || regexp_replace(w, '([.^$*+?()\[\]{}|\\])', '\\\1', 'g') || '(?![[:alpha:]])', '[nome]', 'g');
    end loop;
  end loop;
  return t;
end $$;

-- Avisos para quem cura: o que costuma "vencer" numa resposta (data, mês, valor em reais).
create or replace function public.kb_alertas(p text) returns text[]
language sql immutable parallel safe set search_path = '' as $$
  select array_remove(array[
    case when p ~ '\d{1,2}\s*/\s*\d{1,2}' then 'data' end,
    case when public.kb_norm(p) ~ '\m(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\M' then 'mês' end,
    case when p ~* 'R\$\s*\d' or public.kb_norm(p) ~ '\m\d+\s*reais\M' then 'valor' end
  ], null)
$$;

-- 2) Tabelas
create table if not exists public.kb_duvida (
  id uuid primary key default gen_random_uuid(),
  pergunta text not null check (length(pergunta) between 8 and 600),
  resposta text not null check (length(resposta) between 8 and 3000),
  categoria text not null default 'geral',
  status text not null default 'candidata' check (status in ('candidata', 'aprovada', 'revisar', 'rejeitada', 'arquivada')),
  origem text not null default 'historico' check (origem in ('historico', 'sugestao_editada', 'manual')),
  conversa_origem uuid,                         -- só rastreio (sem texto da conversa e sem chave estrangeira)
  alertas text[] not null default '{}',         -- data / mês / valor: pedem "vale até"
  valida_ate date,                              -- depois desta data a resposta sai da busca
  aceitas int not null default 0,
  editadas int not null default 0,
  recusadas int not null default 0,
  aprovada_por uuid,
  aprovada_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  chave text generated always as (md5(public.kb_norm(pergunta) || '|' || public.kb_norm(resposta))) stored,
  busca tsvector generated always as (
    setweight(to_tsvector('public.kb_pt'::regconfig, pergunta), 'A') || setweight(to_tsvector('public.kb_pt'::regconfig, resposta), 'B')
  ) stored
);
comment on table public.kb_duvida is 'Dúvidas dos pacientes com a resposta aceita pelas atendentes (base do RAG). Só status aprovada e dentro da validade é usada para responder. Sem dado pessoal: o texto passa por kb_anonimizar. Sem policy: só as funções kb_* acessam.';
create unique index if not exists kb_duvida_chave_uq on public.kb_duvida (chave);
create index if not exists kb_duvida_busca_gin on public.kb_duvida using gin (busca);
create index if not exists kb_duvida_trgm on public.kb_duvida using gin ((public.kb_norm(pergunta)) extensions.gin_trgm_ops);
create index if not exists kb_duvida_status on public.kb_duvida (status, criado_em desc);

create table if not exists public.kb_feedback (
  id bigint generated always as identity primary key,
  duvida_id uuid not null references public.kb_duvida (id) on delete cascade,
  acao text not null check (acao in ('aceitou', 'editou', 'recusou')),
  por uuid,
  conversa_id uuid,
  criado_em timestamptz not null default now()
);
comment on table public.kb_feedback is 'O que a atendente fez com cada sugestão (aceitou, editou, recusou). Sem texto: o texto editado vai para uma candidata nova em kb_duvida.';
create index if not exists kb_feedback_duvida on public.kb_feedback (duvida_id, criado_em desc);

alter table public.kb_duvida enable row level security;
alter table public.kb_feedback enable row level security;

-- 3) Papel: admin ou atendente ativo (mesma regra do resto do sistema)
create or replace function public.kb_exigir_equipe() returns text
language plpgsql stable security definer set search_path = '' as $$
declare v text := coalesce((select public.papel_atual()), '');
begin
  if v not in ('admin', 'atendente') then raise exception 'Sem acesso.' using errcode = '42501'; end if;
  return v;
end $$;

-- 4) Buscar: respostas APROVADAS e dentro da validade, ordenadas por parecença com a pergunta
--    pontuação = 0,6 × (palavras em comum, radical e sem acento) + 0,4 × (trigramas); devolve só o que passa de p_minimo.
create or replace function public.kb_buscar(p_texto text, p_limite int default 4, p_minimo real default 0.2)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_n text := public.kb_norm(left(coalesce(p_texto, ''), 1000));
  v_termos text; v_q tsquery; v_lim int := least(greatest(coalesce(p_limite, 4), 1), 10); v_res jsonb;
begin
  perform public.kb_exigir_equipe();
  select string_agg(w, ' | ') into v_termos
    from (select distinct w from regexp_split_to_table(v_n, ' ') w where length(w) >= 3 limit 14) t;
  if v_termos is null then return '[]'::jsonb; end if;
  v_q := to_tsquery('public.kb_pt'::regconfig, v_termos);
  select coalesce(jsonb_agg(x.j order by x.score desc), '[]'::jsonb) into v_res
    from (select s.score, jsonb_build_object('id', s.id, 'pergunta', s.pergunta, 'resposta', s.resposta, 'categoria', s.categoria,
                                             'valida_ate', s.valida_ate, 'aceitas', s.aceitas, 'recusadas', s.recusadas, 'score', round(s.score::numeric, 3)) j
            from (select d.*,
                         0.6 * ts_rank_cd(d.busca, v_q, 32)
                         + 0.4 * greatest(extensions.word_similarity(public.kb_norm(d.pergunta), v_n), extensions.word_similarity(v_n, public.kb_norm(d.pergunta))) as score
                    from public.kb_duvida d
                   where d.status = 'aprovada'
                     and (d.valida_ate is null or d.valida_ate >= (now() at time zone 'America/Bahia')::date)
                     and (d.busca @@ v_q or public.kb_norm(d.pergunta) operator(extensions.%>) v_n or v_n operator(extensions.%>) public.kb_norm(d.pergunta))) s
           where s.score >= greatest(coalesce(p_minimo, 0.2), 0)
           order by s.score desc limit v_lim) x;
  return v_res;
end $$;

-- 5) Minerar o histórico do chat (só administrador): pares "pergunta do paciente -> resposta de atendente humana"
--    Regras: conversa que não é de teste; resposta de pessoa (agente_id preenchido) até 2 h depois; pergunta de 15 a 400 letras com "?" ou
--    começando como pergunta; resposta de 40 a 1200 letras e que não seja boas-vindas nem voucher ("Paciente: ..."). Repetido é ignorado.
create or replace function public.kb_minerar_historico(p_desde timestamptz default null, p_limite int default 500)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_lim int := least(greatest(coalesce(p_limite, 500), 1), 2000); v_novas int := 0; v_vistos int := 0;
begin
  if coalesce((select public.papel_atual()), '') <> 'admin' then raise exception 'Apenas administradores.' using errcode = '42501'; end if;
  with seq as (
    select m.id, m.conversa_id, m.autor, m.agente_id, m.texto, m.criado_em,
           lag(m.autor) over w as ant_autor, lag(m.texto) over w as ant_texto, lag(m.criado_em) over w as ant_em
      from public.mensagens m
      join public.conversas c on c.id = m.conversa_id
     where m.excluida_em is null and not coalesce(c.teste, false) and m.autor in ('cliente', 'agente')
    window w as (partition by m.conversa_id order by m.criado_em, m.id)
  ), par as (
    select s.conversa_id, s.ant_texto as pergunta, s.texto as resposta, s.criado_em,
           array[c.nome_informado, c.paciente_nome] as nomes
      from seq s join public.conversas c on c.id = s.conversa_id
     where s.agente_id is not null and s.ant_autor = 'cliente'
       and s.criado_em - s.ant_em <= interval '2 hours'
       and (p_desde is null or s.criado_em >= p_desde)
       and length(s.ant_texto) between 15 and 400
       and (s.ant_texto ~ '\?' or public.kb_norm(s.ant_texto) ~ '^(qual|quais|quanto|quanta|quantos|como|onde|quando|que horas|tem|tenho|aceita|aceitam|atende|atendem|voces|vcs|pode|posso|precisa|preciso|existe|ha)\M')
       and length(s.texto) between 40 and 1200
       and s.texto !~* '(paciente\s*:|seja bem-vindo|meu nome é|no\.\s*:)'
     order by s.criado_em desc limit v_lim
  ), limpo as (
    select p.conversa_id,
           btrim(public.kb_anonimizar(public.kb_tirar_nomes(p.pergunta, p.nomes))) as pergunta,
           btrim(public.kb_anonimizar(public.kb_tirar_nomes(p.resposta, p.nomes))) as resposta
      from par p
  ), ins as (
    insert into public.kb_duvida (pergunta, resposta, origem, conversa_origem, alertas)
    select l.pergunta, l.resposta, 'historico', l.conversa_id, public.kb_alertas(l.resposta)
      from limpo l
     where length(l.pergunta) >= 8 and length(l.resposta) >= 8
    on conflict (chave) do nothing
    returning 1
  )
  select (select count(*) from ins), (select count(*) from par) into v_novas, v_vistos;
  return jsonb_build_object('pares_encontrados', v_vistos, 'candidatas_novas', v_novas);
end $$;

-- 6) Listar para a curadoria (admin/atendente)
create or replace function public.kb_listar(p_status text default 'candidata', p_busca text default null, p_limite int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_lim int := least(greatest(coalesce(p_limite, 50), 1), 200); v_off int := greatest(coalesce(p_offset, 0), 0); v_b text := public.kb_norm(p_busca); v_res jsonb; v_tot int;
begin
  perform public.kb_exigir_equipe();
  select count(*) into v_tot from public.kb_duvida d
   where (p_status is null or d.status = p_status) and (v_b = '' or public.kb_norm(d.pergunta || ' ' || d.resposta) like '%' || v_b || '%');
  select coalesce(jsonb_agg(to_jsonb(x) order by x.criado_em desc), '[]'::jsonb) into v_res
    from (select d.id, d.pergunta, d.resposta, d.categoria, d.status, d.origem, d.alertas, d.valida_ate, d.aceitas, d.editadas, d.recusadas, d.criado_em
            from public.kb_duvida d
           where (p_status is null or d.status = p_status) and (v_b = '' or public.kb_norm(d.pergunta || ' ' || d.resposta) like '%' || v_b || '%')
           order by d.criado_em desc limit v_lim offset v_off) x;
  return jsonb_build_object('total', v_tot, 'itens', v_res);
end $$;

-- 7) Resumo para o topo da tela (admin/atendente)
create or replace function public.kb_resumo() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  perform public.kb_exigir_equipe();
  select jsonb_build_object(
           'candidata', count(*) filter (where status = 'candidata'), 'aprovada', count(*) filter (where status = 'aprovada'),
           'revisar', count(*) filter (where status = 'revisar'), 'rejeitada', count(*) filter (where status = 'rejeitada'),
           'arquivada', count(*) filter (where status = 'arquivada'),
           'vencidas', count(*) filter (where status = 'aprovada' and valida_ate < (now() at time zone 'America/Bahia')::date),
           'aceitas', coalesce(sum(aceitas), 0), 'editadas', coalesce(sum(editadas), 0), 'recusadas', coalesce(sum(recusadas), 0))
    into v from public.kb_duvida;
  return v;
end $$;

-- 8) Curar: aprovar (com texto editado, se quiser), rejeitar, arquivar ou reabrir
create or replace function public.kb_curar(p_id uuid, p_acao text, p_pergunta text default null, p_resposta text default null,
                                           p_categoria text default null, p_valida_ate date default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d public.kb_duvida; v_perg text; v_resp text; v_alertas text[]; v_hoje date := (now() at time zone 'America/Bahia')::date;
begin
  perform public.kb_exigir_equipe();
  select * into d from public.kb_duvida where id = p_id for update;
  if not found then raise exception 'Dúvida não encontrada.' using errcode = 'P0002'; end if;
  if p_acao = 'rejeitar' then
    update public.kb_duvida set status = 'rejeitada', atualizado_em = now() where id = p_id;
  elsif p_acao = 'arquivar' then
    update public.kb_duvida set status = 'arquivada', atualizado_em = now() where id = p_id;
  elsif p_acao = 'reabrir' then
    update public.kb_duvida set status = 'candidata', atualizado_em = now() where id = p_id;
  elsif p_acao = 'aprovar' then
    v_perg := btrim(public.kb_anonimizar(coalesce(nullif(btrim(p_pergunta), ''), d.pergunta)));
    v_resp := btrim(public.kb_anonimizar(coalesce(nullif(btrim(p_resposta), ''), d.resposta)));
    if length(v_perg) < 8 or length(v_resp) < 8 then raise exception 'Pergunta e resposta precisam ter pelo menos 8 letras.' using errcode = '22023'; end if;
    v_alertas := public.kb_alertas(v_resp);
    if cardinality(v_alertas) > 0 and p_valida_ate is null and d.valida_ate is null then
      raise exception 'Esta resposta tem data ou valor (%). Informe até quando ela vale ou tire isso do texto.', array_to_string(v_alertas, ', ') using errcode = '22023';
    end if;
    if coalesce(p_valida_ate, d.valida_ate) is not null and coalesce(p_valida_ate, d.valida_ate) < v_hoje then
      raise exception 'A validade já passou.' using errcode = '22023';
    end if;
    update public.kb_duvida
       set pergunta = v_perg, resposta = v_resp, categoria = coalesce(nullif(btrim(p_categoria), ''), categoria), alertas = v_alertas,
           valida_ate = coalesce(p_valida_ate, valida_ate), status = 'aprovada', aprovada_por = (select auth.uid()), aprovada_em = now(), atualizado_em = now()
     where id = p_id;
  else
    raise exception 'Ação inválida: use aprovar, rejeitar, arquivar ou reabrir.' using errcode = '22023';
  end if;
  return jsonb_build_object('ok', true, 'id', p_id, 'acao', p_acao);
exception when unique_violation then
  raise exception 'Já existe uma dúvida igual a esta.' using errcode = '23505';
end $$;

-- 9) Criar uma dúvida do zero (a atendente escreve pergunta e resposta; já nasce aprovada)
create or replace function public.kb_criar(p_pergunta text, p_resposta text, p_categoria text default 'geral', p_valida_ate date default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_perg text := btrim(public.kb_anonimizar(p_pergunta)); v_resp text := btrim(public.kb_anonimizar(p_resposta)); v_alertas text[]; v_id uuid;
begin
  perform public.kb_exigir_equipe();
  if length(v_perg) < 8 or length(v_resp) < 8 then raise exception 'Pergunta e resposta precisam ter pelo menos 8 letras.' using errcode = '22023'; end if;
  v_alertas := public.kb_alertas(v_resp);
  if cardinality(v_alertas) > 0 and p_valida_ate is null then
    raise exception 'Esta resposta tem data ou valor (%). Informe até quando ela vale ou tire isso do texto.', array_to_string(v_alertas, ', ') using errcode = '22023';
  end if;
  insert into public.kb_duvida (pergunta, resposta, categoria, origem, status, alertas, valida_ate, aprovada_por, aprovada_em)
  values (v_perg, v_resp, coalesce(nullif(btrim(p_categoria), ''), 'geral'), 'manual', 'aprovada', v_alertas, p_valida_ate, (select auth.uid()), now())
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
exception when unique_violation then
  raise exception 'Já existe uma dúvida igual a esta.' using errcode = '23505';
end $$;

-- 10) O que a atendente fez com a sugestão
--     aceitou: conta +1 | editou: conta +1 e o texto final vira candidata nova (passa pela curadoria) | recusou: conta +1;
--     com 3 ou mais recusas e mais recusas do que aceites, a resposta sai da busca e vai para "revisar".
create or replace function public.kb_feedback(p_duvida uuid, p_acao text, p_texto_final text default null, p_conversa uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d public.kb_duvida; v_texto text; v_nova uuid; v_revisar boolean := false;
begin
  perform public.kb_exigir_equipe();
  if p_acao not in ('aceitou', 'editou', 'recusou') then raise exception 'Ação inválida: use aceitou, editou ou recusou.' using errcode = '22023'; end if;
  select * into d from public.kb_duvida where id = p_duvida for update;
  if not found then raise exception 'Dúvida não encontrada.' using errcode = 'P0002'; end if;
  insert into public.kb_feedback (duvida_id, acao, por, conversa_id) values (p_duvida, p_acao, (select auth.uid()), p_conversa);
  if p_acao = 'aceitou' then
    update public.kb_duvida set aceitas = aceitas + 1 where id = p_duvida;
  elsif p_acao = 'editou' then
    update public.kb_duvida set editadas = editadas + 1 where id = p_duvida;
    v_texto := btrim(public.kb_anonimizar(coalesce(p_texto_final, '')));
    if length(v_texto) >= 8 and public.kb_norm(v_texto) <> public.kb_norm(d.resposta) then
      insert into public.kb_duvida (pergunta, resposta, categoria, origem, status, alertas, conversa_origem)
      values (d.pergunta, v_texto, d.categoria, 'sugestao_editada', 'candidata', public.kb_alertas(v_texto), p_conversa)
      on conflict (chave) do nothing returning id into v_nova;
    end if;
  else
    update public.kb_duvida set recusadas = recusadas + 1 where id = p_duvida returning * into d;
    if d.recusadas >= 3 and d.recusadas > d.aceitas and d.status = 'aprovada' then
      update public.kb_duvida set status = 'revisar', atualizado_em = now() where id = p_duvida;
      v_revisar := true;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'candidata_nova', v_nova, 'mandada_para_revisao', v_revisar);
end $$;

-- 11) Permissões: só usuário logado chama (e cada função confere o papel por dentro)
revoke all on function public.kb_buscar(text, int, real), public.kb_minerar_historico(timestamptz, int), public.kb_listar(text, text, int, int),
  public.kb_resumo(), public.kb_curar(uuid, text, text, text, text, date), public.kb_criar(text, text, text, date),
  public.kb_feedback(uuid, text, text, uuid), public.kb_exigir_equipe() from public, anon;
grant execute on function public.kb_buscar(text, int, real), public.kb_minerar_historico(timestamptz, int), public.kb_listar(text, text, int, int),
  public.kb_resumo(), public.kb_curar(uuid, text, text, text, text, date), public.kb_criar(text, text, text, date),
  public.kb_feedback(uuid, text, text, uuid) to authenticated;
revoke all on function public.kb_exigir_equipe() from authenticated;

-- DESFAZER (tudo é novo; não mexe em dado existente):
--   drop function if exists public.kb_buscar(text, int, real), public.kb_minerar_historico(timestamptz, int), public.kb_listar(text, text, int, int),
--     public.kb_resumo(), public.kb_curar(uuid, text, text, text, text, date), public.kb_criar(text, text, text, date),
--     public.kb_feedback(uuid, text, text, uuid), public.kb_exigir_equipe(), public.kb_alertas(text), public.kb_tirar_nomes(text, text[]),
--     public.kb_anonimizar(text), public.kb_norm(text);
--   drop table if exists public.kb_feedback, public.kb_duvida;
--   drop text search configuration if exists public.kb_pt;
