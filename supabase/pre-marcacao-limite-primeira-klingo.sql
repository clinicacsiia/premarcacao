-- pre-marcacao-limite-primeira-klingo.sql  (15/12/2026)
--
-- Problema: o limite de primeiras consultas por médica (Geanne 2 por dia; Lívia 2 por turno) só contava o que o SITE marcou (pre_marcacao_real, com voucher2).
-- O que a recepção marca direto no Klingo não entrava na conta: em 12/01/2027 a Dra. Geanne já tinha 2 primeiras consultas (marcadas na recepção, 19/11 e 25/11)
-- e o site ainda deixou uma terceira passar (CSI-261215-2174).
--
-- Correção: depois de jornada-exame-profissional.sql (que guarda o profissional de cada marcação do Klingo), a contagem passa a ser:
--   (a) pessoas com marcação ATIVA no Klingo com aquela médica no dia (jornada_exame, status fora de cancelado/remarcado) que são PRIMEIRA VEZ com ela
--       (nenhum atendimento em consulta_feita com a médica, dentro de primeira_consulta_dias — a mesma conta de primeira_consulta_checar); cada pessoa conta 1 por dia,
--       mesmo ocupando 2 blocos; o turno é o do 1º bloco (antes das 12:00 = manhã);
--   (b) mais as primeiras consultas do site (2 blocos, estado 'marcado') que o Klingo ainda não devolveu com o profissional (para não contar duas vezes a mesma marcação).
-- Se o Klingo ainda não trouxe o profissional de uma marcação (vazio), ela não entra em (a): na dúvida, conta menos (como era antes), nunca bloqueia a mais.
-- Nada mais muda: mesmas chaves devolvidas (`limite_dia`, `lotados`), a função de borda e a tela continuam iguais.
--
-- DESFAZER: recriar primeira_consulta_checar (5 parâmetros) com a definição salva em painel_funcao_backup (passo 0).

-- 0) Cópia da definição atual
insert into public.painel_funcao_backup (nome, args, def, motivo)
select p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), 'antes de pre-marcacao-limite-primeira-klingo (15/12/2026)'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'primeira_consulta_checar' and pg_get_function_identity_arguments(p.oid) = 'p_cpf text, p_nasc date, p_proc integer, p_medico text, p_data date';

-- 1) primeira_consulta_checar (5 parâmetros): `lotados` conta o site + o Klingo
create or replace function public.primeira_consulta_checar(p_cpf text, p_nasc date, p_proc integer, p_medico text, p_data date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_base jsonb; v_med text; v_reg jsonb; v_lim integer; v_turno boolean; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_lot jsonb; v_dias int;
begin
  v_base := public.primeira_consulta_checar(p_cpf, p_nasc, p_proc, p_medico);
  if not coalesce((v_base->>'primeira')::boolean, false) then return v_base; end if;
  v_med := public.norm_nome(p_medico);
  v_reg := public.primeira_consulta_limite_regra(v_med);
  if v_reg is null then return v_base; end if;
  v_lim := (v_reg->>'max')::int; v_turno := v_reg->>'por' = 'turno';
  v_dias := coalesce((v_base->>'dias')::int, 365);
  select coalesce(jsonb_agg(d order by d), '[]'::jsonb) into v_lot from (
    select to_char(x.data, 'YYYY-MM-DD') || case when v_turno then case when x.manha then '/M' else '/T' end else '' end as d
      from (
        -- (a) Klingo: uma linha por pessoa e dia (2 blocos = 1 primeira consulta), só quem é primeira vez com a médica
        select k.data, case when v_turno then k.hora < time '12:00' end as manha
          from (select c.paciente_chave, (e.agendado_para at time zone 'America/Sao_Paulo')::date as data, min((e.agendado_para at time zone 'America/Sao_Paulo')::time) as hora
                  from public.jornada_exame e join public.jornada_card c on c.id = e.card_id
                 where e.profissional is not null and e.agendado_para >= v_hoje::timestamp at time zone 'America/Sao_Paulo'
                   and e.status not in ('cancelado', 'remarcado') and public.norm_nome(e.profissional) = v_med
                   and not exists (select 1 from public.consulta_feita f where f.prontuario = c.paciente_chave and public.norm_nome(f.profissional) = v_med
                                    and f.atendido_em > v_hoje - v_dias and f.atendido_em <= v_hoje)
                 group by c.paciente_chave, (e.agendado_para at time zone 'America/Sao_Paulo')::date) k
        union all
        -- (b) site: primeiras consultas (2 blocos) que o Klingo ainda não devolveu com esta médica
        select r.data, case when v_turno then r.hora < '12:00' end as manha
          from public.pre_marcacao_real r
         where r.estado = 'marcado' and r.voucher2 is not null and r.data >= v_hoje and public.norm_nome(r.profissional) = v_med
           and not exists (select 1 from public.jornada_exame e where e.marcacao_id = 'm' || r.voucher and e.profissional is not null and public.norm_nome(e.profissional) = v_med)
      ) x
     group by x.data, x.manha
    having count(*) >= v_lim) q;
  return v_base || jsonb_build_object('limite_dia', v_lim, 'lotados', v_lot);
end $$;
revoke all on function public.primeira_consulta_checar(text, date, integer, text, date) from public, anon, authenticated;
grant execute on function public.primeira_consulta_checar(text, date, integer, text, date) to service_role;
