-- Autenticação por celular + senha (01/12/2026)
-- FLUXOGRAMA: entrada (celular + senha, cadastro, migração do PIN, esqueci minha senha) -> validação (SEMPRE no servidor: formato, política de senha, trava por celular/IP/aparelho,
--   código de 6 números no e-mail) -> processamento (bcrypt custo 12, sessão em app_aparelho, PIN desativado para sempre na migração) -> persistência (app_credencial, auth_log, auth_tentativa)
--   -> saída (jsonb com ok/erro/mensagem; mensagens iguais exista ou não o celular)
-- Documentação: docs/autenticacao-plano.md e docs/autenticacao-relatorio.md
--
-- ADITIVO: não apaga nada. Cria tabelas/colunas/funções novas e muda 3 funções antigas só com guardas que não alteram quem ainda usa PIN
--   (app_aparelho_validar, app_erro_json, app_pin_esqueci) + guarda de reautenticação em 6 operações sensíveis (só vale para sessões do método novo).
-- DESFAZER: reverter a tela basta. Para desligar o método novo no servidor: update public.config set valor='nao' where chave='app_acesso_modo' (desliga TUDO, inclusive o PIN).
--   Quem já migrou NÃO volta ao PIN (gatilho auth_pin_imutavel + hash aleatório): é proposital.
-- RESTAURAÇÃO DE BACKUP da plataforma anterior à migração reativa PINs: depois de restaurar, rode
--   update public.config set valor = '2000-01-01T00:00:00-03:00' where chave = 'auth_pin_legado_ate'; select public.auth_encerrar_pin_legado();

-- 0) Configurações (só insere se ainda não existirem)
insert into public.config (chave, valor) values
  ('auth_pin_legado_ate', '2027-01-31T23:59:59-03:00'),   -- prazo final do PIN: depois dele nenhum PIN funciona
  ('auth_exigir_migracao', 'nao'),                        -- 'sim' = o servidor recusa sessões de PIN (ligar só quando o chat de produção usar a senha)
  ('auth_codigo_validade_min', '15')
on conflict (chave) do nothing;

-- 1) Colunas novas
alter table public.app_paciente
  add column if not exists pin_desativado_em timestamptz,
  add column if not exists migrado_em timestamptz,
  add column if not exists telefone_confirmado_em timestamptz,
  add column if not exists email_confirmado_em timestamptz,
  add column if not exists dados_confirmados_em timestamptz,
  add column if not exists aceite_termos_em timestamptz,
  add column if not exists aceite_termos_versao text;

alter table public.app_aparelho
  add column if not exists metodo text not null default 'pin',
  add column if not exists etapa text,                 -- sessão PENDENTE (migração/recuperação): o servidor não libera dado nenhum até concluir
  add column if not exists origem text,
  add column if not exists expira_em timestamptz,      -- teto absoluto da sessão do método novo
  add column if not exists ocioso_dias integer,        -- dias sem uso até a sessão do aparelho vencer (método novo)
  add column if not exists reautenticado_ate timestamptz;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'app_aparelho_metodo_check') then
    alter table public.app_aparelho add constraint app_aparelho_metodo_check check (metodo in ('pin', 'senha'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'app_aparelho_etapa_check') then
    alter table public.app_aparelho add constraint app_aparelho_etapa_check check (etapa is null or etapa in ('email', 'dados', 'senha'));
  end if;
end $$;

-- o código de e-mail ganha finalidades novas (a lista antiga continua valendo)
alter table public.app_codigo_email drop constraint if exists app_codigo_email_finalidade_check;
alter table public.app_codigo_email add constraint app_codigo_email_finalidade_check
  check (finalidade = any (array['cadastro', 'esqueci_pin', 'migracao', 'recuperar_senha', 'telefone_novo', 'aviso_existente']));

-- 2) Tabelas novas (RLS ligada e SEM política: só as funções abaixo mexem)
create table if not exists public.app_credencial (
  paciente_id uuid primary key references public.app_paciente (id) on delete cascade,
  senha_hash text not null,
  criado_em timestamptz not null default now(),
  trocada_em timestamptz not null default now()
);
create table if not exists public.auth_tentativa (
  tipo text not null, chave text not null,
  falhas integer not null default 0, desde timestamptz not null default now(),
  bloqueado_ate timestamptz, atualizado_em timestamptz not null default now(),
  primary key (tipo, chave)
);
-- eventos de segurança: NUNCA guardam senha, token, código nem telefone; só o tipo, o cadastro (id) e um resumo do IP
create table if not exists public.auth_log (
  id bigint generated always as identity primary key, em timestamptz not null default now(),
  tipo text not null, paciente_id uuid, ip_hash text, detalhe text
);
create index if not exists auth_log_em_idx on public.auth_log (em);
create index if not exists auth_log_pac_idx on public.auth_log (paciente_id, em desc);
alter table public.app_credencial enable row level security;
alter table public.auth_tentativa enable row level security;
alter table public.auth_log enable row level security;
revoke all on public.app_credencial, public.auth_tentativa, public.auth_log from anon, authenticated;

-- 3) Cópia de segurança do estado de ANTES (sem pin_hash e sem token_hash: nunca guardamos credencial antiga em outro lugar)
create table if not exists public.auth_bkp_20261201_paciente as
  select id, telefone, nome, nascimento, email, cpf, sexo, mae, criado_em, atualizado_em, ultimo_acesso_em, telefone_verificado_em, conta_antiga_id, paciente_sugerido_id,
         revisar_motivo, revisao_resolvida_em, cadastro_conferido_em, ultima_selecao from public.app_paciente;
create table if not exists public.auth_bkp_20261201_filho as select * from public.app_filho;
create table if not exists public.auth_bkp_20261201_confianca as select * from public.app_contato_confianca;
create table if not exists public.auth_bkp_20261201_aparelho as select id, paciente_id, aparelho, criado_em, ultimo_uso_em from public.app_aparelho;
alter table public.auth_bkp_20261201_paciente enable row level security;
alter table public.auth_bkp_20261201_filho enable row level security;
alter table public.auth_bkp_20261201_confianca enable row level security;
alter table public.auth_bkp_20261201_aparelho enable row level security;
revoke all on public.auth_bkp_20261201_paciente, public.auth_bkp_20261201_filho, public.auth_bkp_20261201_confianca, public.auth_bkp_20261201_aparelho from anon, authenticated;
comment on table public.auth_bkp_20261201_paciente is 'Cópia de segurança antes da migração para senha (LGPD: apagar em 30 dias, até 31/12/2026: drop table das 4 auth_bkp_20261201_*).';

-- 4) O PIN de quem migrou nunca mais volta (nem por "esqueci o PIN", nem por restauração parcial)
create or replace function public.auth_pin_imutavel() returns trigger language plpgsql set search_path = '' as $f$
begin
  if old.pin_desativado_em is not null and (new.pin_hash is distinct from old.pin_hash or new.pin_desativado_em is distinct from old.pin_desativado_em) then
    raise exception 'pin_desativado' using hint = 'O PIN deste cadastro foi desativado e não pode ser reativado.';
  end if;
  return new;
end $f$;
drop trigger if exists auth_pin_imutavel on public.app_paciente;
create trigger auth_pin_imutavel before update of pin_hash, pin_desativado_em on public.app_paciente
  for each row execute function public.auth_pin_imutavel();

-- 5) Utilitários internos
create or replace function public.auth_cfg_ts(p_chave text) returns timestamptz language plpgsql stable security definer set search_path = '' as $f$
declare v text;
begin
  select valor into v from public.config where chave = p_chave;
  return v::timestamptz;
exception when others then return null;
end $f$;

create or replace function public.auth_ip_hash() returns text language plpgsql stable set search_path = '' as $f$
declare v_h jsonb; v_ip text;
begin
  begin v_h := current_setting('request.headers', true)::jsonb; exception when others then v_h := null; end;
  v_ip := coalesce(nullif(btrim(coalesce(v_h ->> 'cf-connecting-ip', '')), ''), nullif(btrim(split_part(coalesce(v_h ->> 'x-forwarded-for', ''), ',', 1)), ''), 'sem-ip');
  return substr(encode(sha256(convert_to('csi-auth:' || left(v_ip, 80), 'UTF8')), 'hex'), 1, 32);
end $f$;

create or replace function public.auth_chave_tel(p_tel text) returns text language sql immutable set search_path = '' as
$f$ select substr(encode(sha256(convert_to('csi-tel:' || coalesce(p_tel, ''), 'UTF8')), 'hex'), 1, 32) $f$;

create or replace function public.auth_registrar(p_tipo text, p_pac uuid default null, p_detalhe text default null) returns void language sql security definer set search_path = '' as
$f$ insert into public.auth_log (tipo, paciente_id, ip_hash, detalhe) values (left(p_tipo, 40), p_pac, public.auth_ip_hash(), left(p_detalhe, 80)) $f$;

-- Trava progressiva. celular/aparelho/código: 5 erros -> 1 min, 8 -> 5 min, 10 -> 15 min, 15+ -> 60 min (zera em 24 h sem erro). IP: 30 erros em 15 min -> 15 min.
create or replace function public.auth_trava_seg(p_tipo text, p_chave text) returns integer language sql stable security definer set search_path = '' as
$f$ select coalesce((select ceil(extract(epoch from (bloqueado_ate - now())))::int from public.auth_tentativa where tipo = p_tipo and chave = p_chave and bloqueado_ate > now()), 0) $f$;

