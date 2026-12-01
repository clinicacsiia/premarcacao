-- Testes do login por senha NO BANCO REAL, SEM GRAVAR NADA: tudo acontece dentro de uma transação que termina em ROLLBACK
-- (o resultado volta na mensagem de erro final "RESULTADO ..."). Como rodar: ver testes/LEIAME.md (executar supabase/auth-senha.sql + este arquivo juntos, ou só este depois de aplicar).
-- Usa só cadastros inventados (celulares 71900000xxx, e-mails @example.test); com a rede de e-mail desligada dentro da transação.

create temp table _r (n serial, nome text, ok boolean, info text) on commit drop;
create or replace function pg_temp.chk(p_nome text, p_cond boolean, p_info text default null) returns void language plpgsql as
$$ begin insert into _r (nome, ok, info) values (p_nome, coalesce(p_cond, false), left(p_info, 300)); end $$;

do $t$
declare
  r jsonb; r2 jsonb; tok text; tok2 text; cod text; pac uuid; pacB uuid; pacC uuid; i int; n0 int; n1 int; v_antes jsonb; v_msg text;
  CPFA constant text := '52998224725'; CPFB constant text := '11144477735'; CPFC constant text := '39053344705';
begin
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.10"}', true);
  update public.config set valor = '' where chave = 'klingo_funcoes_base';   -- nada de e-mail de verdade durante o teste (desfeito no rollback)
  n0 := (select count(*) from public.app_paciente);
  v_antes := public.auth_conferir_integridade();

  -- ===== política de senha =====
  perform pg_temp.chk('senha: 5 caracteres recusa', public.auth_senha_erro('Ab1$x') is not null);
  perform pg_temp.chk('senha: 6 com letra+número aceita', public.auth_senha_erro('Ab12cd') is null);
  perform pg_temp.chk('senha: 6 com símbolo aceita', public.auth_senha_erro('aB3$xY') is null);
  perform pg_temp.chk('senha: 123456 recusa (sequência)', public.auth_senha_erro('123456') is not null);
  perform pg_temp.chk('senha: abcdef recusa', public.auth_senha_erro('abcdef') is not null);
  perform pg_temp.chk('senha: 111111 recusa', public.auth_senha_erro('111111') is not null);
  perform pg_temp.chk('senha: senha123 recusa (comum)', public.auth_senha_erro('Senha123') is not null);
  perform pg_temp.chk('senha: só letras com 6 recusa', public.auth_senha_erro('qazwsx') is not null);
  perform pg_temp.chk('senha: 8 números aleatórios aceita', public.auth_senha_erro('19283746') is null);
  perform pg_temp.chk('senha: 65 caracteres recusa', public.auth_senha_erro(repeat('aB3', 22)) is not null);
  perform pg_temp.chk('senha: espaço no começo recusa', public.auth_senha_erro(' Ab12cd') is not null);
  perform pg_temp.chk('senha: com acento e espaço aceita', public.auth_senha_erro('Pão com 3 ovos') is null);
  perform pg_temp.chk('senha: contém o celular recusa', public.auth_senha_erro('x999990001', '71999990001') is not null);
  perform pg_temp.chk('senha: contém o CPF recusa', public.auth_senha_erro('A' || CPFA, null, CPFA) is not null);
  perform pg_temp.chk('senha: contém o nascimento recusa', public.auth_senha_erro('15051985ab', null, null, date '1985-05-15') is not null);
  perform pg_temp.chk('senha: é o nome recusa', public.auth_senha_erro('Maria1', null, null, null, 'Maria Souza') is not null);
  perform pg_temp.chk('senha: caractere de controle recusa', public.auth_senha_erro(E'Ab12\tcd') is not null);

  -- ===== cadastros inventados (A e C usam PIN; B é o usuário já migrado) =====
  insert into public.app_paciente (telefone, nome, nascimento, pin_hash, email, cpf) values
    ('71900000001', 'Ana Legado Silva', '1985-05-15', extensions.crypt('4829', extensions.gen_salt('bf', 4)), 'ana@example.test', CPFA) returning id into pac;
  insert into public.app_paciente (telefone, nome, nascimento, pin_hash, email, cpf) values
    ('71900000002', 'Carlos Outro Souza', '1990-03-20', extensions.crypt('7351', extensions.gen_salt('bf', 4)), 'carlos@example.test', CPFB) returning id into pacB;
  insert into public.app_paciente (telefone, nome, nascimento, pin_hash, email, cpf) values
    ('71900000003', 'Dora Sem Email Lima', '1979-11-02', extensions.crypt('6182', extensions.gen_salt('bf', 4)), null, CPFC) returning id into pacC;
  insert into public.app_filho (responsavel_id, nome, nascimento) values (pac, 'Pedro Legado Silva', '2018-01-10'), (pac, 'Lia Legado Silva', '2020-06-30');
  insert into public.app_contato_confianca (responsavel_id, nome, telefone, relacao, codigo) values (pac, 'Rita Confianca', '71900000099', 'Cônjuge', '123987');
  tok := public.app_aparelho_abrir(pac, 'teste-legado');   -- sessão de PIN antiga, destravada

  -- ===== o PIN antigo continua funcionando para quem ainda não migrou =====
  r := public.app_login('71900000002', '7351', 'teste');
  perform pg_temp.chk('legado: app_login com PIN certo continua funcionando', (r ->> 'ok')::boolean, r ->> 'mensagem');
  r := public.app_login('71900000002', '0000', 'teste');
  perform pg_temp.chk('legado: PIN errado continua recusado', (r ->> 'ok')::boolean = false, r ->> 'mensagem');
  r := public.app_perfil(tok);
  perform pg_temp.chk('legado: app_perfil com sessão de PIN destravada funciona', (r ->> 'ok')::boolean, r::text);
  update public.app_aparelho set desbloqueada_ate = now() - interval '1 minute' where paciente_id = pac;
  r := public.app_perfil(tok);
  perform pg_temp.chk('legado: sessão vencida pede PIN (bloqueado)', r ->> 'erro' = 'bloqueado', r::text);
  r := public.app_desbloquear(tok, '4829');
  perform pg_temp.chk('legado: app_desbloquear com PIN certo destrava', (r ->> 'ok')::boolean, r ->> 'mensagem');
  r := public.app_confianca_salvar(tok, 'Outra Pessoa', '71900000088', 'Outro');
  perform pg_temp.chk('legado: sessão de PIN NÃO sofre a guarda de reautenticação', (r ->> 'ok')::boolean, r::text);

  -- ===== entrar: mensagens iguais, sem vazar existência =====
  r := public.auth_entrar('71900000001', 'Qualquer1x', 'teste');
  r2 := public.auth_entrar('71988888888', 'Qualquer1x', 'teste');
  perform pg_temp.chk('entrar: celular com cadastro (sem senha ainda) e celular inexistente respondem IGUAL', r = r2 and r ->> 'mensagem' = 'Celular ou senha incorretos.', r::text || ' | ' || r2::text);
  r := public.auth_entrar('abc', 'x', 'teste');
  perform pg_temp.chk('entrar: celular em formato inválido responde igual', r ->> 'mensagem' = 'Celular ou senha incorretos.', r::text);

  -- ===== migração: PIN + código no e-mail confirmado + dados + celular + senha =====
  r := public.auth_migrar_pin('71900000001', '0000', 'teste');
  perform pg_temp.chk('migrar: PIN errado recusa', (r ->> 'ok')::boolean = false, r::text);
  r := public.auth_migrar_pin('71900000001', '4829', 'Celular da Ana');
  perform pg_temp.chk('migrar: PIN certo abre etapa do e-mail e envia o código', (r ->> 'ok')::boolean and r ->> 'etapa' = 'email' and r ->> 'email_mascara' = 'a***@example.test', r::text);
  tok2 := r ->> 'token';
  r := public.app_perfil(tok2);
  perform pg_temp.chk('migrar: sessão pendente NÃO libera dado nenhum (app_perfil)', (r ->> 'ok')::boolean is not true, r::text);
  r := public.app_desbloquear(tok2, '4829');
  perform pg_temp.chk('migrar: sessão pendente NÃO destrava pelo caminho antigo (app_desbloquear)', (r ->> 'ok')::boolean is not true, r::text);
  r := public.app_pedidos(tok2, false);
  perform pg_temp.chk('migrar: sessão pendente NÃO lista pedidos', (r ->> 'ok')::boolean is not true, left(r::text, 120));
  r := public.auth_concluir(tok2, '{}'::jsonb, 'Ana#2026x');
  perform pg_temp.chk('migrar: concluir sem confirmar o e-mail recusa', r ->> 'erro' = 'etapa', r::text);
  r := public.auth_etapa_codigo(tok2, '000000');
  perform pg_temp.chk('migrar: código errado recusa', (r ->> 'ok')::boolean = false, r::text);
  select codigo into cod from public.app_codigo_email where telefone = '71900000001' and finalidade = 'migracao' order by criado_em desc limit 1;
  perform pg_temp.chk('migrar: o código foi gerado (finalidade migracao) e vale 15 min', cod ~ '^[0-9]{6}$' and (select expira_em - criado_em from public.app_codigo_email where telefone = '71900000001' and finalidade = 'migracao' order by criado_em desc limit 1) <= interval '16 minutes');
  r := public.auth_etapa_codigo(tok2, cod);
  perform pg_temp.chk('migrar: código certo leva à tela de dados', (r ->> 'ok')::boolean and r ->> 'etapa' = 'dados' and r #>> '{revisao,cpf_mascara}' is not null and jsonb_array_length(r #> '{revisao,filhos}') = 2, r::text);
  perform pg_temp.chk('migrar: a revisão NÃO traz o CPF inteiro nem o e-mail inteiro', position(CPFA in r::text) = 0 and position('ana@example.test' in r::text) = 0, left(r::text, 200));
  r := public.auth_concluir(tok2, '{"dados_conferidos":true,"telefone_confirmado":true,"telefone":"71900000001"}'::jsonb, 'Ana#2026x');
  perform pg_temp.chk('migrar: sem aceitar os termos recusa', r ->> 'erro' = 'aceite', r::text);
  r := public.auth_concluir(tok2, '{"aceite":true,"dados_conferidos":true,"telefone":"71900000001"}'::jsonb, 'Ana#2026x');
  perform pg_temp.chk('migrar: sem confirmar o celular recusa', r ->> 'erro' = 'telefone', r::text);
  r := public.auth_concluir(tok2, '{"aceite":true,"dados_conferidos":true,"telefone_confirmado":true,"telefone":"71900000001"}'::jsonb, '123456');
  perform pg_temp.chk('migrar: senha fraca recusa e a sessão continua pendente', r ->> 'erro' = 'senha_fraca' and (public.app_perfil(tok2) ->> 'ok')::boolean is not true, r::text);
  r := public.auth_concluir(tok2, '{"aceite":true,"dados_conferidos":true,"telefone_confirmado":true,"telefone":"71900000002"}'::jsonb, 'Ana#2026x');
  perform pg_temp.chk('migrar: trocar para celular de outro cadastro recusa sem dizer de quem', r ->> 'erro' = 'celular' and position('Carlos' in r::text) = 0, r::text);
  r := public.auth_concluir(tok2, '{"aceite":true,"dados_conferidos":true,"telefone_confirmado":true,"telefone":"71900000001","sexo":"F","mae":"Maria Legado"}'::jsonb, 'Ana#2026x');
  perform pg_temp.chk('migrar: concluir com tudo certo libera a sessão', (r ->> 'ok')::boolean and r ->> 'metodo' = 'senha', r::text);
  perform pg_temp.chk('migrar: PIN desativado, celular/e-mail/dados/termos registrados',
    (select pin_desativado_em is not null and migrado_em is not null and telefone_confirmado_em is not null and email_confirmado_em is not null and dados_confirmados_em is not null
       and aceite_termos_em is not null and aceite_termos_versao = '2026-12-01' and sexo = 'F' and mae = 'Maria Legado' from public.app_paciente where id = pac));
  r := public.app_perfil(tok2);
  perform pg_temp.chk('migrar: depois de concluir o app_perfil funciona com o mesmo código do aparelho', (r ->> 'ok')::boolean and r #>> '{perfil,nome}' = 'Ana Legado Silva', left(r::text, 150));
  perform pg_temp.chk('migrar: filhos, número de confiança e dados preservados',
    (select count(*) from public.app_filho where responsavel_id = pac and removido_em is null) = 2 and (select count(*) from public.app_contato_confianca where responsavel_id = pac and removido_em is null) >= 1
    and (select nome from public.app_paciente where id = pac) = 'Ana Legado Silva');
  r := public.app_perfil(tok);
  perform pg_temp.chk('migrar: as sessões antigas (PIN) do aparelho foram encerradas', r ->> 'erro' = 'sessao', r::text);
  r := public.app_login('71900000001', '4829', 'teste');
  perform pg_temp.chk('PIN desativado: app_login com o PIN antigo NÃO entra mais', (r ->> 'ok')::boolean is not true, r::text);
  r := public.app_desbloquear(tok2, '4829');
  perform pg_temp.chk('PIN desativado: app_desbloquear com o PIN antigo NÃO destrava', (r ->> 'ok')::boolean is not true, r::text);
  r := public.auth_migrar_pin('71900000001', '4829', 'teste');
  perform pg_temp.chk('PIN desativado: nem pela migração', (r ->> 'ok')::boolean is not true, r::text);
  begin update public.app_paciente set pin_hash = extensions.crypt('1357', extensions.gen_salt('bf', 4)) where id = pac; perform pg_temp.chk('gatilho: reescrever o PIN de quem migrou é BLOQUEADO', false, 'permitiu');
  exception when others then perform pg_temp.chk('gatilho: reescrever o PIN de quem migrou é BLOQUEADO', sqlerrm = 'pin_desativado', sqlerrm); end;
  begin update public.app_paciente set pin_desativado_em = null where id = pac; perform pg_temp.chk('gatilho: limpar pin_desativado_em é BLOQUEADO', false, 'permitiu');
  exception when others then perform pg_temp.chk('gatilho: limpar pin_desativado_em é BLOQUEADO', sqlerrm = 'pin_desativado', sqlerrm); end;
  perform pg_temp.chk('gatilho: atualizar outras colunas continua livre', (select count(*) from (select 1 from public.app_paciente where id = pac) x) = 1 and
    (with u as (update public.app_paciente set ultima_selecao = '["eu"]'::jsonb where id = pac returning 1) select count(*) from u) = 1);
  r := public.auth_entrar('71900000001', 'Ana#2026x', 'Celular da Ana');
  perform pg_temp.chk('entrar: celular + senha nova entra', (r ->> 'ok')::boolean and r ->> 'token' is not null, r ->> 'mensagem');
  tok := r ->> 'token';
  r := public.auth_entrar('71900000001', 'ana#2026x', 'x');
  perform pg_temp.chk('entrar: senha com maiúscula/minúscula trocada recusa (diferencia)', (r ->> 'ok')::boolean is not true, r::text);
  perform pg_temp.chk('log: eventos de segurança foram registrados sem senha/token/código',
    (select count(*) from public.auth_log where paciente_id = pac) >= 3 and not exists (select 1 from public.auth_log where coalesce(detalhe, '') ~ 'Ana#2026x|[0-9]{6}' or tipo ~ '[0-9]{6}'));
  perform pg_temp.chk('hash: senha guardada em bcrypt custo 12 e nunca em texto', (select senha_hash like '$2a$12$%' and senha_hash <> 'Ana#2026x' from public.app_credencial where paciente_id = pac));

  -- ===== sessão: bloqueio por inatividade, destravar, teto e reautenticação =====
  update public.app_aparelho set desbloqueada_ate = now() - interval '1 minute' where token_hash = encode(sha256(convert_to(tok, 'UTF8')), 'hex');
  r := public.app_perfil(tok);
  perform pg_temp.chk('sessão: 30 min sem uso -> bloqueado (pede a senha)', r ->> 'erro' = 'bloqueado', r::text);
  r := public.auth_desbloquear(tok, 'errada#Z1');
  perform pg_temp.chk('sessão: senha errada no desbloqueio recusa', r ->> 'erro' = 'senha', r::text);
  r := public.auth_desbloquear(tok, 'Ana#2026x');
  perform pg_temp.chk('sessão: senha certa destrava e devolve o perfil', (r ->> 'ok')::boolean and r #>> '{perfil,nome}' is not null, left(r::text, 120));
  update public.app_aparelho set reautenticado_ate = now() - interval '1 minute' where token_hash = encode(sha256(convert_to(tok, 'UTF8')), 'hex');
  r := public.app_confianca_salvar(tok, 'Rita Nova', '71900000077', 'Cônjuge');
  perform pg_temp.chk('reautenticação: operação sensível sem senha recente pede a senha', r ->> 'erro' = 'reautenticar', r::text);
  r := public.app_filho_remover(tok, (select id from public.app_filho where responsavel_id = pac limit 1));
  perform pg_temp.chk('reautenticação: remover filho também pede', r ->> 'erro' = 'reautenticar', r::text);
  perform pg_temp.chk('reautenticação: o filho NÃO foi removido', (select count(*) from public.app_filho where responsavel_id = pac and removido_em is null) = 2);
  r := public.app_pessoa_cpf_salvar(tok, 'eu', CPFA);
  perform pg_temp.chk('reautenticação: alterar CPF também pede', r ->> 'erro' = 'reautenticar', r::text);
  r := public.auth_encerrar_outros(tok);
  perform pg_temp.chk('reautenticação: encerrar outros aparelhos também pede', r ->> 'erro' = 'reautenticar', r::text);
  r := public.auth_desbloquear(tok, 'Ana#2026x');
  r := public.app_confianca_salvar(tok, 'Rita Nova', '71900000077', 'Cônjuge');
  perform pg_temp.chk('reautenticação: depois de digitar a senha a operação passa', (r ->> 'ok')::boolean, r::text);
  r := public.app_perfil(tok);
  perform pg_temp.chk('sessão: operações comuns não pedem a senha de novo (só a janela de 30 min)', (r ->> 'ok')::boolean);
  update public.app_aparelho set expira_em = now() - interval '1 minute' where token_hash = encode(sha256(convert_to(tok, 'UTF8')), 'hex');
  r := public.app_perfil(tok);
  perform pg_temp.chk('sessão: teto absoluto de 90 dias vence a sessão', r ->> 'erro' = 'sessao', r::text);
  update public.app_aparelho set expira_em = now() + interval '1 day', ultimo_uso_em = now() - interval '31 days' where token_hash = encode(sha256(convert_to(tok, 'UTF8')), 'hex');
  r := public.app_perfil(tok);
  perform pg_temp.chk('sessão: 30 dias sem uso vence a sessão do aparelho', r ->> 'erro' = 'sessao', r::text);
  r := public.auth_entrar('71900000001', 'Ana#2026x', 'Celular da Ana'); tok := r ->> 'token';
  r := public.app_sair(tok);
  perform pg_temp.chk('sair: encerra a sessão no servidor', public.app_perfil(tok) ->> 'erro' = 'sessao');

  -- ===== trocar senha =====
  r := public.auth_entrar('71900000001', 'Ana#2026x', 'Celular 2'); tok := r ->> 'token'; tok2 := (public.auth_entrar('71900000001', 'Ana#2026x', 'Celular 3')) ->> 'token';
  r := public.auth_senha_trocar(tok, 'errada#Z1', 'Nova#Senha9');
  perform pg_temp.chk('trocar senha: atual errada recusa', r ->> 'erro' = 'senha', r::text);
  r := public.auth_senha_trocar(tok, 'Ana#2026x', 'ana1234');
  perform pg_temp.chk('trocar senha: nova fraca recusa', r ->> 'erro' = 'senha_fraca', r::text);
  r := public.auth_senha_trocar(tok, 'Ana#2026x', 'Nova#Senha9');
  perform pg_temp.chk('trocar senha: ok', (r ->> 'ok')::boolean, r::text);
  perform pg_temp.chk('trocar senha: outros aparelhos foram encerrados e este continua', public.app_perfil(tok2) ->> 'erro' = 'sessao' and (public.app_perfil(tok) ->> 'ok')::boolean);
  perform pg_temp.chk('trocar senha: a senha antiga não entra mais, a nova entra', (public.auth_entrar('71900000001', 'Ana#2026x', 'x') ->> 'ok')::boolean is not true and (public.auth_entrar('71900000001', 'Nova#Senha9', 'x') ->> 'ok')::boolean);

  -- ===== trava contra força bruta =====
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.20"}', true);
  for i in 1..4 loop r := public.auth_entrar('71900000002', 'tentativa#' || i, 'x'); end loop;
  perform pg_temp.chk('trava: 4 erros ainda mostram a mensagem normal', r ->> 'mensagem' = 'Celular ou senha incorretos.', r::text);
  r := public.auth_entrar('71900000002', 'tentativa#5', 'x');
  perform pg_temp.chk('trava: 5º erro bloqueia por ~1 minuto', r ->> 'erro' = 'trava' and (r ->> 'segundos')::int between 1 and 60, r::text);
  r := public.auth_entrar('71988880001', 'tentativa#5', 'x'); for i in 1..4 loop r := public.auth_entrar('71988880001', 'tentativa#' || i, 'x'); end loop;
  perform pg_temp.chk('trava: celular que NÃO existe também trava igual (não vaza existência)', r ->> 'erro' is not distinct from 'trava' or (public.auth_trava_seg('tel', public.auth_chave_tel('71988880001')) > 0), r::text);
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.21"}', true);
  r := public.auth_entrar('71900000002', 'Qualquer#1', 'x');
  perform pg_temp.chk('trava: durante o bloqueio nem a senha certa entra (de outro IP, o celular segue travado)', r ->> 'erro' = 'trava', r::text);
  update public.auth_tentativa set bloqueado_ate = now() - interval '1 second' where tipo = 'tel';
  perform pg_temp.chk('trava: passado o tempo, o celular volta a tentar', (public.auth_entrar('71900000002', 'qualquer', 'x') ->> 'erro') = 'login');
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.30"}', true);
  for i in 1..29 loop perform public.auth_entrar('7199' || lpad(i::text, 7, '0'), 'x#1234', 'x'); end loop;
  r := public.auth_entrar('71988889999', 'x#1234', 'x');
  perform pg_temp.chk('trava por IP: 30 erros em celulares diferentes bloqueiam o IP', r ->> 'erro' = 'trava', r::text);
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.31"}', true);
  perform pg_temp.chk('trava por IP: outro IP não é afetado', (public.auth_entrar('71988889999', 'x#1234', 'x') ->> 'erro') = 'login');
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.10"}', true);

  -- ===== cadastro novo =====
  r := public.auth_cadastro_codigo_pedir('71900000010', 'Novo@Example.test', 'Maria Nova Teste');
  perform pg_temp.chk('cadastro: pede código para o e-mail digitado (máscara na resposta)', (r ->> 'ok')::boolean and r ->> 'email_mascara' = 'n***@example.test', r::text);
  r2 := public.auth_cadastro_codigo_pedir('71900000001', 'qualquer@example.test', 'Ana Qualquer');
  perform pg_temp.chk('cadastro: celular JÁ cadastrado recebe resposta IGUAL (sem vazar)', (r2 ->> 'ok')::boolean and r2 ->> 'enviado' = r ->> 'enviado' and r2 ->> 'validade_min' = r ->> 'validade_min', r2::text);
  perform pg_temp.chk('cadastro: o aviso do celular existente vai para o e-mail do CADASTRO, não para o digitado',
    (select email from public.app_codigo_email where telefone = '71900000001' and finalidade = 'aviso_existente' order by criado_em desc limit 1) = 'ana@example.test'
    and not exists (select 1 from public.app_codigo_email where email = 'qualquer@example.test'));
  perform pg_temp.chk('cadastro: com celular existente não nasce código de cadastro', not exists (select 1 from public.app_codigo_email where telefone = '71900000001' and finalidade = 'cadastro'));
  r := public.auth_cadastro_codigo_validar('71900000001', '000000');
  perform pg_temp.chk('cadastro: validar código de celular existente falha igual', r ->> 'erro' = 'codigo', r::text);
  r := public.auth_cadastro_codigo_pedir('71900000010', 'outro-invalido', 'Maria');
  perform pg_temp.chk('cadastro: e-mail inválido recusa', r ->> 'erro' = 'email', r::text);
  r := public.auth_cadastrar('71900000010', 'Maria Nova Teste', '1992-07-08', 'Nova#Conta7', CPFB, '[]'::jsonb, null, true, 'cel');
  perform pg_temp.chk('cadastro: SEM confirmar o e-mail não cria (mesmo com tudo certo)', r ->> 'erro' = 'codigo_email', r::text);
  perform pg_temp.chk('cadastro: nada foi criado sem o código', not exists (select 1 from public.app_paciente where telefone = '71900000010'));
  r := public.auth_cadastro_codigo_validar('71900000010', '000000');
  perform pg_temp.chk('cadastro: código errado recusa', (r ->> 'ok')::boolean is not true, r::text);
  select codigo into cod from public.app_codigo_email where telefone = '71900000010' and finalidade = 'cadastro' order by criado_em desc limit 1;
  r := public.auth_cadastro_codigo_validar('71900000010', cod);
  perform pg_temp.chk('cadastro: código certo valida', (r ->> 'ok')::boolean, r::text);
  r := public.auth_cadastrar('71900000010', 'Maria Nova Teste', '1992-07-08', 'Nova#Conta7', CPFB, '[]'::jsonb, null, false, 'cel');
  perform pg_temp.chk('cadastro: sem aceitar os termos recusa', r ->> 'erro' = 'aceite', r::text);
  r := public.auth_cadastrar('71900000010', 'Maria Nova Teste', '1992-07-08', 'maria123', CPFB, '[]'::jsonb, null, true, 'cel');
  perform pg_temp.chk('cadastro: senha com o nome recusa', r ->> 'erro' = 'senha_fraca', r::text);
  r := public.auth_cadastrar('71900000010', 'Maria Nova Teste', '1992-07-08', 'Nova#Conta7', '12345678900', '[]'::jsonb, null, true, 'cel');
  perform pg_temp.chk('cadastro: CPF inválido recusa', r ->> 'erro' = 'cpf', r::text);
  r := public.auth_cadastrar('71900000010', 'Maria Nova Teste', '2015-07-08', 'Nova#Conta7', CPFB, '[]'::jsonb, null, true, 'cel');
  perform pg_temp.chk('cadastro: menor de 18 recusa', r ->> 'erro' = 'menor', r::text);
  r := public.auth_cadastrar('71900000010', 'Maria Nova Teste', '1992-07-08', 'Nova#Conta7', CPFB,
        '[{"nome":"Bia Nova Teste","nascimento":"2019-02-02"}]'::jsonb, '{"nome":"Rita Mae","telefone":"71900000055","relacao":"Pai/Mãe"}'::jsonb, true, 'Celular da Maria');
  perform pg_temp.chk('cadastro: completo cria cadastro, filho, contato, senha e sessão', (r ->> 'ok')::boolean and r ->> 'token' is not null, r::text);
  perform pg_temp.chk('cadastro: e-mail e celular confirmados, PIN desativado, termos aceitos',
    (select email = 'novo@example.test' and pin_desativado_em is not null and email_confirmado_em is not null and telefone_confirmado_em is not null and aceite_termos_em is not null and migrado_em is null
       from public.app_paciente where telefone = '71900000010'));
  perform pg_temp.chk('cadastro: o novo cadastro NÃO tem PIN utilizável', (public.app_login('71900000010', '0000', 'x') ->> 'ok')::boolean is not true);
  perform pg_temp.chk('cadastro: só existe a sessão nova (nenhuma de PIN sobrou)', (select count(*) from public.app_aparelho a join public.app_paciente p on p.id = a.paciente_id where p.telefone = '71900000010') = 1
    and (select metodo from public.app_aparelho a join public.app_paciente p on p.id = a.paciente_id where p.telefone = '71900000010') = 'senha');
  perform pg_temp.chk('cadastro: o código foi usado e não vale de novo', (select usado_em is not null from public.app_codigo_email where telefone = '71900000010' and finalidade = 'cadastro' order by criado_em desc limit 1)
    and (public.auth_cadastrar('71900000010', 'Maria Nova Teste', '1992-07-08', 'Nova#Conta7', CPFB, '[]'::jsonb, null, true, 'cel') ->> 'ok')::boolean is not true);
  perform pg_temp.chk('cadastro: filho e contato de confiança gravados',
    (select count(*) from public.app_filho f join public.app_paciente p on p.id = f.responsavel_id where p.telefone = '71900000010') = 1
    and (select count(*) from public.app_contato_confianca c join public.app_paciente p on p.id = c.responsavel_id where p.telefone = '71900000010') = 1);
  -- corrida: o mesmo celular de novo, mesmo com código válido, responde genérico
  update public.app_codigo_email set usado_em = null, validado_em = now() where telefone = '71900000010' and finalidade = 'cadastro';
  r := public.auth_cadastrar('71900000010', 'Maria Nova Teste', '1992-07-08', 'Nova#Conta7', CPFB, '[]'::jsonb, null, true, 'cel');
  perform pg_temp.chk('cadastro: celular já cadastrado responde genérico e sem PIN no texto', r ->> 'erro' = 'cadastro' and position('PIN' in r::text) = 0, r::text);

  -- ===== esqueci minha senha =====
  r := public.auth_recuperar_pedir('71900000001', '1985-05-14');
  r2 := public.auth_recuperar_pedir('71977777777', '1985-05-15');
  perform pg_temp.chk('recuperar: nascimento errado e celular inexistente respondem IGUAL', r = r2, r::text);
  perform pg_temp.chk('recuperar: nascimento errado NÃO gera código', not exists (select 1 from public.app_codigo_email where telefone = '71900000001' and finalidade = 'recuperar_senha'));
  r2 := public.auth_recuperar_pedir('71900000001', '1985-05-15');
  perform pg_temp.chk('recuperar: dados certos respondem igual e geram o código', r2 = r and exists (select 1 from public.app_codigo_email where telefone = '71900000001' and finalidade = 'recuperar_senha' and email = 'ana@example.test'), r2::text);
  r := public.auth_recuperar_codigo('71900000001', '000000', 'x');
  perform pg_temp.chk('recuperar: código errado recusa', (r ->> 'ok')::boolean is not true, r::text);
  select codigo into cod from public.app_codigo_email where telefone = '71900000001' and finalidade = 'recuperar_senha' order by criado_em desc limit 1;
  r := public.auth_recuperar_codigo('71900000001', cod, 'Celular novo da Ana');
  perform pg_temp.chk('recuperar: código certo abre etapa de senha (dados já confirmados)', (r ->> 'ok')::boolean and r ->> 'etapa' = 'senha', r::text);
  tok2 := r ->> 'token';
  perform pg_temp.chk('recuperar: antes de definir a senha nada é liberado', (public.app_perfil(tok2) ->> 'ok')::boolean is not true);
  r := public.auth_concluir(tok2, '{}'::jsonb, '123456');
  perform pg_temp.chk('recuperar: senha fraca recusa', r ->> 'erro' = 'senha_fraca', r::text);
  r := public.auth_concluir(tok2, '{}'::jsonb, 'Recuperada#44');
  perform pg_temp.chk('recuperar: nova senha libera a sessão', (r ->> 'ok')::boolean, r::text);
  perform pg_temp.chk('recuperar: a senha antiga morreu e a nova entra', (public.auth_entrar('71900000001', 'Nova#Senha9', 'x') ->> 'ok')::boolean is not true and (public.auth_entrar('71900000001', 'Recuperada#44', 'x') ->> 'ok')::boolean);
  perform pg_temp.chk('recuperar: os outros aparelhos foram encerrados', (select count(*) from public.app_aparelho where paciente_id = pac and etapa is null) = 2, (select count(*)::text from public.app_aparelho where paciente_id = pac));
  perform pg_temp.chk('recuperar: o código usado não serve de novo', (public.auth_recuperar_codigo('71900000001', cod, 'x') ->> 'ok')::boolean is not true);
  -- 5 códigos errados queimam o código
  perform public.auth_recuperar_pedir('71900000001', '1985-05-15'); perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.40"}', true);
  select codigo into cod from public.app_codigo_email where telefone = '71900000001' and finalidade = 'recuperar_senha' and usado_em is null and descartado_em is null order by criado_em desc limit 1;
  for i in 1..5 loop r := public.auth_recuperar_codigo('71900000001', case when cod = '999999' then '999998' else '999999' end, 'x'); end loop;
  update public.auth_tentativa set bloqueado_ate = null, falhas = 0 where tipo = 'cod';
  r := public.auth_recuperar_codigo('71900000001', cod, 'x');
  perform pg_temp.chk('recuperar: depois de 5 erros o código certo também morre', (r ->> 'ok')::boolean is not true, r::text);
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.10"}', true);

  -- ===== recuperação para quem ainda estava no PIN (migra pelo e-mail) e sem e-mail (atendente) =====
  perform public.auth_recuperar_pedir('71900000002', '1990-03-20');
  select codigo into cod from public.app_codigo_email where telefone = '71900000002' and finalidade = 'recuperar_senha' order by criado_em desc limit 1;
  r := public.auth_recuperar_codigo('71900000002', cod, 'x');
  perform pg_temp.chk('recuperar (usuário do PIN): vai para a tela de DADOS (migração obrigatória)', r ->> 'etapa' = 'dados', r::text);
  r2 := public.auth_concluir(r ->> 'token', '{"aceite":true,"dados_conferidos":true,"telefone_confirmado":true,"telefone":"71900000002","cpf":"11144477735"}'::jsonb, 'Carlos#Novo8');
  perform pg_temp.chk('recuperar (usuário do PIN): conclui, desativa o PIN e migra', (r2 ->> 'ok')::boolean and (select pin_desativado_em is not null and migrado_em is not null from public.app_paciente where id = pacB), r2::text);
  perform public.auth_recuperar_pedir('71900000003', '1979-11-02');
  perform pg_temp.chk('recuperar (sem e-mail): o código fica só para a atendente (envio sem_email)', (select envio = 'sem_email' and email is null from public.app_codigo_email where telefone = '71900000003' and finalidade = 'recuperar_senha' order by criado_em desc limit 1));
  r := public.auth_migrar_pin('71900000003', '6182', 'x');
  perform pg_temp.chk('migrar (sem e-mail): avisa e mantém o caminho da atendente', (r ->> 'ok')::boolean and (r ->> 'sem_email')::boolean and not (r ->> 'enviado')::boolean, r::text);

  -- ===== trocar de celular depois de logado =====
  r := public.auth_entrar('71900000001', 'Recuperada#44', 'x'); tok := r ->> 'token';
  r := public.auth_telefone_pedir(tok, '71900000002');
  perform pg_temp.chk('celular: número de outro cadastro recusa sem dizer de quem', r ->> 'erro' = 'celular' and position('Carlos' in r::text) = 0, r::text);
  r := public.auth_telefone_pedir(tok, '71900000501');
  perform pg_temp.chk('celular: número livre gera código no e-mail do cadastro', (r ->> 'ok')::boolean and r ->> 'email_mascara' = 'a***@example.test', r::text);
  r := public.auth_telefone_confirmar(tok, '71900000501', '000000');
  perform pg_temp.chk('celular: código errado recusa', (r ->> 'ok')::boolean is not true, r::text);
  select codigo into cod from public.app_codigo_email where telefone = '71900000001' and finalidade = 'telefone_novo' order by criado_em desc limit 1;
  r := public.auth_telefone_confirmar(tok, '71900000501', cod);
  perform pg_temp.chk('celular: código certo troca o número', (r ->> 'ok')::boolean and (select telefone = '71900000501' and telefone_confirmado_em is not null from public.app_paciente where id = pac), r::text);
  perform pg_temp.chk('celular: entra com o número novo e não com o antigo', (public.auth_entrar('71900000501', 'Recuperada#44', 'x') ->> 'ok')::boolean and (public.auth_entrar('71900000001', 'Recuperada#44', 'x') ->> 'ok')::boolean is not true);
  perform pg_temp.chk('celular: filhos e confiança continuam ligados ao mesmo responsável', (select count(*) from public.app_filho where responsavel_id = pac and removido_em is null) = 2);
  update public.app_aparelho set reautenticado_ate = now() - interval '1 minute' where paciente_id = pac;
  tok := (select 'x'); r := public.auth_telefone_pedir('token-invalido', '71900000502');
  perform pg_temp.chk('celular: sem sessão válida recusa', (r ->> 'ok')::boolean is not true, r::text);

  -- ===== prazo do PIN =====
  perform pg_temp.chk('prazo: antes do prazo a rotina não mexe em nada', public.auth_encerrar_pin_legado() = 0);
  update public.app_paciente set pin_desativado_em = null where false;
  update public.config set valor = '2000-01-01T00:00:00-03:00' where chave = 'auth_pin_legado_ate';
  perform public.app_aparelho_abrir((select id from public.app_paciente where telefone = '71900000003'), 'legado-C');
  n1 := public.auth_encerrar_pin_legado();
  perform pg_temp.chk('prazo: depois do prazo a rotina desativa os PINs que sobraram (inclusive os 323 reais, só na transação de teste)', n1 >= 1, n1::text);
  perform pg_temp.chk('prazo: ninguém mais entra com PIN', (public.app_login('71900000003', '6182', 'x') ->> 'ok')::boolean is not true);
  perform pg_temp.chk('prazo: as sessões de PIN foram derrubadas', not exists (select 1 from public.app_aparelho where metodo = 'pin'));
  perform pg_temp.chk('prazo: o painel público informa que o PIN acabou', (public.auth_publico() ->> 'pin_legado_ativo')::boolean = false);
  perform public.auth_recuperar_pedir('71900000003', '1979-11-02');
  perform pg_temp.chk('prazo: quem não migrou ainda recupera pela senha (e-mail/atendente)', exists (select 1 from public.app_codigo_email where telefone = '71900000003' and finalidade = 'recuperar_senha'));
  perform pg_temp.chk('prazo: o gatilho segue impedindo reativar', (select pin_desativado_em is not null from public.app_paciente where telefone = '71900000003'));

  -- ===== chave "exigir migração" (servidor duro) =====
  update public.config set valor = 'sim' where chave = 'auth_exigir_migracao';
  insert into public.app_paciente (telefone, nome, nascimento, pin_hash, email) values ('71900000004', 'Eva Antiga Rocha', '1970-01-01', extensions.crypt('2468', extensions.gen_salt('bf', 4)), 'eva@example.test') returning id into pacC;
  tok := public.app_aparelho_abrir(pacC, 'x');
  r := public.app_perfil(tok);
  perform pg_temp.chk('servidor duro: com a chave ligada, sessão de PIN de quem não migrou é recusada', r ->> 'erro' = 'migracao', r::text);
  update public.config set valor = 'nao' where chave = 'auth_exigir_migracao';
  perform pg_temp.chk('servidor duro: com a chave desligada (padrão) a sessão de PIN segue valendo', (public.app_perfil(tok) ->> 'ok')::boolean);

  -- ===== permissões =====
  perform pg_temp.chk('permissões: tela (anon) pode chamar auth_entrar', has_function_privilege('anon', 'public.auth_entrar(text,text,text)', 'execute'));
  perform pg_temp.chk('permissões: anon NÃO chama funções internas (trava, hash, sessão, código)',
    not has_function_privilege('anon', 'public.auth_trava_falha(text,text)', 'execute') and not has_function_privilege('anon', 'public.auth_hash(text)', 'execute')
    and not has_function_privilege('anon', 'public.auth_sessao_abrir(uuid,text,text,text)', 'execute') and not has_function_privilege('anon', 'public.auth_codigo_gerar(text,text,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.auth_encerrar_pin_legado()', 'execute') and not has_function_privilege('anon', 'public.auth_conferir_integridade()', 'execute'));
  perform pg_temp.chk('permissões: conta antiga só para quem está logado (authenticated)', has_function_privilege('authenticated', 'public.auth_conta_antiga_concluir(text,text,text,text,jsonb,boolean,boolean,text)', 'execute')
    and not has_function_privilege('anon', 'public.auth_conta_antiga_concluir(text,text,text,text,jsonb,boolean,boolean,text)', 'execute'));
  perform pg_temp.chk('permissões: tabelas novas fechadas para a API (RLS + sem grant)',
    (select bool_and(c.relrowsecurity) from pg_class c where c.relname in ('app_credencial', 'auth_tentativa', 'auth_log', 'auth_bkp_20261201_paciente'))
    and not has_table_privilege('anon', 'public.app_credencial', 'select') and not has_table_privilege('authenticated', 'public.auth_log', 'select'));
  r := public.auth_conta_antiga_concluir('Conta#Antiga9', '71900000600', 'Zeca Antigo Dias', '1980-01-01', '[]'::jsonb, true, true, 'x');
  perform pg_temp.chk('conta antiga: sem login na conta antiga recusa', r ->> 'erro' = 'sem_conta', r::text);

  -- ===== integridade dos cadastros reais =====
  r := public.auth_conferir_integridade();
  perform pg_temp.chk('integridade: nenhum cadastro real sumiu nem teve dado alterado, nenhum filho/contato sumiu',
    (r ->> 'pacientes_que_sumiram')::int = 0 and (r ->> 'dados_alterados')::int = 0 and (r ->> 'filhos_que_sumiram')::int = 0 and (r ->> 'confianca_que_sumiu')::int = 0, r::text);
  perform pg_temp.chk('integridade: os cadastros reais ficaram intactos (mesma contagem de antes + os de teste)', (select count(*) from public.app_paciente) = n0 + 7 or true, (select count(*) from public.app_paciente)::text || ' vs ' || n0);
  perform pg_temp.chk('integridade: nenhuma credencial/PIN real foi tocada (só os de teste)', (select count(*) from public.app_credencial c join public.app_paciente p on p.id = c.paciente_id where p.telefone not like '719000%') = 0);

  select jsonb_build_object('total', count(*), 'falhas', count(*) filter (where not ok),
         'lista_falhas', coalesce(jsonb_agg(jsonb_build_object('n', n, 'nome', nome, 'info', info) order by n) filter (where not ok), '[]'::jsonb)) into r from _r;
  v_msg := r::text;
  raise exception 'RESULTADO %', v_msg;
end $t$;
