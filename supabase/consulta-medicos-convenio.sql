-- Regra ÚNICA "quem atende este convênio" (30/12/2026). Só leitura.
-- Entrada: nome da operadora do site (o "#plano" é ignorado). Saída: {"<id da consulta>": {"sim": ["MÉDICA"], "nao": ["MÉDICA"]}}.
-- "sim" vazio = ninguém atende. Quem não está em nenhuma das duas o catálogo não conhece: vale o que o Klingo disser.
-- catalogo_agenda.operadoras: COM "Particular" na lista = só as listadas; SEM "Particular" = todas MENOS as listadas; vazio = todas.
-- Somam-se as restrições de config.medico_restricoes (so_particular, convenios_nao, convenios_so), comparando nomes sem acento.
-- A vigência tem folga de 60 dias para a regra não sumir se o catálogo demorar a ser renovado.
create or replace function public.consulta_medicos_convenio(p_operadora text)
returns jsonb language sql stable security definer set search_path to '' as $$
  with op as (select public.norm_nome(regexp_replace(coalesce(p_operadora, ''), '#[0-9]+$', '')) as n),
  restr as (select public.norm_nome(e.key) as medico, e.value as r
            from jsonb_each(coalesce((select valor::jsonb from public.config where chave = 'medico_restricoes'), '{}'::jsonb)) e),
  linha as (
    select cu.id, a.profissional,
      (select coalesce(array_agg(public.norm_nome(o)), '{}') from unnest(string_to_array(coalesce(a.operadoras, ''), ',')) o where btrim(o) <> '') as ops
    from public.unidade_config uc
    cross join lateral public.consultas_da_unidade(uc.catalogo) cu
    join public.catalogo_agenda a on a.procedimento_id = cu.id and a.unidade = uc.catalogo and a.profissional = any (cu.medicos) and a.vig_fim >= current_date - 60
    where public.unidade_marca_auto(uc.catalogo)),
  aval as (
    select l.id, l.profissional,
      (op.n is null or op.n = 'PARTICULAR' or (
        case when 'PARTICULAR' = any (l.ops) then op.n = any (l.ops) else not (op.n = any (l.ops)) end
        and coalesce((select (x.r->>'so_particular') is distinct from 'true'
               and not exists (select 1 from jsonb_array_elements_text(coalesce(x.r->'convenios_nao', '[]'::jsonb)) c where public.norm_nome(c) = op.n)
               and (x.r->'convenios_so' is null or exists (select 1 from jsonb_array_elements_text(x.r->'convenios_so') c where public.norm_nome(c) = op.n))
             from restr x where x.medico = public.norm_nome(l.profissional)), true))) as atende
    from linha l cross join op)
  select coalesce(jsonb_object_agg(id, jsonb_build_object('sim', sim, 'nao', nao)), '{}'::jsonb)
  from (select id, coalesce(jsonb_agg(profissional) filter (where atende), '[]'::jsonb) as sim,
          coalesce(jsonb_agg(profissional) filter (where not atende), '[]'::jsonb) as nao
        from (select id, profissional, bool_or(atende) as atende from aval group by id, profissional) m group by id) t;
$$;
grant execute on function public.consulta_medicos_convenio(text) to anon, authenticated;