create or replace function public.auth_trava_falha(p_tipo text, p_chave text) returns void language plpgsql security definer set search_path = '' as $f$
declare t public.auth_tentativa%rowtype; n integer; seg integer; v_desde timestamptz;
begin
  insert into public.auth_tentativa (tipo, chave) values (p_tipo, p_chave) on conflict do nothing;
  select * into t from public.auth_tentativa where tipo = p_tipo and chave = p_chave for update;
  if p_tipo = 'ip' then
    if t.desde < now() - interval '15 minutes' then n := 1; v_desde := now(); else n := t.falhas + 1; v_desde := t.desde; end if;
    seg := case when n >= 30 then 900 else 0 end;
  else
    if t.atualizado_em < now() - interval '24 hours' then n := 1; v_desde := now(); else n := t.falhas + 1; v_desde := t.desde; end if;
    seg := case when n >= 15 then 3600 when n >= 10 then 900 when n >= 8 then 300 when n >= 5 then 60 else 0 end;
  end if;
  update public.auth_tentativa set falhas = n, desde = v_desde, atualizado_em = now(),
    bloqueado_ate = case when seg > 0 then now() + make_interval(secs => seg) else bloqueado_ate end where tipo = p_tipo and chave = p_chave;
  if seg > 0 then perform public.auth_registrar('bloqueio', null, p_tipo); end if;
end $f$;

create or replace function public.auth_trava_zerar(p_tipo text, p_chave text) returns void language sql security definer set search_path = '' as
$f$ update public.auth_tentativa set falhas = 0, bloqueado_ate = null, atualizado_em = now() where tipo = p_tipo and chave = p_chave and (falhas <> 0 or bloqueado_ate is not null) $f$;

-- contador simples por janela (pedidos de código por IP etc.): true = passou do limite
create or replace function public.auth_contar(p_tipo text, p_chave text, p_janela interval, p_max integer) returns boolean language plpgsql security definer set search_path = '' as $f$
declare t public.auth_tentativa%rowtype; n integer;
begin
  insert into public.auth_tentativa (tipo, chave) values (p_tipo, p_chave) on conflict do nothing;
  select * into t from public.auth_tentativa where tipo = p_tipo and chave = p_chave for update;
  if t.desde < now() - p_janela then n := 1; else n := t.falhas + 1; end if;
  update public.auth_tentativa set falhas = n, desde = case when n = 1 then now() else t.desde end, atualizado_em = now() where tipo = p_tipo and chave = p_chave;
  return n > p_max;
end $f$;

create or replace function public.auth_trava_json(p_seg integer) returns jsonb language sql immutable set search_path = '' as
$f$ select jsonb_build_object('ok', false, 'erro', 'trava', 'segundos', p_seg,
  'mensagem', 'Muitas tentativas. Aguarde ' || case when p_seg <= 60 then '1 minuto' else ceil(p_seg / 60.0)::int || ' minutos' end || ' e tente de novo.') $f$;

create or replace function public.auth_reauth_json() returns jsonb language sql immutable set search_path = '' as
$f$ select jsonb_build_object('ok', false, 'erro', 'reautenticar', 'mensagem', 'Por segurança, digite a sua senha de novo para continuar.') $f$;

create or replace function public.auth_hash_falso() returns text language sql immutable set search_path = '' as
$f$ select '$2a$12$jz9uE2q/yfZjTc25liaCt.aP/x/RPQ3J3ktitbHvTWClZ5ZKe/OYG'::text $f$;   -- hash de uma senha que ninguém conhece: gasta o mesmo tempo quando o celular não existe

create or replace function public.auth_pin_aleatorio_hash() returns text language sql volatile set search_path = '' as
$f$ select extensions.crypt(encode(extensions.gen_random_bytes(32), 'hex'), extensions.gen_salt('bf', 4)) $f$;   -- PIN "desativado": um segredo aleatório que ninguém tem (nunca casa com 4 números)

create or replace function public.auth_versao_termos() returns text language sql immutable set search_path = '' as $f$ select '2026-12-01'::text $f$;

-- Política de senha. null = ok; senão a mensagem para o paciente. (O navegador repete as mesmas regras só para avisar na hora.)
create or replace function public.auth_senha_erro(p_senha text, p_tel text default null, p_cpf text default null, p_nasc date default null, p_nome text default null) returns text
language plpgsql stable set search_path = '' as $f$
declare v_n text; v_d text; v_base text; v_tok text; v_dn text[];
  v_comuns text[] := array['123456','1234567','12345678','123456789','1234567890','senha','senha123','senha1234','senha12','brasil','brasil123','qwerty','qwerty123','qwertyui','abc123','abc12345','abcd1234','password','password1','12341234','111111','000000','123123','654321','mudar123','clinica','clinica123','csi123','csi@123','csi2026','csi2027','salvador','salvador123','bahia','bahia123','iloveyou','amor123','deus123','deusefiel','minhasenha','minhasenha123','teste123','admin123','a1b2c3','1q2w3e4r','1q2w3e','q1w2e3r4','qwe123','asd123','zxc123','flamengo','corinthians','vitoria','vitoria123','paciente','paciente123','exame','exame123','consulta','consulta123'];
  v_seqs text[] := array['abcdefghijklmnopqrstuvwxyz','0123456789','qwertyuiop','asdfghjkl','zxcvbnm'];
  s text;
begin
  if p_senha is null or char_length(p_senha) < 6 then return 'A senha precisa ter pelo menos 6 caracteres.'; end if;
  if char_length(p_senha) > 64 or octet_length(p_senha) > 72 then return 'A senha pode ter no máximo 64 caracteres.'; end if;
  if p_senha ~ '[[:cntrl:]]' then return 'Use só letras, números, espaços e símbolos comuns.'; end if;
  if p_senha ~ '^\s|\s$' then return 'A senha não pode começar nem terminar com espaço.'; end if;
  v_n := lower(extensions.unaccent(p_senha)); v_d := regexp_replace(p_senha, '\D', '', 'g');
  if v_n ~ '^(.)\1+$' then return 'Não use o mesmo caractere repetido.'; end if;
  foreach s in array v_seqs loop
    if position(v_n in s) > 0 or position(v_n in reverse(s)) > 0 then return 'Não use letras ou números em sequência (123456, abcdef).'; end if;
  end loop;
  if v_n = any (v_comuns) then return 'Esta senha é muito comum. Escolha outra.'; end if;
  if p_tel is not null and p_tel ~ '^[0-9]{11}$' and (position(substr(p_tel, 3) in v_d) > 0 or position(p_tel in v_d) > 0) then return 'Não use o seu número de celular na senha.'; end if;
  if p_cpf is not null and p_cpf ~ '^[0-9]{11}$' and (position(p_cpf in v_d) > 0 or position(substr(p_cpf, 1, 6) in v_d) > 0) then return 'Não use o seu CPF na senha.'; end if;
  if p_nasc is not null and (position(to_char(p_nasc, 'DDMMYYYY') in v_d) > 0 or position(to_char(p_nasc, 'YYYYMMDD') in v_d) > 0 or position(to_char(p_nasc, 'DDMMYY') in v_d) > 0) then return 'Não use a sua data de nascimento na senha.'; end if;
  if p_nome is not null then
    v_base := regexp_replace(v_n, '[^a-z]+$', '');
    v_dn := regexp_split_to_array(lower(extensions.unaccent(btrim(p_nome))), '\s+');
    foreach v_tok in array v_dn loop
      if char_length(v_tok) >= 3 and v_base = v_tok then return 'Não use o seu nome na senha.'; end if;
    end loop;
  end if;
  if char_length(p_senha) < 8 and not (p_senha ~ '[[:alpha:]]' and p_senha ~ '[^[:alpha:]]') then return 'Com menos de 8 caracteres, misture letras com números ou símbolos.'; end if;
  return null;
end $f$;

create or replace function public.auth_hash(p_senha text) returns text language sql volatile set search_path = '' as
$f$ select extensions.crypt(p_senha, extensions.gen_salt('bf', 12)) $f$;

create or replace function public.auth_mascara_email(p_email text) returns text language sql immutable set search_path = '' as
$f$ select case when p_email ~ '@' then left(split_part(p_email, '@', 1), 1) || '***@' || split_part(p_email, '@', 2) end $f$;

-- Sessão do método novo (a mesma tabela do PIN: o resto do sistema só pergunta "este aparelho está liberado?")
create or replace function public.auth_sessao(p_token text) returns public.app_aparelho language sql stable security definer set search_path = '' as
$f$ select a.* from public.app_aparelho a where a.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
    and (a.expira_em is null or a.expira_em > now()) and a.ultimo_uso_em >= now() - make_interval(days => coalesce(a.ocioso_dias, 90)) $f$;

