-- FLUXOGRAMA: robô do WhatsApp (n8n) pede "CPF e data de nascimento" para cancelar/remarcar
--   -> zap_responsavel_paciente(telefone, cpf, nasc, protocolo) confere o responsável (app_paciente) e acha o filho pelo nome do pedido
--   -> devolve {ok, cpf, nasc} do paciente; {ok:false} se algo não bate.
-- Versão 20/12/2026 / Defeito: o robô manda a data como o paciente digitou ("11/05/1997", o formato do exemplo da própria mensagem) e a função fazia `p_nasc::date`.
--   Com DateStyle "ISO, MDY" do Supabase, "11/05/1997" vira 5 de NOVEMBRO (e "25/03/2018" dá erro): o cadastro nunca batia e o robô respondia
--   "Não consegui conferir o seu cadastro por aqui".
-- Mudança: aceita `dd/mm/aaaa` (dia/mês/ano, também com 1 dígito e com - ou . no lugar da barra) e `aaaa-mm-dd`. Data inexistente (31/02, 25/13) continua dando {ok:false}.
--   Nada mais muda: mesma conferência de CPF, nascimento, telefone e nome do filho.
-- DESFAZER: recriar a função com a definição guardada em painel_funcao_backup (motivo 'antes de zap-responsavel-data-br').

-- 0) Cópia da definição atual (para desfazer)
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de zap-responsavel-data-br (20/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'zap_responsavel_paciente';

-- 1) Função (igual à versão no ar, só com a leitura da data)
CREATE OR REPLACE FUNCTION public.zap_responsavel_paciente(p_telefone text, p_cpf text, p_nasc text, p_protocolo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tel text := public.zap_tel_norm(p_telefone);
  a public.app_paciente%rowtype;
  f public.app_filho%rowtype;
  v_nome text; v_n int; v_nasc date; v_txt text := btrim(coalesce(p_nasc, ''));
begin
  if v_tel is null or coalesce(p_protocolo, '') = '' then return jsonb_build_object('ok', false); end if;
  begin
    if v_txt ~ '^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$' then   -- dd/mm/aaaa (como o paciente digita no WhatsApp)
      v_nasc := to_date(regexp_replace(v_txt, '[/.-]', '/', 'g'), 'DD/MM/YYYY');
    elsif v_txt ~ '^\d{4}-\d{2}-\d{2}$' then            -- aaaa-mm-dd (formato do banco)
      v_nasc := to_date(v_txt, 'YYYY-MM-DD');
    else
      return jsonb_build_object('ok', false);
    end if;
  exception when others then return jsonb_build_object('ok', false); end;
  select * into a from public.app_paciente where telefone = v_tel;
  if not found or a.cpf is null or a.nascimento is null then return jsonb_build_object('ok', false); end if;
  if regexp_replace(a.cpf, '\D', '', 'g') <> regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') or a.nascimento <> v_nasc then
    return jsonb_build_object('ok', false);
  end if;
  select coalesce(p.nome_paciente, p.dados -> 'paciente' ->> 'nome') into v_nome
    from public.pre_marcacao p
   where p.protocolo = upper(p_protocolo) and public.zap_tel_norm(p.telefone) = v_tel
   limit 1;
  if v_nome is null then return jsonb_build_object('ok', false); end if;
  select count(*) into v_n from public.app_filho
   where responsavel_id = a.id and removido_em is null and cpf is not null and nascimento is not null
     and public.norm_nome(nome) = public.norm_nome(v_nome);
  if v_n <> 1 then return jsonb_build_object('ok', false); end if;
  select * into f from public.app_filho
   where responsavel_id = a.id and removido_em is null and cpf is not null and nascimento is not null
     and public.norm_nome(nome) = public.norm_nome(v_nome);
  return jsonb_build_object('ok', true, 'cpf', regexp_replace(f.cpf, '\D', '', 'g'), 'nasc', to_char(f.nascimento, 'YYYY-MM-DD'));
exception when others then
  return jsonb_build_object('ok', false);
end $function$;
