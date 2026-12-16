# Especificação — Correção dos indicadores do painel (aba "Indicadores")

Objetivo: fazer os números do painel baterem com o Klingo, ou explicarem sozinhos por que diferem.
Princípio: **o painel mede demanda e gargalo; o Klingo é a fonte da verdade da agenda.** A ponte entre os dois é o ID da marcação, o status sincronizado e uma foto diária fechada.

Referências no código (`painel/painel.js`): `metricas()` ~l.838, `calcIndicadores()` ~l.857, KPIs ~l.1009, `agendadaEquipe` l.179, `situacaoDetalhe` l.52. Conciliação com o Klingo: `supabase/pre-marcacao-conciliar-klingo.sql` (colunas `klingo_marcacao_id`, `klingo_status`, `klingo_origem`, `klingo_visto_em`).

---

## 0. Diagnóstico confirmado no código

| # | Sintoma | Causa no código |
|---|---------|-----------------|
| 1 | "26 pedidos" mas 16 + 9 + 0 = 25 | `total = l.length` conta **todas** as linhas. `diretas` conta só `tipo='marcacao' AND situacao='marcado'`. Uma marcação direta cancelada/vencida entra no total e some do detalhamento. Não é erro de dado: são dois critérios diferentes no mesmo cartão. |
| 2 | "Nenhum pedido atendido" e "3 agendadas pela equipe" | `atendidos` usa `atendido_em`; `agendadasEquipe` usa `agendado_em`. São dois campos preenchidos por ações diferentes. Agendar no Klingo e conciliar automático preenche um e não o outro. Não há "responsável" gravado quando a conciliação resolve. |
| 3 | Conversão 19% (3 de 16) | `preMarcadas / pre`. Exclui marcações diretas e não mostra a base do período anterior (6), então -64 p.p. parece queda real. |
| 4 | "Ontem" muda depois de lido | Os indicadores são recalculados ao vivo sobre `criado_em`. Pedido de ontem resolvido hoje altera o número de ontem. |
| 5 | Sem unidade | Não existe filtro nem coluna de unidade nos indicadores (o Klingo separa Desenvoar, CSI, RM/TC). |
| 6 | "0 WhatsApp" × 30 marcações de origem WhatsApp no Klingo | São canais diferentes: painel `contato_whatsapp` = paciente pediu contato pelo site; Klingo origem WhatsApp = como a equipe registrou a marcação. Rótulos iguais, significados diferentes. |
| 7 | Possível truncamento | Banco devolve no máx. 500 pedidos e 180 dias (`IND_LIMITE`). Existe aviso, mas só no rodapé. |

---

## 1. Definições canônicas (glossário obrigatório)

Quatro coisas distintas que hoje se misturam. Cada uma tem nome, contagem e tela próprios:

- **Pedido**: uma linha em `pre_marcacao` (qualquer `tipo`). Unidade de contagem do painel.
- **Pessoa**: paciente distinto (chave: hash do telefone + nome normalizado, ou `titular_id`/`filho_id`). Um pedido = uma pessoa.
- **Horário**: slot ocupado na agenda. 1ª consulta de médica da lista ocupa 2 (voucher e voucher2).
- **Marcação**: registro no Klingo (`klingo_marcacao_id`). Um pedido pode ter 1 ou 2.

Regra de texto: nenhum cartão pode dizer "pedidos" quando contou pessoas ou horários.

---

## 2. Funil único e nomeado

Estados mutuamente exclusivos, na ordem. Cada transição guarda **data/hora** e **responsável** (pessoa da equipe, `paciente`, ou `Klingo (automático)`).

```
recebido → aguardando_equipe → horario_marcado → confirmado → compareceu | faltou | cancelado
                    ↘ prazo_encerrado | descartado | cancelado_paciente
```

- `recebido`: `criado_em`.
- `aguardando_equipe`: fila `novo`/`em_contato` (já existe como `aberta(r)`).
- `horario_marcado`: `situacao='marcado'`; guardar `marcado_em`, `marcado_por`, `marcado_via` ∈ {`site`, `equipe_painel`, `equipe_klingo`}.
- `confirmado` / `compareceu` / `faltou` / `cancelado`: vêm de `klingo_status` e `klingo_confirm` (já sincronizados).
- Mapeamento painel ↔ Klingo em tabela única (ver §6), nunca em `if` espalhado.

Os cartões e o gráfico "Situação dos pedidos" passam a usar só estes estados. `situacaoDetalhe()` é substituída.

Nova tabela de eventos (append-only), em vez de depender dos campos soltos:

```sql
create table public.pre_marcacao_evento (
  id bigserial primary key,
  pedido_id uuid not null references public.pre_marcacao(id),
  estado text not null,            -- um dos estados acima
  em timestamptz not null default now(),
  por text not null,               -- nome da equipe | 'paciente' | 'Klingo (automático)'
  klingo_marcacao_id text,
  detalhe jsonb
);
create index on public.pre_marcacao_evento (pedido_id, em);
```