create or replace function public.auth_sessao_abrir(p_pac uuid, p_aparelho text, p_etapa text default null, p_origem text default null) returns text language plpgsql security definer set search_path = '' as $f$
declare v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if p_etapa is not null then delete from public.app_aparelho where paciente_id = p_pac and etapa is not null; end if;
  insert into public.app_aparelho (paciente_id, token_hash, aparelho, desbloqueada_ate, metodo, etapa, origem, expira_em, ocioso_dias, reautenticado_ate)
  values (p_pac, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), left(nullif(btrim(coalesce(p_aparelho, '')), ''), 120),
    case when p_etapa is null then now() + interval '30 minutes' end, 'senha', p_etapa, p_origem,
    case when p_etapa is null then now() + interval '90 days' else now() + interval '45 minutes' end,
    case when p_etapa is null then 30 end, case when p_etapa is null then now() + interval '10 minutes' end);
  if p_etapa is null then
    delete from public.app_aparelho where id in (select id from public.app_aparelho where paciente_id = p_pac and etapa is null order by ultimo_uso_em desc offset 5);
    update public.app_paciente set ultimo_acesso_em = now() where id = p_pac;
  end if;
  return v_token;
end $f$;

create or replace function public.auth_reauth_necessaria(p_token text) returns boolean language sql stable security definer set search_path = '' as
$f$ select exists (select 1 from public.app_aparelho a where a.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
    and a.metodo = 'senha' and a.etapa is null and (a.reautenticado_ate is null or a.reautenticado_ate < now())) $f$;

-- Códigos de e-mail (mesma tabela e mesmo envio do cadastro antigo; a atendente continua vendo o código no painel quando o e-mail não chega)
create or replace function public.auth_codigo_gerar(p_tel text, p_fin text, p_email text, p_nome text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_email text := lower(btrim(coalesce(p_email, ''))); v_min integer; v_id uuid; v_cod text;
begin
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or length(v_email) > 200 then v_email := ''; end if;
  if (select count(*) from public.app_codigo_email where telefone = p_tel and finalidade = p_fin and criado_em > now() - interval '1 hour') >= 3
     or (select count(*) from public.app_codigo_email where telefone = p_tel and criado_em > now() - interval '1 day') >= 8
     or (v_email <> '' and (select count(*) from public.app_codigo_email where email = v_email and criado_em > now() - interval '1 hour') >= 5)
  then return jsonb_build_object('ok', false, 'erro', 'muitos', 'mensagem', 'Você já pediu vários códigos. Espere um pouco ou fale com a clínica.'); end if;
  if (select count(*) from public.app_codigo_email where criado_em > now() - interval '1 hour') >= 300
  then return jsonb_build_object('ok', false, 'erro', 'limite', 'mensagem', 'Muitos pedidos agora. Tente de novo em alguns minutos.'); end if;
  select case when valor ~ '^[0-9]+$' then valor::int end into v_min from public.config where chave = 'auth_codigo_validade_min';
  v_min := least(greatest(coalesce(v_min, 15), 5), 120);
  update public.app_codigo_email set descartado_em = now() where telefone = p_tel and finalidade = p_fin and usado_em is null and descartado_em is null;
  v_cod := case when p_fin = 'aviso_existente' then '000000' else lpad((('x' || substr(md5(gen_random_uuid()::text), 1, 8))::bit(32)::bigint % 1000000)::text, 6, '0') end;
  insert into public.app_codigo_email (finalidade, telefone, nome, email, codigo, expira_em, envio)
  values (p_fin, p_tel, nullif(left(btrim(coalesce(p_nome, '')), 120), ''), nullif(v_email, ''), v_cod, now() + make_interval(mins => v_min), case when v_email = '' then 'sem_email' else 'pendente' end) returning id into v_id;
  if v_email <> '' then perform public.app_codigo_disparar(v_id); end if;
  return jsonb_build_object('ok', true, 'enviado', v_email <> '', 'validade_min', v_min);
end $f$;

-- confere o código SEM dizer quantas tentativas restam nem se existe código (igual para celular inexistente)
create or replace function public.auth_codigo_conferir(p_tel text, p_fin text, p_codigo text) returns uuid language plpgsql security definer set search_path = '' as $f$
declare c public.app_codigo_email%rowtype;
begin
  if coalesce(p_codigo, '') !~ '^[0-9]{6}$' or p_fin = 'aviso_existente' then return null; end if;
  select * into c from public.app_codigo_email where telefone = p_tel and finalidade = p_fin and usado_em is null and descartado_em is null and expira_em > now() and tentativas < 5
    order by criado_em desc limit 1 for update;
  if not found then return null; end if;
  if c.codigo = p_codigo then
    update public.app_codigo_email set validado_em = coalesce(validado_em, now()), expira_em = greatest(expira_em, now() + interval '30 minutes') where id = c.id;
    return c.id;
  end if;
  update public.app_codigo_email set tentativas = tentativas + 1, descartado_em = case when tentativas + 1 >= 5 then now() end where id = c.id;
  return null;
end $f$;

-- dados do titular para a tela "confira os seus dados" (CPF só mascarado; e-mail só mascarado)
create or replace function public.auth_dados_revisao(p_pac uuid) returns jsonb language sql stable security definer set search_path = '' as
$f$ select jsonb_build_object('nome', a.nome, 'nascimento', a.nascimento, 'telefone', a.telefone, 'email_mascara', public.auth_mascara_email(a.email),
  'cpf_salvo', a.cpf is not null, 'cpf_mascara', public.app_cpf_mascara(a.cpf), 'sexo', a.sexo, 'mae', a.mae,
  'filhos', coalesce((select jsonb_agg(jsonb_build_object('nome', f.nome, 'nascimento', f.nascimento) order by f.criado_em, f.id) from public.app_filho f where f.responsavel_id = a.id and f.removido_em is null), '[]'::jsonb))
  from public.app_paciente a where a.id = p_pac $f$;

-- 6) Funções antigas: só ganham guardas (cada uma conferida por teste)
create or replace function public.app_aparelho_validar(p_token text, p_exige boolean default true, out o_pac uuid, out o_aparelho uuid, out o_erro text)
returns record language plpgsql security definer set search_path to '' as $f$
declare a public.app_aparelho%rowtype;
begin
  if not public.app_modo() then o_erro := 'indisponivel'; return; end if;
  select * into a from public.app_aparelho where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
  if not found or a.ultimo_uso_em < now() - make_interval(days => coalesce(a.ocioso_dias, 90)) or (a.expira_em is not null and a.expira_em < now()) then o_erro := 'sessao'; return; end if;
  if a.etapa is not null then o_erro := 'bloqueado'; return; end if;   -- sessão pendente (migração/recuperação): só as funções auth_* a usam
  if a.metodo = 'pin' and coalesce((select valor from public.config where chave = 'auth_exigir_migracao'), 'nao') = 'sim'
     and exists (select 1 from public.app_paciente p where p.id = a.paciente_id and p.pin_desativado_em is null) then o_erro := 'migracao'; return; end if;
  if p_exige and (a.desbloqueada_ate is null or a.desbloqueada_ate < now()) then o_erro := 'bloqueado'; return; end if;
  update public.app_aparelho set ultimo_uso_em = now(),
    desbloqueada_ate = case when p_exige then now() + interval '30 minutes' else desbloqueada_ate end where id = a.id;
  o_pac := a.paciente_id; o_aparelho := a.id;
end $f$;

do $$
declare v_def text; v_novo text; v_nome text;
  v_pat text := '(if s\.o_erro is not null then return public\.app_erro_json\(s\.o_erro\); end if;)';
  v_guarda text := E'\\1\n  if public.auth_reauth_necessaria(p_token) then return public.auth_reauth_json(); end if;';
begin
  -- operações sensíveis: quem entrou pelo método novo precisa ter digitado a senha nos últimos 10 minutos (sessões de PIN seguem como antes)
  foreach v_nome in array array['app_confianca_salvar(text,text,text,text)', 'app_confianca_aceitar(text,text)', 'app_confianca_remover(text,uuid)',
                                'app_confianca_novo_codigo(text,uuid)', 'app_filho_remover(text,uuid)', 'app_pessoa_cpf_salvar(text,text,text)'] loop
    v_def := pg_get_functiondef(to_regprocedure('public.' || v_nome));
    if v_def like '%auth_reauth_necessaria%' then continue; end if;
    v_novo := regexp_replace(v_def, v_pat, v_guarda);
    if v_novo = v_def then raise exception 'guarda não aplicada em %', v_nome; end if;
    execute v_novo;
  end loop;
  -- mensagem do erro "migracao"
  v_def := pg_get_functiondef('public.app_erro_json(text)'::regprocedure);
  if v_def not like '%''migracao''%' then
    v_novo := regexp_replace(v_def, 'else ''Não foi possível concluir\.'' end', 'when ''migracao'' then ''Atualize o seu acesso: entre com o celular e a senha.'' else ''Não foi possível concluir.'' end');
    if v_novo = v_def then raise exception 'app_erro_json não alterada'; end if;
    execute v_novo;
  end if;
  -- "esqueci o PIN" não pode reativar o PIN de quem já migrou (o gatilho também impede)
  v_def := pg_get_functiondef('public.app_pin_esqueci(text,text,text,text,text)'::regprocedure);
  if v_def not like '%pin_desativado%' then
    v_novo := regexp_replace(v_def, '(if public\.app_norm\(p_nome\) = public\.app_norm\(a\.nome\) and public\.app_data\(p_nascimento\) = a\.nascimento then)',
      E'\\1\n if a.pin_desativado_em is not null then return jsonb_build_object(''ok'', false, ''erro'', ''pin_desativado'', ''mensagem'', ''Seu acesso agora é com celular e senha. Toque em Esqueci minha senha.''); end if;');
    if v_novo = v_def then raise exception 'app_pin_esqueci não alterada'; end if;
    execute v_novo;
  end if;
  -- registro de acesso aceita os eventos novos
  v_def := pg_get_functiondef('public.app_acesso_registrar(text,text,jsonb,jsonb)'::regprocedure);
  if v_def not like '%senha_esqueci%' then
    v_novo := regexp_replace(v_def, '''pin_esqueci'', ''abertura''\)', '''pin_esqueci'', ''abertura'', ''migracao'', ''senha_esqueci'')');
    if v_novo = v_def then raise exception 'app_acesso_registrar não alterada'; end if;
    execute v_novo;
  end if;
