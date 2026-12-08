-- Pré-marcação: WhatsApp da clínica e prazos de envio, editáveis no painel (08/12/2026) — FASE 1 do plano "confirmação pelo WhatsApp"
-- Fluxo: entrada (administrador edita em Configurações do painel) -> validação (só admin; número só dígitos com DDI 55 + DDD; prazos em faixa)
--   -> persistência (public.config) -> saída (pre_marcacao_modo devolve os valores; o site lê ao abrir, sem dado pessoal)
--
-- Chaves novas em public.config (só inseridas se ainda não existirem):
--   pre_marcacao_whatsapp              número da clínica para a confirmação (padrão 5571999803806)
--   pre_marcacao_prazo_horas           prazo do paciente (já existia: 1 a 168 h, padrão 24)
--   pre_marcacao_whatsapp_aviso_horas  "prazo chegando perto": avisa quando faltar isso (1 a 72 h, padrão 6)
--
-- DESFAZER (volta ao comportamento anterior; o site cai no número padrão se a função não devolver o campo):
--   drop function public.pre_marcacao_whatsapp_definir(text, integer, integer);
--   delete from public.config where chave in ('pre_marcacao_whatsapp', 'pre_marcacao_whatsapp_aviso_horas');
--   e recriar pre_marcacao_modo() sem as duas linhas "whatsapp" (versão em pre-marcacao-modo-real.sql, item 2 + nota do item 8).

insert into public.config (chave, valor) values
  ('pre_marcacao_whatsapp', '5571999803806'),
  ('pre_marcacao_prazo_horas', '24'),
  ('pre_marcacao_whatsapp_aviso_horas', '6')
on conflict (chave) do nothing;

-- Ler (qualquer pessoa: não tem dado pessoal). Número inválido guardado => devolve o padrão, nunca um link quebrado.
create or replace function public.pre_marcacao_modo()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'teste', coalesce((select valor from public.config where chave = 'pre_marcacao_ambiente_teste'), 'sim') <> 'nao',
    'antecedencia_horas', coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'pre_marcacao_antecedencia_horas'), 24),
    'cancelamento_horas', coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'pre_marcacao_cancelamento_horas'), 24),
    'max_remarcacoes', coalesce((select case when valor ~ '^\d{1,2}$' then valor::int end from public.config where chave = 'pre_marcacao_max_remarcacoes'), 2),
    'prazo_pre_horas', least(greatest(coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'pre_marcacao_prazo_horas'), 24), 1), 168),
    'whatsapp', coalesce((select valor from public.config where chave = 'pre_marcacao_whatsapp' and valor ~ '^55\d{10,11}$'), '5571999803806'),
    'whatsapp_aviso_horas', least(greatest(coalesce((select case when valor ~ '^\d{1,2}$' then valor::int end from public.config where chave = 'pre_marcacao_whatsapp_aviso_horas'), 6), 1), 72))
$$;
revoke all on function public.pre_marcacao_modo() from public;
grant execute on function public.pre_marcacao_modo() to anon, authenticated, service_role;

-- Mudar (só administrador); fica no registro de alterações
create or replace function public.pre_marcacao_whatsapp_definir(p_numero text, p_prazo_horas integer, p_aviso_horas integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_num text := regexp_replace(coalesce(p_numero, ''), '\D', '', 'g'); v_antes jsonb;
begin
  if coalesce((select public.papel_atual()), '') <> 'admin' then raise exception 'Apenas administradores.' using errcode = '42501'; end if;
  if v_num !~ '^\d{10,11}$' and v_num !~ '^55\d{10,11}$' then raise exception 'numero_invalido' using errcode = '22023'; end if;
  if v_num !~ '^55' then v_num := '55' || v_num; end if;           -- aceita com ou sem o 55
  if p_prazo_horas is null or p_prazo_horas not between 1 and 168 then raise exception 'prazo_invalido' using errcode = '22023'; end if;
  if p_aviso_horas is null or p_aviso_horas not between 1 and 72 or p_aviso_horas >= p_prazo_horas then raise exception 'aviso_invalido' using errcode = '22023'; end if;
  v_antes := jsonb_build_object('whatsapp', (select valor from public.config where chave = 'pre_marcacao_whatsapp'),
    'prazo_pre_horas', (select valor from public.config where chave = 'pre_marcacao_prazo_horas'),
    'whatsapp_aviso_horas', (select valor from public.config where chave = 'pre_marcacao_whatsapp_aviso_horas'));
  insert into public.config (chave, valor) values ('pre_marcacao_whatsapp', v_num), ('pre_marcacao_prazo_horas', p_prazo_horas::text), ('pre_marcacao_whatsapp_aviso_horas', p_aviso_horas::text)
    on conflict (chave) do update set valor = excluded.valor;
  insert into public.org_alteracao_log (por, acao, alvo, antes, depois)
    values ((select auth.uid()), 'pre_marcacao_whatsapp', 'config', v_antes, jsonb_build_object('whatsapp', v_num, 'prazo_pre_horas', p_prazo_horas, 'whatsapp_aviso_horas', p_aviso_horas));
  return public.pre_marcacao_modo();
end $$;
revoke all on function public.pre_marcacao_whatsapp_definir(text, integer, integer) from public, anon;
grant execute on function public.pre_marcacao_whatsapp_definir(text, integer, integer) to authenticated;
