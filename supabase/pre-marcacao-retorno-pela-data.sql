-- Retorno recente: os dias contam da ÚLTIMA CONSULTA até a DATA ESCOLHIDA para a nova consulta (não até hoje).
-- Ex.: atendida em 10/12 e escolheu 20/01 (41 dias depois) com limite de 30 dias -> já não é retorno recente; a pessoa marca sozinha.
--      atendida em 10/12 e escolheu 05/01 (26 dias depois) -> retorno recente; a equipe confirma.
-- A função ganha o 5º parâmetro p_data (opcional; sem ele vale hoje, como antes). A versão de 4 parâmetros sai, para não haver chamada ambígua.
-- DESFAZER: recriar a versão de 4 parâmetros da seção 9b de pre-marcacao-modo-real.sql e apagar esta de 5.
drop function if exists public.pre_marcacao_regras(text, date, integer, text);

create or replace function public.pre_marcacao_regras(p_cpf text, p_nasc date, p_proc integer, p_medico text, p_data date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_med text; v_chave text; v_dias int; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_ref date; v_esp text[]; r record; p jsonb;
begin
  v_ref := greatest(coalesce(p_data, v_hoje), v_hoje);   -- data escolhida para a consulta (nunca antes de hoje)
  v_med := public.norm_nome(p_medico);
  v_chave := public.klingo_hash(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') || '|' || p_nasc::text);
  p := public.primeira_consulta_checar(p_cpf, p_nasc, p_proc, p_medico);
  if (p->>'bloqueia')::boolean then return p; end if;
  if coalesce((select valor from public.config where chave = 'retorno_dias_modo'), 'nao') = 'sim' then
    v_dias := coalesce((select case when valor ~ '^\d{1,3}$' then valor::int end from public.config where chave = 'retorno_dias_limite'), 30);
    if v_dias >= 1 then
      select coalesce(array_agg(distinct public.norm_nome(a.especialidade)) filter (where public.norm_nome(a.especialidade) is not null), '{}') into v_esp
        from public.catalogo_agenda a where a.procedimento_id = p_proc and a.vig_fim >= v_ref and (v_med is null or public.norm_nome(a.profissional) = v_med);
      if cardinality(v_esp) = 0 then
        select coalesce(array_agg(distinct public.norm_nome(a.especialidade)) filter (where public.norm_nome(a.especialidade) is not null), '{}') into v_esp
          from public.catalogo_agenda a where a.procedimento_id = p_proc and a.vig_fim >= v_ref;
      end if;
      if cardinality(v_esp) > 0 then
        -- última consulta já feita (até hoje) que ainda esteja a menos de v_dias da data escolhida
        select c.atendido_em into r from public.consulta_feita c
         where c.chave = v_chave and c.atendido_em > v_ref - v_dias and c.atendido_em <= v_hoje
           and exists (select 1 from public.catalogo_agenda a join public.catalogo_procedimento p2 on p2.id = a.procedimento_id and p2.classe = 'CONSULTAS'
                        where public.norm_nome(a.profissional) = public.norm_nome(c.profissional) and public.norm_nome(a.especialidade) = any (v_esp))
         order by c.atendido_em desc limit 1;
        if r.atendido_em is not null then
          return jsonb_build_object('bloqueia', true, 'motivo', 'retorno_recente', 'dias_desde', v_ref - r.atendido_em, 'limite', v_dias);
        end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('bloqueia', false);
end $$;
revoke all on function public.pre_marcacao_regras(text, date, integer, text, date) from public, anon, authenticated;
grant execute on function public.pre_marcacao_regras(text, date, integer, text, date) to service_role;