end $$;

-- 7) Funções públicas (chamadas pela tela)
create or replace function public.auth_publico() returns jsonb language plpgsql stable security definer set search_path = '' as $f$
declare v_ate timestamptz := public.auth_cfg_ts('auth_pin_legado_ate');
begin
  return jsonb_build_object('ok', true, 'ativo', public.app_modo(), 'senha_min', 6, 'senha_max', 64,
    'pin_legado_ativo', v_ate is not null and now() < v_ate, 'pin_legado_ate', v_ate,
    'pin_dias_restantes', case when v_ate is not null and now() < v_ate then ceil(extract(epoch from (v_ate - now())) / 86400)::int else 0 end,
    'codigo_validade_min', coalesce((select valor::int from public.config where chave = 'auth_codigo_validade_min' and valor ~ '^[0-9]+$'), 15));
end $f$;

create or replace function public.auth_estado(p_token text) returns jsonb language plpgsql stable security definer set search_path = '' as $f$
declare a public.app_aparelho%rowtype; p public.app_paciente%rowtype;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  select * into a from public.auth_sessao(p_token);
  if a.id is null then return public.app_erro_json('sessao'); end if;
  select * into p from public.app_paciente where id = a.paciente_id;
  return jsonb_build_object('ok', true, 'metodo', a.metodo, 'etapa', a.etapa, 'origem', a.origem,
    'bloqueada', a.etapa is null and (a.desbloqueada_ate is null or a.desbloqueada_ate < now()),
    'precisa_migrar', a.metodo = 'pin' and p.pin_desativado_em is null,
    'nome1', split_part(p.nome, ' ', 1),
    'revisao', case when a.etapa in ('dados', 'senha') then public.auth_dados_revisao(p.id) end);
end $f$;

-- Entrar: celular + senha
create or replace function public.auth_entrar(p_telefone text, p_senha text, p_aparelho text default null) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_tel text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'); v_ip text := public.auth_ip_hash(); v_kt text := public.auth_chave_tel(v_tel);
  a public.app_paciente%rowtype; c public.app_credencial%rowtype; v_seg integer; v_ok boolean := false; v_token text;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('tel', v_kt));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  if v_tel ~ '^[1-9]{2}9[0-9]{8}$' and char_length(coalesce(p_senha, '')) between 1 and 200 then
    select * into a from public.app_paciente where telefone = v_tel;
    if found then select * into c from public.app_credencial where paciente_id = a.id; end if;
  end if;
  if c.paciente_id is not null then v_ok := extensions.crypt(p_senha, c.senha_hash) = c.senha_hash;
  else perform extensions.crypt(left(coalesce(p_senha, ''), 200), public.auth_hash_falso()); end if;   -- mesmo tempo de resposta com ou sem cadastro
  if not v_ok then
    perform public.auth_trava_falha('tel', v_kt); perform public.auth_trava_falha('ip', v_ip);
    perform public.auth_registrar('login_falha', a.id);
    v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('tel', v_kt));
    if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
    return jsonb_build_object('ok', false, 'erro', 'login', 'mensagem', 'Celular ou senha incorretos.');
  end if;
  perform public.auth_trava_zerar('tel', v_kt);
  v_token := public.auth_sessao_abrir(a.id, p_aparelho);
  perform public.auth_registrar('login_ok', a.id);
  return jsonb_build_object('ok', true, 'token', v_token, 'metodo', 'senha', 'perfil', public.app_perfil_json(a.id));
end $f$;

-- Destravar o aparelho (30 min sem uso) e reautenticar para operação sensível: pede só a senha; trava por aparelho e por IP
create or replace function public.auth_desbloquear(p_token text, p_senha text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare a public.app_aparelho%rowtype; c public.app_credencial%rowtype; v_ip text := public.auth_ip_hash(); v_seg integer; v_ok boolean := false;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  select * into a from public.auth_sessao(p_token);
  if a.id is null then return jsonb_build_object('ok', false, 'erro', 'sessao', 'mensagem', 'Entre de novo com o celular e a senha.'); end if;
  if a.metodo <> 'senha' or a.etapa is not null then return jsonb_build_object('ok', false, 'erro', 'metodo', 'mensagem', 'Entre com o celular e a senha.'); end if;
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('disp', a.id::text));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  select * into c from public.app_credencial where paciente_id = a.paciente_id;
  if c.paciente_id is not null and char_length(coalesce(p_senha, '')) between 1 and 200 then v_ok := extensions.crypt(p_senha, c.senha_hash) = c.senha_hash; end if;
  if not v_ok then
    perform public.auth_trava_falha('disp', a.id::text); perform public.auth_trava_falha('ip', v_ip);
    perform public.auth_registrar('desbloqueio_falha', a.paciente_id);
    v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('disp', a.id::text));
    if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
    return jsonb_build_object('ok', false, 'erro', 'senha', 'mensagem', 'Senha incorreta.');
  end if;
  perform public.auth_trava_zerar('disp', a.id::text);
  update public.app_aparelho set desbloqueada_ate = now() + interval '30 minutes', reautenticado_ate = now() + interval '10 minutes', ultimo_uso_em = now() where id = a.id;
  update public.app_paciente set ultimo_acesso_em = now() where id = a.paciente_id;
  perform public.auth_registrar('desbloqueio_ok', a.paciente_id);
  return jsonb_build_object('ok', true, 'perfil', public.app_perfil_json(a.paciente_id));
end $f$;

-- Trocar a senha (pede a atual) e encerrar os outros aparelhos
create or replace function public.auth_senha_trocar(p_token text, p_atual text, p_nova text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare a public.app_aparelho%rowtype; p public.app_paciente%rowtype; c public.app_credencial%rowtype; v_ip text := public.auth_ip_hash(); v_seg integer; v_ok boolean := false; v_msg text;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  select * into a from public.auth_sessao(p_token);
  if a.id is null then return public.app_erro_json('sessao'); end if;
  if a.etapa is not null or a.metodo <> 'senha' then return public.app_erro_json('bloqueado'); end if;
  if a.desbloqueada_ate is null or a.desbloqueada_ate < now() then return public.app_erro_json('bloqueado'); end if;
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('disp', a.id::text));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  select * into c from public.app_credencial where paciente_id = a.paciente_id;
  if c.paciente_id is not null and char_length(coalesce(p_atual, '')) between 1 and 200 then v_ok := extensions.crypt(p_atual, c.senha_hash) = c.senha_hash; end if;
  if not v_ok then
    perform public.auth_trava_falha('disp', a.id::text); perform public.auth_trava_falha('ip', v_ip);
    v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('disp', a.id::text));
    if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
    return jsonb_build_object('ok', false, 'erro', 'senha', 'mensagem', 'A senha atual está incorreta.');
  end if;
  select * into p from public.app_paciente where id = a.paciente_id;
  v_msg := public.auth_senha_erro(p_nova, p.telefone, p.cpf, p.nascimento, p.nome);
  if v_msg is not null then return jsonb_build_object('ok', false, 'erro', 'senha_fraca', 'mensagem', v_msg); end if;
  if p_nova = p_atual then return jsonb_build_object('ok', false, 'erro', 'senha_fraca', 'mensagem', 'A senha nova precisa ser diferente da atual.'); end if;
  update public.app_credencial set senha_hash = public.auth_hash(p_nova), trocada_em = now() where paciente_id = a.paciente_id;
  delete from public.app_aparelho where paciente_id = a.paciente_id and id <> a.id;
  update public.app_aparelho set reautenticado_ate = now() + interval '10 minutes', desbloqueada_ate = now() + interval '30 minutes' where id = a.id;
  perform public.auth_trava_zerar('disp', a.id::text);
  perform public.auth_registrar('senha_trocada', a.paciente_id);
  return jsonb_build_object('ok', true);
end $f$;