`pre_marcacao_conciliar_klingo` e as ações do painel (agendar, mudar fila, cancelar) passam a gravar uma linha aqui. `atendido_em`/`agendado_em` continuam, mas os indicadores leem desta tabela.

---

## 3. Indicadores — regra de cada um

Em **todos**: mostrar numerador **e** denominador (`3 de 16`), e o selo **"amostra pequena"** quando o denominador for < 20 (suprimir a seta de variação nesse caso, mostrando só "base anterior: 6").

| Indicador | Definição exata | Denominador exibido |
|---|---|---|
| Pedidos recebidos | `count(pedidos)` com `criado_em` no dia (fuso America/Bahia), `origem <> 'teste'`. **Sem filtro de situação.** | — |
| Quebra do total | `pré-marcação + marcação direta + WhatsApp + outros`. Os quatro **somam sempre** o total. Se `soma ≠ total`, o cartão mostra alerta vermelho "não fecha" (ver §5). Marcações diretas aparecem em dois números: **registradas** e **que ficaram marcadas**. | — |
| Pessoas com horário | pessoas distintas com ≥ 1 marcação ativa (`horario_marcado` ou além, exceto cancelado) | pedidos do recorte |
| Horários ocupados | soma de `vouchers` ativos (1 ou 2 por pedido) | — |
| Conversão da pré-marcação (coorte) | dos pedidos `tipo='pre_marcacao'` **criados no dia D**, quantos chegaram a `horario_marcado` em ≤ 24 h e em ≤ 48 h de `criado_em`. Duas barras: 24 h e 48 h | nº de pedidos da coorte |
| Conversão geral | (pré + diretas) que chegaram a `horario_marcado` / (pré + diretas) | idem |
| Tempo até 1ª resposta | mediana e p90 de `(primeira transição humana − criado_em)`, só pedidos que exigem equipe, em horário comercial | n respondidos |
| Fila parada | pedidos em `aguardando_equipe` há mais de **X h** (X configurável, padrão 4 h; usar `whatsapp_aviso_horas` como referência de partida) | total em aberto |
| Resolvido pelo Klingo sem o painel | pedidos com `marcado_via='equipe_klingo'` | pedidos marcados |
| Demanda reprimida | pedidos com causa `semhora`, quebrados por **especialidade × médico(a) × convênio**, com a data do pedido mais antigo ainda aberto | pedidos com essa causa |

Remover: o cartão "Atendidos pela equipe = 0" calculado por `atendido_em`. Substituir por **"Marcados pela equipe"** = `marcado_por` humano (painel **ou** Klingo), para não contradizer o cartão de agendadas.

---

## 4. Foto diária fechada ("ontem não muda")

- Tabela `indicador_diario_foto (dia date, unidade text, indicador text, numerador int, denominador int, fechado_em timestamptz, versao int)`, PK `(dia, unidade, indicador, versao)`.
- Job (`pg_cron`) às **05:30 America/Bahia**: calcula o dia anterior e grava a foto. Pedidos que ainda estiverem abertos entram com o estado daquele instante.
- Telas de "Ontem", "Anteontem" e períodos fechados leem **a foto**. "Hoje" lê ao vivo e leva a etiqueta "parcial, atualizado às HH:MM".
- Quando a equipe resolve depois, a **coorte** (§3) cresce nas colunas de 24 h/48 h sem reescrever a foto. Reprocessamento manual cria `versao+1`; as versões anteriores ficam consultáveis.
- Etiqueta visível em todo período fechado: `Fechado em 16/12 05:30`.

---

## 5. Reconciliação automática painel × Klingo

Rotina diária (após a foto), gravando em `indicador_reconciliacao (dia, unidade, checagem, esperado, obtido, ok bool)`:

1. **Soma interna**: `pré + diretas + whatsapp + outros = total` (teria pego 25 vs 26).
2. **Painel × Klingo por unidade**: nº de marcações criadas no dia no Klingo (`jornada_exame.agendado_em`, procedimento `CONSULTA*`) × nº de pedidos do painel com `klingo_marcacao_id` no mesmo dia. Mostrar também "marcações do Klingo sem pedido no painel" (atendimento presencial/telefone, **não** é erro) e "pedidos marcados no painel sem marcação no Klingo" (**é** erro).
3. **Status**: pedido `horario_marcado` cuja marcação está `cancelado` no Klingo.
4. **Ambíguos** da conciliação (`v_ambiguos`): contar e listar.
5. **Truncamento**: `count(*) >= 500` ou período > 180 dias.