create or replace function public.auth_encerrar_outros(p_token text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare s record; a public.app_aparelho%rowtype; n integer;
begin
  select * into s from public.app_aparelho_validar(p_token);
  if s.o_erro is not null then return public.app_erro_json(s.o_erro); end if;
  if public.auth_reauth_necessaria(p_token) then return public.auth_reauth_json(); end if;
  delete from public.app_aparelho where paciente_id = s.o_pac and id <> s.o_aparelho;
  get diagnostics n = row_count;
  perform public.auth_registrar('sessoes_encerradas', s.o_pac, n::text);
  return jsonb_build_object('ok', true, 'encerrados', n);
end $f$;

-- 7.1) Cadastro novo: e-mail confirmado por código é OBRIGATÓRIO (não depende de chave de configuração)
create or replace function public.auth_cadastro_codigo_pedir(p_telefone text, p_email text, p_nome text default null) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_tel text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'); v_email text := lower(btrim(coalesce(p_email, ''))); v_ip text := public.auth_ip_hash(); v_ex public.app_paciente%rowtype; r jsonb;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  if v_tel !~ '^[1-9]{2}9[0-9]{8}$' then return jsonb_build_object('ok', false, 'erro', 'celular', 'mensagem', 'Celular inválido. Use DDD + 9 dígitos.'); end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or length(v_email) > 200 then return jsonb_build_object('ok', false, 'erro', 'email', 'mensagem', 'Digite um e-mail válido para receber o código.'); end if;
  if public.auth_contar('codip', v_ip, interval '1 hour', 10) then return jsonb_build_object('ok', false, 'erro', 'muitos', 'mensagem', 'Muitos pedidos agora. Tente de novo em alguns minutos.'); end if;
  select * into v_ex from public.app_paciente where telefone = v_tel;
  if found then
    -- celular já cadastrado: a resposta é IGUAL; quem recebe o aviso é o e-mail que já está no cadastro (nunca o digitado)
    r := public.auth_codigo_gerar(v_tel, 'aviso_existente', v_ex.email, v_ex.nome);
    perform public.auth_registrar('cadastro_celular_existente', v_ex.id);
  else
    r := public.auth_codigo_gerar(v_tel, 'cadastro', v_email, p_nome);
    perform public.auth_registrar('cadastro_codigo_pedido');
  end if;
  if r ->> 'erro' in ('muitos', 'limite') then return r; end if;
  return jsonb_build_object('ok', true, 'enviado', true, 'email_mascara', public.auth_mascara_email(v_email), 'validade_min', coalesce((r ->> 'validade_min')::int, 15));
end $f$;

create or replace function public.auth_cadastro_codigo_validar(p_telefone text, p_codigo text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_tel text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'); v_ip text := public.auth_ip_hash(); v_kc text := public.auth_chave_tel('cod:' || v_tel); v_seg integer; v_id uuid;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('cod', v_kc));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  v_id := public.auth_codigo_conferir(v_tel, 'cadastro', regexp_replace(coalesce(p_codigo, ''), '\D', '', 'g'));
  if v_id is null then
    perform public.auth_trava_falha('cod', v_kc); perform public.auth_trava_falha('ip', v_ip);
    return jsonb_build_object('ok', false, 'erro', 'codigo', 'mensagem', 'Código incorreto ou vencido. Confira os 6 números ou peça um novo.');
  end if;
  perform public.auth_trava_zerar('cod', v_kc);
  return jsonb_build_object('ok', true);
end $f$;

create or replace function public.auth_cadastrar(p_telefone text, p_nome text, p_nascimento text, p_senha text, p_cpf text default null, p_filhos jsonb default '[]'::jsonb,
  p_confianca jsonb default null, p_aceite boolean default false, p_aparelho text default null) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_tel text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'); v_cpf text := nullif(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g'), '');
  v_cod public.app_codigo_email%rowtype; v_pin text; v_r jsonb; v_pac uuid; v_msg text; v_token text; v_i integer := 0; v_ip text := public.auth_ip_hash();
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  if p_aceite is not true then return jsonb_build_object('ok', false, 'erro', 'aceite', 'mensagem', 'Para criar o cadastro é preciso aceitar os Termos de Uso e a Política de Privacidade.'); end if;
  v_msg := public.auth_senha_erro(p_senha, v_tel, v_cpf, public.app_data(p_nascimento), p_nome);
  if v_msg is not null then return jsonb_build_object('ok', false, 'erro', 'senha_fraca', 'mensagem', v_msg); end if;
  select * into v_cod from public.app_codigo_email where telefone = v_tel and finalidade = 'cadastro' and validado_em > now() - interval '30 minutes' and usado_em is null and descartado_em is null
    order by validado_em desc limit 1 for update;
  if not found then return jsonb_build_object('ok', false, 'erro', 'codigo_email', 'mensagem', 'Confirme o seu e-mail com o código antes de criar a senha.'); end if;
  loop   -- o cadastro antigo exige um PIN: usamos um que ninguém conhece e já nasce desativado
    v_pin := lpad((abs(('x' || encode(extensions.gen_random_bytes(3), 'hex'))::bit(24)::int) % 10000)::text, 4, '0');
    exit when not public.app_pin_fraco(v_pin); v_i := v_i + 1; exit when v_i > 50;
  end loop;
  v_r := public.app_pin_criar(v_tel, p_nome, p_nascimento, v_pin, v_cpf, coalesce(p_filhos, '[]'::jsonb), p_confianca, p_aparelho, v_cod.email);
  if coalesce((v_r ->> 'ok')::boolean, false) is not true then
    perform public.auth_registrar('cadastro_recusado', null, v_r ->> 'erro');
    if v_r ->> 'erro' = 'telefone_cadastrado' then
      return jsonb_build_object('ok', false, 'erro', 'cadastro', 'mensagem', 'Não foi possível concluir o cadastro com estes dados. Se você já tem cadastro, volte e entre, ou toque em "Esqueci minha senha".');
    end if;
    if v_r ->> 'erro' = 'cpf_falta' then v_r := v_r || jsonb_build_object('mensagem', 'Informe o seu CPF para criar o cadastro.'); end if;
    return v_r;
  end if;
  select id into v_pac from public.app_paciente where telefone = v_tel;
  update public.app_paciente set pin_hash = public.auth_pin_aleatorio_hash(), pin_desativado_em = now(), email = coalesce(email, v_cod.email),
    telefone_confirmado_em = now(), email_confirmado_em = now(), dados_confirmados_em = now(), aceite_termos_em = now(), aceite_termos_versao = public.auth_versao_termos(), atualizado_em = now()
  where id = v_pac;
  update public.app_codigo_email set usado_em = coalesce(usado_em, now()) where id = v_cod.id;
  insert into public.app_credencial (paciente_id, senha_hash) values (v_pac, public.auth_hash(p_senha));
  delete from public.app_aparelho where paciente_id = v_pac;   -- a sessão que o caminho antigo abriu
  v_token := public.auth_sessao_abrir(v_pac, p_aparelho);
  perform public.auth_registrar('cadastro_ok', v_pac);
  return jsonb_build_object('ok', true, 'token', v_token, 'metodo', 'senha', 'perfil', public.app_perfil_json(v_pac));
end $f$;

-- 7.2) Migração de quem já usava o PIN: PIN (como antes) + código no e-mail JÁ CONFIRMADO no cadastro + dados + celular + senha
create or replace function public.auth_migrar_iniciar(p_pac uuid, p_dev uuid, p_aparelho text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare a public.app_paciente%rowtype; v_token text; r jsonb;
begin
  select * into a from public.app_paciente where id = p_pac;
  if p_dev is not null then
    update public.app_aparelho set etapa = 'email', origem = 'migracao', desbloqueada_ate = null, reautenticado_ate = null, expira_em = now() + interval '45 minutes' where id = p_dev;
  else
    v_token := public.auth_sessao_abrir(a.id, p_aparelho, 'email', 'migracao');
  end if;
  r := public.auth_codigo_gerar(a.telefone, 'migracao', a.email, a.nome);
  perform public.auth_registrar('migracao_iniciada', a.id);
  return jsonb_build_object('ok', true, 'token', v_token, 'etapa', 'email', 'enviado', coalesce((r ->> 'enviado')::boolean, false),
    'email_mascara', public.auth_mascara_email(a.email), 'sem_email', coalesce(a.email, '') = '', 'aviso_codigo', r ->> 'mensagem');
end $f$;

create or replace function public.auth_migrar_pin(p_telefone text, p_pin text, p_aparelho text default null) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_tel text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'); v_ip text := public.auth_ip_hash(); v_kt text := public.auth_chave_tel(v_tel);
  a public.app_paciente%rowtype; v_seg integer; v_ok boolean := false;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('tel', v_kt));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  if v_tel ~ '^[1-9]{2}9[0-9]{8}$' then select * into a from public.app_paciente where telefone = v_tel; end if;
  if a.id is not null and a.pin_desativado_em is null and not exists (select 1 from public.app_credencial where paciente_id = a.id) and coalesce(p_pin, '') ~ '^[0-9]{4}$' then
    v_ok := a.pin_hash = extensions.crypt(p_pin, a.pin_hash);
  else perform extensions.crypt(left(coalesce(p_pin, ''), 20), public.auth_hash_falso()); end if;
  if not v_ok then
    perform public.auth_trava_falha('tel', v_kt); perform public.auth_trava_falha('ip', v_ip);
    perform public.auth_registrar('migracao_pin_falha', a.id);
    v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('tel', v_kt));
    if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
    return jsonb_build_object('ok', false, 'erro', 'login', 'mensagem', 'Celular ou PIN incorretos. Se você já criou a sua senha, volte e toque em Entrar.');
  end if;
  perform public.auth_trava_zerar('tel', v_kt);
  return public.auth_migrar_iniciar(a.id, null, p_aparelho);
end $f$;

-- o aparelho já guardava uma sessão de PIN: ao digitar o PIN ela vira sessão pendente (continua sem liberar nada)
create or replace function public.auth_migrar_desbloquear(p_token text, p_pin text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare a public.app_aparelho%rowtype; p public.app_paciente%rowtype; v_ip text := public.auth_ip_hash(); v_seg integer; v_ok boolean := false;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  select * into a from public.auth_sessao(p_token);
  if a.id is null then return jsonb_build_object('ok', false, 'erro', 'sessao', 'mensagem', 'Entre de novo com o celular e o PIN.'); end if;
  if a.etapa is not null then return jsonb_build_object('ok', true, 'etapa', a.etapa); end if;   -- já estava no meio da migração
  if a.metodo <> 'pin' then return jsonb_build_object('ok', false, 'erro', 'metodo', 'mensagem', 'Entre com o celular e a senha.'); end if;
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('disp', a.id::text));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  select * into p from public.app_paciente where id = a.paciente_id;
  if p.pin_desativado_em is null and coalesce(p_pin, '') ~ '^[0-9]{4}$' then v_ok := p.pin_hash = extensions.crypt(p_pin, p.pin_hash); end if;
  if not v_ok then
    perform public.auth_trava_falha('disp', a.id::text); perform public.auth_trava_falha('ip', v_ip);
    v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('disp', a.id::text));
    if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
    return jsonb_build_object('ok', false, 'erro', 'pin', 'mensagem', 'PIN incorreto.');
  end if;
  perform public.auth_trava_zerar('disp', a.id::text);
  return public.auth_migrar_iniciar(p.id, a.id, null);
end $f$;

-- código do e-mail da migração
create or replace function public.auth_etapa_codigo(p_token text, p_codigo text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare a public.app_aparelho%rowtype; p public.app_paciente%rowtype; v_ip text := public.auth_ip_hash(); v_seg integer; v_id uuid; v_kc text; v_prox text;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  select * into a from public.auth_sessao(p_token);
  if a.id is null then return jsonb_build_object('ok', false, 'erro', 'sessao', 'mensagem', 'Esta etapa venceu. Comece de novo.'); end if;
  if a.etapa is distinct from 'email' then return jsonb_build_object('ok', false, 'erro', 'etapa', 'mensagem', 'Esta etapa já foi concluída.'); end if;
  select * into p from public.app_paciente where id = a.paciente_id;
  v_kc := public.auth_chave_tel('cod:' || p.telefone);
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('cod', v_kc));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  v_id := public.auth_codigo_conferir(p.telefone, 'migracao', regexp_replace(coalesce(p_codigo, ''), '\D', '', 'g'));
  if v_id is null then
    perform public.auth_trava_falha('cod', v_kc); perform public.auth_trava_falha('ip', v_ip);
    return jsonb_build_object('ok', false, 'erro', 'codigo', 'mensagem', 'Código incorreto ou vencido. Confira os 6 números ou peça um novo.');
  end if;
  perform public.auth_trava_zerar('cod', v_kc);
  update public.app_codigo_email set usado_em = now() where id = v_id;
  v_prox := case when p.dados_confirmados_em is null then 'dados' else 'senha' end;
  update public.app_aparelho set etapa = v_prox, expira_em = now() + interval '45 minutes' where id = a.id;
  return jsonb_build_object('ok', true, 'etapa', v_prox, 'revisao', public.auth_dados_revisao(p.id));
end $f$;

create or replace function public.auth_migrar_reenviar(p_token text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare a public.app_aparelho%rowtype; p public.app_paciente%rowtype; r jsonb;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  select * into a from public.auth_sessao(p_token);
  if a.id is null or a.etapa is distinct from 'email' then return jsonb_build_object('ok', false, 'erro', 'sessao', 'mensagem', 'Esta etapa venceu. Comece de novo.'); end if;
  select * into p from public.app_paciente where id = a.paciente_id;
  r := public.auth_codigo_gerar(p.telefone, 'migracao', p.email, p.nome);
  if r ->> 'ok' <> 'true' then return r; end if;
  return jsonb_build_object('ok', true, 'enviado', (r ->> 'enviado')::boolean, 'email_mascara', public.auth_mascara_email(p.email));
end $f$;

-- 7.3) Esqueci minha senha: celular + nascimento -> código no e-mail do cadastro -> tela de dados/senha. Resposta SEMPRE igual.
create or replace function public.auth_recuperar_pedir(p_telefone text, p_nascimento text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_tel text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'); v_ip text := public.auth_ip_hash(); v_kr text := public.auth_chave_tel('rec:' || v_tel);
  a public.app_paciente%rowtype; v_nasc date := public.app_data(p_nascimento);
  v_igual jsonb := jsonb_build_object('ok', true, 'mensagem', 'Se os dados estiverem corretos, enviamos um código para o e-mail do seu cadastro. Ele vale por poucos minutos.');
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  if public.auth_contar('recip', v_ip, interval '1 hour', 10) then return jsonb_build_object('ok', false, 'erro', 'muitos', 'mensagem', 'Muitos pedidos agora. Tente de novo em alguns minutos.'); end if;
  if public.auth_trava_seg('rec', v_kr) > 0 then return v_igual; end if;
  if v_tel ~ '^[1-9]{2}9[0-9]{8}$' then select * into a from public.app_paciente where telefone = v_tel; end if;
  if a.id is null or v_nasc is null or a.nascimento <> v_nasc then
    perform public.auth_trava_falha('rec', v_kr);
    perform public.auth_registrar('recuperar_dados_nao_conferem', a.id);
    return v_igual;
  end if;
  perform public.auth_codigo_gerar(a.telefone, 'recuperar_senha', a.email, a.nome);   -- sem e-mail utilizável: o código fica visível só para a atendente
  perform public.auth_registrar('recuperar_pedido', a.id);
  return v_igual;
end $f$;

create or replace function public.auth_recuperar_codigo(p_telefone text, p_codigo text, p_aparelho text default null) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_tel text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'); v_ip text := public.auth_ip_hash(); v_kc text := public.auth_chave_tel('cod:' || v_tel);
  a public.app_paciente%rowtype; v_seg integer; v_id uuid; v_prox text; v_token text;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('cod', v_kc));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  if v_tel ~ '^[1-9]{2}9[0-9]{8}$' then select * into a from public.app_paciente where telefone = v_tel; end if;
  if a.id is not null then v_id := public.auth_codigo_conferir(v_tel, 'recuperar_senha', regexp_replace(coalesce(p_codigo, ''), '\D', '', 'g')); end if;
  if v_id is null then
    perform public.auth_trava_falha('cod', v_kc); perform public.auth_trava_falha('ip', v_ip);
    return jsonb_build_object('ok', false, 'erro', 'codigo', 'mensagem', 'Código incorreto ou vencido. Confira os 6 números ou peça um novo.');
  end if;
  perform public.auth_trava_zerar('cod', v_kc);
  update public.app_codigo_email set usado_em = now() where id = v_id;
  v_prox := case when a.dados_confirmados_em is null then 'dados' else 'senha' end;
  v_token := public.auth_sessao_abrir(a.id, p_aparelho, v_prox, 'recuperacao');
  perform public.auth_registrar('recuperar_codigo_ok', a.id);
  return jsonb_build_object('ok', true, 'token', v_token, 'etapa', v_prox, 'revisao', public.auth_dados_revisao(a.id));
end $f$;