Qualquer `ok=false` mostra faixa no topo da aba ("2 verificações não fecharam hoje") com link para os pedidos envolvidos e envia aviso para o administrador. Rodar também com o botão "Conferir agora".

---

## 6. Ponte com o Klingo (já existe, falta fechar)

Já implementado: `klingo_marcacao_id`, `klingo_status`, `klingo_confirm`, `klingo_para`, `klingo_visto_em`, `klingo_origem` e cron `pre-marcacao-conciliar` (1×/min).

Falta:
- Gravar também **`klingo_marcacao_id2`** (2º horário da 1ª consulta) e usar os dois na reconciliação.
- Gravar **`unidade`** (Desenvoar, CSI, RM/TC) em `pre_marcacao`, copiada de `jornada_exame.unidade` ou de `pre_marcacao_real.unidade`. Pedido ainda sem marcação: `unidade = 'indefinida'` (aparece como grupo próprio, nunca é escondido).
- Tabela de mapeamento versionada, em um só lugar (SQL ou constante):

| Klingo (`status` / `confirm`) | Estado do funil |
|---|---|
| agendado | `horario_marcado` |
| confirmado | `confirmado` |
| atendido | `compareceu` |
| faltou | `faltou` |
| cancelado | `cancelado` |
| sem correspondência após 45 dias | continua `aguardando_equipe` / `prazo_encerrado` (**nunca** conclui por ausência de dado, regra já existente) |

- Coluna `marcado_via` preenchida pela conciliação (`equipe_klingo`) e pelo painel (`equipe_painel`).

---

## 7. Filtros e recortes

Filtros globais da aba: **Unidade** (inclui "indefinida"), **Especialidade/consulta**, **Convênio/pagador**, **Responsável da equipe**, **Canal**. Todos aplicam a todos os cartões e gráficos e entram na chave do cache.

Canal passa a ter nomes não ambíguos:
- `pedido_pre_marcacao`, `marcacao_direta_site`, `pedido_contato_whatsapp` (pedido do site).
- Rótulo do Klingo "origem WhatsApp" é outro eixo: mostrar só na conferência, como **"Marcações do Klingo por origem"**, nunca ao lado do cartão de pedidos.

Novo bloco: **Equipe** — por pessoa: pedidos assumidos, marcados, tempo mediano de 1ª resposta, fila parada.

---

## 8. Regras de interface

- Todo percentual: `%`, `n de N`, e a base do período comparado.
- Selo "amostra pequena" (N < 20); sem seta de variação nesses casos.
- Texto do rodapé deixa de ser o único aviso de truncamento: se `truncado`, faixa amarela no topo, e o período é dividido em consultas por dia até cobrir tudo (paginação), em vez de só avisar.
- Variação em pontos percentuais para taxas, em % para contagens.
- Dia corrente sempre "parcial".

---

## 9. Critérios de aceite (testes)

Estender `testes/painel-indicadores.test.cjs`:

1. Dado 16 pré + 10 diretas (1 cancelada) + 0 whats → total 26, quebra mostra **16 + 10 + 0 = 26**, e "ficaram marcadas" = 9. Soma sempre fecha.
2. Pedido de ontem resolvido hoje: "ontem" (foto) não muda; coorte de 48 h muda.
3. Conversão com base 6 mostra selo "amostra pequena" e não mostra seta.
4. Pedido marcado pela conciliação do Klingo aparece em "Marcados pela equipe" e **não** contradiz "Atendidos".
5. Filtro de unidade soma, entre todas as unidades + "indefinida", exatamente o total sem filtro.
6. Reconciliação: pedido `horario_marcado` com marcação cancelada no Klingo gera `ok=false`.
7. Mais de 500 pedidos no período: o painel busca em páginas e mostra o total correto.
8. 1ª consulta com `voucher2`: 1 pessoa, 2 horários, 2 `klingo_marcacao_id`.

---

## 10. Ordem de entrega sugerida

1. **Corrigir já (sem migração)**: quebra do total que sempre soma, denominadores visíveis, selo de amostra pequena, renomear canais. Resolve os itens 1, 3 e 6.
2. **Migração**: `unidade`, `marcado_via`, `klingo_marcacao_id2`, `pre_marcacao_evento`. Backfill dos últimos 120 dias a partir de `historico`.
3. **Foto diária + coorte 24/48 h**. Resolve o item 4.
4. **Reconciliação diária + faixa de alerta**.
5. **Filtros, bloco Equipe, demanda reprimida por especialidade/médico**.

## 11. Fora de escopo

Cálculo de faturamento, no-show por médico e alterações no fluxo de pré-marcação do paciente.

## 12. Perguntas em aberto para a clínica

- X horas da "fila parada": 4 h está bom?
- Horário comercial para o tempo de resposta (fins de semana contam?).
- Como a recepção registra atendimento por telefone: devem aparecer no painel como "marcação sem pedido"?