-- Conclui migração/recuperação NUMA transação: dados + celular confirmado + termos + senha; desativa o PIN; encerra os outros aparelhos; libera a sessão
create or replace function public.auth_concluir(p_token text, p_dados jsonb, p_senha text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare a public.app_aparelho%rowtype; p public.app_paciente%rowtype; d jsonb := coalesce(p_dados, '{}'::jsonb);
  v_tel text; v_nome text; v_nasc date; v_cpf text; v_sexo text; v_mae text; v_msg text; v_mudou boolean := false; v_novo_pin boolean;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  select * into a from public.auth_sessao(p_token);
  if a.id is null then return jsonb_build_object('ok', false, 'erro', 'sessao', 'mensagem', 'Esta etapa venceu. Comece de novo.'); end if;
  if a.etapa is null or a.etapa = 'email' then return jsonb_build_object('ok', false, 'erro', 'etapa', 'mensagem', 'Falta confirmar o código do e-mail.'); end if;
  select * into p from public.app_paciente where id = a.paciente_id for update;
  v_novo_pin := p.pin_desativado_em is null;
  v_tel := p.telefone; v_nome := p.nome; v_nasc := p.nascimento; v_cpf := p.cpf; v_sexo := p.sexo; v_mae := p.mae;
  if a.etapa = 'dados' then
    if coalesce(d ->> 'aceite', '') <> 'true' then return jsonb_build_object('ok', false, 'erro', 'aceite', 'mensagem', 'Para continuar é preciso aceitar os Termos de Uso e a Política de Privacidade.'); end if;
    if coalesce(d ->> 'dados_conferidos', '') <> 'true' then return jsonb_build_object('ok', false, 'erro', 'dados', 'mensagem', 'Confirme que os seus dados estão corretos.'); end if;
    if coalesce(d ->> 'telefone_confirmado', '') <> 'true' then return jsonb_build_object('ok', false, 'erro', 'telefone', 'mensagem', 'Confirme o seu celular.'); end if;
    if nullif(d ->> 'telefone', '') is not null then
      v_tel := regexp_replace(d ->> 'telefone', '\D', '', 'g');
      if v_tel !~ '^[1-9]{2}9[0-9]{8}$' then return jsonb_build_object('ok', false, 'erro', 'celular', 'mensagem', 'Celular inválido. Use DDD + 9 dígitos.'); end if;
      if v_tel <> p.telefone and exists (select 1 from public.app_paciente where telefone = v_tel) then
        return jsonb_build_object('ok', false, 'erro', 'celular', 'mensagem', 'Este número não pode ser usado aqui. Use outro ou fale com a clínica.'); end if;
    end if;
    if nullif(btrim(coalesce(d ->> 'nome', '')), '') is not null then
      v_nome := btrim(regexp_replace(d ->> 'nome', '\s+', ' ', 'g'));
      if not public.app_nome_ok(v_nome) then return jsonb_build_object('ok', false, 'erro', 'nome', 'mensagem', 'Digite nome e sobrenome completos.'); end if;
    end if;
    if nullif(d ->> 'nascimento', '') is not null then
      v_nasc := public.app_data(d ->> 'nascimento');
      if v_nasc is null or v_nasc > public.app_hoje() or v_nasc < date '1900-01-01' then return jsonb_build_object('ok', false, 'erro', 'nascimento', 'mensagem', 'Data de nascimento inválida.'); end if;
      if public.app_idade(v_nasc) < 18 then return jsonb_build_object('ok', false, 'erro', 'menor', 'mensagem', 'O cadastro principal precisa ser de um maior de 18 anos.'); end if;
    end if;
    if nullif(regexp_replace(coalesce(d ->> 'cpf', ''), '\D', '', 'g'), '') is not null then
      v_cpf := regexp_replace(d ->> 'cpf', '\D', '', 'g');
      if not public.fluxo_cpf_ok(v_cpf) then return jsonb_build_object('ok', false, 'erro', 'cpf', 'mensagem', 'Os números do CPF não conferem. Confira, por favor.'); end if;
    end if;
    if v_cpf is null then return jsonb_build_object('ok', false, 'erro', 'cpf_falta', 'mensagem', 'Informe o seu CPF para continuar.'); end if;
    if nullif(d ->> 'sexo', '') is not null then
      if d ->> 'sexo' not in ('M', 'F') then return jsonb_build_object('ok', false, 'erro', 'sexo', 'mensagem', 'Escolha o sexo.'); end if;
      v_sexo := d ->> 'sexo';
    end if;
    if jsonb_exists(d, 'mae') then
      v_mae := nullif(btrim(coalesce(d ->> 'mae', '')), '');
      if v_mae is not null and (char_length(v_mae) < 3 or char_length(v_mae) > 100 or v_mae ~ '[<>{}\\]') then return jsonb_build_object('ok', false, 'erro', 'mae', 'mensagem', 'Confira o nome da mãe (mínimo de 3 letras, sem símbolos).'); end if;
    end if;
  end if;
  v_msg := public.auth_senha_erro(p_senha, v_tel, v_cpf, v_nasc, v_nome);
  if v_msg is not null then return jsonb_build_object('ok', false, 'erro', 'senha_fraca', 'mensagem', v_msg); end if;
  begin
    if a.etapa = 'dados' then
      update public.app_paciente set telefone = v_tel, nome = v_nome, nascimento = v_nasc, cpf = v_cpf, sexo = v_sexo, mae = v_mae, atualizado_em = now(),
        dados_confirmados_em = now(), telefone_confirmado_em = now(), aceite_termos_em = now(), aceite_termos_versao = public.auth_versao_termos() where id = p.id;
      v_mudou := (v_tel, v_nome, v_nasc, v_cpf) is distinct from (p.telefone, p.nome, p.nascimento, p.cpf);
    end if;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'erro', 'celular', 'mensagem', 'Este número não pode ser usado aqui. Use outro ou fale com a clínica.');
  end;
  update public.app_paciente set email_confirmado_em = now(), migrado_em = case when v_novo_pin then coalesce(migrado_em, now()) else migrado_em end,
    pin_hash = case when v_novo_pin then public.auth_pin_aleatorio_hash() else pin_hash end,
    pin_desativado_em = case when v_novo_pin then now() else pin_desativado_em end, pin_falhas = 0, pin_bloqueado_ate = null where id = p.id;
  insert into public.app_credencial (paciente_id, senha_hash) values (p.id, public.auth_hash(p_senha))
    on conflict (paciente_id) do update set senha_hash = excluded.senha_hash, trocada_em = now();
  delete from public.app_aparelho where paciente_id = p.id and id <> a.id;
  update public.app_aparelho set etapa = null, origem = null, metodo = 'senha', desbloqueada_ate = now() + interval '30 minutes', reautenticado_ate = now() + interval '10 minutes',
    expira_em = now() + interval '90 days', ocioso_dias = 30, ultimo_uso_em = now() where id = a.id;
  perform public.auth_trava_zerar('tel', public.auth_chave_tel(p.telefone)); perform public.auth_trava_zerar('tel', public.auth_chave_tel(v_tel));
  if v_mudou then perform public.app_conferir_cadastro(p.id); end if;
  perform public.auth_registrar(case when a.origem = 'migracao' then 'migracao_ok' else 'senha_redefinida' end, p.id, case when v_novo_pin then 'pin_desativado' end);
  return jsonb_build_object('ok', true, 'token', p_token, 'metodo', 'senha', 'perfil', public.app_perfil_json(p.id));
end $f$;

-- 7.4) Troca de celular depois de logado: senha recente + código no e-mail do cadastro
create or replace function public.auth_telefone_pedir(p_token text, p_novo text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare s record; p public.app_paciente%rowtype; v_novo text := regexp_replace(coalesce(p_novo, ''), '\D', '', 'g'); r jsonb;
begin
  select * into s from public.app_aparelho_validar(p_token);
  if s.o_erro is not null then return public.app_erro_json(s.o_erro); end if;
  if public.auth_reauth_necessaria(p_token) then return public.auth_reauth_json(); end if;
  select * into p from public.app_paciente where id = s.o_pac;
  if v_novo !~ '^[1-9]{2}9[0-9]{8}$' then return jsonb_build_object('ok', false, 'erro', 'celular', 'mensagem', 'Celular inválido. Use DDD + 9 dígitos.'); end if;
  if v_novo = p.telefone or exists (select 1 from public.app_paciente where telefone = v_novo) then
    return jsonb_build_object('ok', false, 'erro', 'celular', 'mensagem', 'Este número não pode ser usado aqui. Use outro ou fale com a clínica.'); end if;
  r := public.auth_codigo_gerar(p.telefone, 'telefone_novo', p.email, p.nome);
  if r ->> 'ok' <> 'true' then return r; end if;
  perform public.auth_registrar('telefone_codigo_pedido', p.id);
  return jsonb_build_object('ok', true, 'enviado', (r ->> 'enviado')::boolean, 'email_mascara', public.auth_mascara_email(p.email));
end $f$;

create or replace function public.auth_telefone_confirmar(p_token text, p_novo text, p_codigo text) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare s record; p public.app_paciente%rowtype; v_novo text := regexp_replace(coalesce(p_novo, ''), '\D', '', 'g'); v_id uuid; v_ip text := public.auth_ip_hash(); v_kc text; v_seg integer;
begin
  select * into s from public.app_aparelho_validar(p_token);
  if s.o_erro is not null then return public.app_erro_json(s.o_erro); end if;
  if public.auth_reauth_necessaria(p_token) then return public.auth_reauth_json(); end if;
  select * into p from public.app_paciente where id = s.o_pac for update;
  v_kc := public.auth_chave_tel('cod:' || p.telefone);
  v_seg := greatest(public.auth_trava_seg('ip', v_ip), public.auth_trava_seg('cod', v_kc));
  if v_seg > 0 then return public.auth_trava_json(v_seg); end if;
  if v_novo !~ '^[1-9]{2}9[0-9]{8}$' then return jsonb_build_object('ok', false, 'erro', 'celular', 'mensagem', 'Celular inválido. Use DDD + 9 dígitos.'); end if;
  v_id := public.auth_codigo_conferir(p.telefone, 'telefone_novo', regexp_replace(coalesce(p_codigo, ''), '\D', '', 'g'));
  if v_id is null then
    perform public.auth_trava_falha('cod', v_kc); perform public.auth_trava_falha('ip', v_ip);
    return jsonb_build_object('ok', false, 'erro', 'codigo', 'mensagem', 'Código incorreto ou vencido. Confira os 6 números ou peça um novo.');
  end if;
  begin
    update public.app_paciente set telefone = v_novo, telefone_confirmado_em = now(), atualizado_em = now() where id = p.id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'erro', 'celular', 'mensagem', 'Este número não pode ser usado aqui. Use outro ou fale com a clínica.');
  end;
  update public.app_codigo_email set usado_em = now() where id = v_id;
  delete from public.app_aparelho where paciente_id = p.id and id <> s.o_aparelho;
  perform public.app_conferir_cadastro(p.id);
  perform public.auth_trava_zerar('cod', v_kc);
  perform public.auth_registrar('telefone_trocado', p.id);
  return jsonb_build_object('ok', true, 'perfil', public.app_perfil_json(p.id));
end $f$;

-- 7.5) Conta antiga (e-mail e senha do chat): importa o histórico como antes, mas cria SENHA em vez de PIN. Só para quem está logado na conta antiga.
create or replace function public.auth_conta_antiga_concluir(p_senha text, p_telefone text default null, p_nome text default null, p_nascimento text default null,
  p_filhos jsonb default null, p_telefone_confirmado boolean default false, p_aceite boolean default false, p_aparelho text default null) returns jsonb language plpgsql security definer set search_path = '' as $f$
declare v_uid uuid := (select auth.uid()); v_pin text; v_r jsonb; v_pac uuid; v_msg text; v_token text; v_i integer := 0; v_ok_email boolean; a public.app_paciente%rowtype;
begin
  if not public.app_modo() then return public.app_erro_json('indisponivel'); end if;
  if v_uid is null then return jsonb_build_object('ok', false, 'erro', 'sem_conta', 'mensagem', 'Entre com o e-mail e a senha da sua conta antiga.'); end if;
  if p_aceite is not true then return jsonb_build_object('ok', false, 'erro', 'aceite', 'mensagem', 'Para continuar é preciso aceitar os Termos de Uso e a Política de Privacidade.'); end if;
  if p_telefone_confirmado is not true then return jsonb_build_object('ok', false, 'erro', 'telefone', 'mensagem', 'Confirme o seu celular.'); end if;
  loop
    v_pin := lpad((abs(('x' || encode(extensions.gen_random_bytes(3), 'hex'))::bit(24)::int) % 10000)::text, 4, '0');
    exit when not public.app_pin_fraco(v_pin); v_i := v_i + 1; exit when v_i > 50;
  end loop;
  v_r := public.app_conta_antiga_migrar(v_pin, p_telefone, p_nome, p_nascimento, p_filhos, p_aparelho);
  if coalesce((v_r ->> 'ok')::boolean, false) is not true then
    if v_r ->> 'erro' = 'ja_migrada' then v_r := v_r || jsonb_build_object('mensagem', 'Você já tem acesso. Entre com o celular e a senha.'); end if;
    if v_r ->> 'erro' = 'telefone_cadastrado' then v_r := jsonb_build_object('ok', false, 'erro', 'cadastro', 'mensagem', 'Este número não pode ser usado aqui. Use outro ou fale com a clínica.'); end if;
    return v_r;
  end if;
  select * into a from public.app_paciente where conta_antiga_id = v_uid;
  v_pac := a.id;
  v_msg := public.auth_senha_erro(p_senha, a.telefone, a.cpf, a.nascimento, a.nome);
  if v_msg is not null then raise exception 'senha_fraca:%', v_msg; end if;   -- desfaz a importação inteira (o chamador trata a mensagem)
  v_ok_email := coalesce((select email_confirmed_at is not null from auth.users where id = v_uid), false);
  update public.app_paciente set pin_hash = public.auth_pin_aleatorio_hash(), pin_desativado_em = now(), migrado_em = now(),
    telefone_confirmado_em = now(), email_confirmado_em = case when v_ok_email then now() end, dados_confirmados_em = now(),
    aceite_termos_em = now(), aceite_termos_versao = public.auth_versao_termos(), atualizado_em = now() where id = v_pac;
  insert into public.app_credencial (paciente_id, senha_hash) values (v_pac, public.auth_hash(p_senha));
  delete from public.app_aparelho where paciente_id = v_pac;
  v_token := public.auth_sessao_abrir(v_pac, p_aparelho);
  perform public.auth_registrar('conta_antiga_ok', v_pac);
  return jsonb_build_object('ok', true, 'token', v_token, 'metodo', 'senha', 'perfil', public.app_perfil_json(v_pac));
exception when others then
  if sqlerrm like 'senha_fraca:%' then return jsonb_build_object('ok', false, 'erro', 'senha_fraca', 'mensagem', substr(sqlerrm, 13)); end if;
  raise;
end $f$;

-- 8) Prazo do PIN, limpeza e conferência de integridade
create or replace function public.auth_encerrar_pin_legado() returns integer language plpgsql security definer set search_path = '' as $f$
declare v_ate timestamptz := public.auth_cfg_ts('auth_pin_legado_ate'); n integer;
begin
  if v_ate is null or now() < v_ate then return 0; end if;
  update public.app_paciente set pin_hash = public.auth_pin_aleatorio_hash(), pin_desativado_em = now() where pin_desativado_em is null;
  get diagnostics n = row_count;
  delete from public.app_aparelho where metodo = 'pin';
  if n > 0 then perform public.auth_registrar('pin_legado_encerrado', null, n::text); end if;
  return n;
end $f$;

create or replace function public.auth_limpar() returns void language plpgsql security definer set search_path = '' as $f$
begin
  delete from public.app_aparelho where (metodo = 'senha' or etapa is not null) and (expira_em < now() or ultimo_uso_em < now() - make_interval(days => coalesce(ocioso_dias, 90)));
  -- depois de 3 dias o código perde nome, e-mail, celular e número (mesma regra do cadastro antigo; LGPD: minimização)
  update public.app_codigo_email set nome = null, email = null, telefone = '00000000000', codigo = '000000', descartado_em = coalesce(descartado_em, now())
    where criado_em < now() - interval '3 days' and telefone <> '00000000000';
  delete from public.auth_log where em < now() - interval '180 days';
  delete from public.auth_tentativa where atualizado_em < now() - interval '7 days';
end $f$;

create or replace function public.auth_conferir_integridade() returns jsonb language sql stable security definer set search_path = '' as $f$
select jsonb_build_object(
  'pacientes_antes', (select count(*) from public.auth_bkp_20261201_paciente), 'pacientes_agora', (select count(*) from public.app_paciente),
  'pacientes_que_sumiram', (select count(*) from public.auth_bkp_20261201_paciente b where not exists (select 1 from public.app_paciente a where a.id = b.id)),
  'dados_alterados', (select count(*) from public.auth_bkp_20261201_paciente b join public.app_paciente a on a.id = b.id
      where (a.telefone, a.nome, a.nascimento, a.email, a.cpf) is distinct from (b.telefone, b.nome, b.nascimento, b.email, b.cpf)),
  'filhos_antes', (select count(*) from public.auth_bkp_20261201_filho where removido_em is null), 'filhos_agora', (select count(*) from public.app_filho where removido_em is null),
  'filhos_que_sumiram', (select count(*) from public.auth_bkp_20261201_filho b where b.removido_em is null and not exists (select 1 from public.app_filho f where f.id = b.id and f.removido_em is null)),
  'confianca_que_sumiu', (select count(*) from public.auth_bkp_20261201_confianca b where b.removido_em is null and not exists (select 1 from public.app_contato_confianca c where c.id = b.id and c.removido_em is null)),
  'com_senha', (select count(*) from public.app_credencial), 'pin_desativado', (select count(*) from public.app_paciente where pin_desativado_em is not null),
  'sem_senha_e_sem_pin', (select count(*) from public.app_paciente a where a.pin_desativado_em is not null and not exists (select 1 from public.app_credencial c where c.paciente_id = a.id))) $f$;

-- 9) Permissões: as funções internas ficam fechadas; só as públicas abrem para a tela
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and (p.proname like 'auth\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', r.f);
    execute format('grant execute on function %s to service_role', r.f);
  end loop;
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('auth_publico', 'auth_estado', 'auth_entrar', 'auth_desbloquear', 'auth_senha_trocar', 'auth_encerrar_outros',
             'auth_cadastro_codigo_pedir', 'auth_cadastro_codigo_validar', 'auth_cadastrar', 'auth_migrar_pin', 'auth_migrar_desbloquear', 'auth_etapa_codigo', 'auth_migrar_reenviar',
             'auth_recuperar_pedir', 'auth_recuperar_codigo', 'auth_concluir', 'auth_telefone_pedir', 'auth_telefone_confirmar') loop
    execute format('grant execute on function %s to anon, authenticated', r.f);
  end loop;
  execute format('grant execute on function %s to authenticated', 'public.auth_conta_antiga_concluir(text,text,text,text,jsonb,boolean,boolean,text)'::regprocedure);   -- só quem está logado na conta antiga
end $$;

-- 10) Rotina diária: limpeza e, depois do prazo, desativa os PINs que sobraram
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('auth-limpeza', '37 7 * * *', 'select public.auth_limpar(); select public.auth_encerrar_pin_legado();');
  end if;
end $$;
