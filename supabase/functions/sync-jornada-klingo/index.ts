// FLUXOGRAMA: entrada (POST do pg_cron com x-sync-key e {"modo":"rapido"|"completo"|"historico"}) -> validação (chave = config.ia_segredo; token KLINGO_APP_TOKEN; relatório e filtro vindos da config; filtros do relatório conferidos pela lista `inputs` que o Klingo devolve) -> lógica (lê o relatório do Klingo na janela do modo por data de MARCAÇÃO, mapeia, manda em lotes para jornada_klingo_lote e fecha com jornada_klingo_fechar) -> saída (resumo SEM dado de paciente; em erro, jornada_klingo_falha)
// Versão 1.8 — 14/12/2026 / Mudança: trava de ids repetidos (idsRepetidos): se o "Id da Marcação" vier igual em quase toda linha, a leitura PARA com erro claro (antes as marcações se sobrescreviam em silêncio e nenhuma nova entrava). v1.7 — 09/12/2026 / Mudança: lotes de 25 para o banco (statement timeout de 8 s) com divisão automática; o #14359 deixou de ter o filtro "Data Agendado Para" (periodo0) e ganhou "Responsável" com padrão fixo; a leitura voltava vazia. Agora o filtro de data é achado pelo nome interno (marcado_em), todo filtro com padrão é limpo, janelas por data de marcação (rápido 3 dias, completo 60, histórico 360 em faixas de 30) e filtro de data ausente = erro claro. v1.6 — 16/11/2026: consultas já atendidas para consulta_feita_lote; modo "historico".
import { createClient } from "jsr:@supabase/supabase-js@2";
import { checkinSuspeito, conferirFiltros, consultasFeitas, emLotes, faixas, filtroValido, filtrosDoRelatorio, FILTROS_INICIAIS, hojeBrasilia, idsRepetidos, janelaLeitura, layoutDe, layoutPorTitulos, layoutSuspeito, modoValido, parametrosRelatorio, prepararLinhas, relatorioValido, CARTOES_ATRAS, CARTOES_FRENTE, type Coluna, type Row } from "./mapa.ts";

// Lê as marcações do Klingo e alimenta o quadro "Jornada" do painel e a ligação dos pedidos do paciente. Quem chama é o pg_cron (todo minuto, mas o banco só dispara quando é a hora: jornada_klingo_agendar).
// As linhas do relatório têm nome e telefone de pacientes: ficam só na memória desta função; o telefone vira uma marca (hash) e o valor em R$ nunca é lido.
// Nada de paciente vai para o log nem para a resposta: só contagens.

const KLINGO_URL = "https://api-externa.klingo.app/api/info/relatorio";
const TAMANHO_LOTE = 400;          // lotes baratos (consulta_feita_lote)
// jornada_klingo_lote: cada marcação NOVA já atendida/cancelada/faltou dispara a conferência do chat (~100 ms) e o banco corta qualquer chamada acima de 8 s (statement_timeout do PostgREST).
// Por isso lotes pequenos; se mesmo assim estourar (código 57014), o lote é dividido ao meio e tentado de novo.
const LOTE_JORNADA = 25;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Resp = { data: unknown; error: { code?: string; message: string } | null };
async function gravarLote(rpc: (linhas: unknown[]) => PromiseLike<Resp>, lote: unknown[]): Promise<Resp[]> {
  const r = await rpc(lote);
  if (r.error?.code === "57014" && lote.length > 1) {
    const meio = Math.ceil(lote.length / 2);
    return [...await gravarLote(rpc, lote.slice(0, meio)), ...await gravarLote(rpc, lote.slice(meio))];
  }
  return [r];
}

type Estado = { filtros: { periodo: string; limpar: string[] }; ajustado: boolean; extras: string[] };

// O relatório numa faixa de datas de marcação; se o Klingo cortar (limite de linhas), divide a faixa ao meio e junta.
// O Klingo IGNORA em silêncio um filtro que não existe: por isso cada resposta traz `inputs` e conferimos se a chamada usou os filtros certos (uma correção por leitura).
async function marcacoes(token: string, id: string, de: string, ate: string, meta: { colunas?: Coluna[] }, estado: Estado, nivel = 0): Promise<Row[]> {
  let correcoes = 0;
  for (;;) {
    const params = new URLSearchParams(parametrosRelatorio(id, estado.filtros, de, ate));
    const res = await fetch(`${KLINGO_URL}?${params}`, { headers: { "X-APP-TOKEN": token }, signal: AbortSignal.timeout(90_000) });
    if (!res.ok) throw new Error(`Klingo retornou HTTP ${res.status} nas marcações`);
    const payload = await res.json();
    if (payload?.error) throw new Error("Klingo retornou erro nas marcações");
    const certo = conferirFiltros(estado.filtros, payload?.inputs);   // lança se o filtro de data sumiu
    estado.extras = filtrosDoRelatorio(payload?.inputs).extras;
    if (certo) {
      if (correcoes >= 1) throw new Error("Os filtros do relatório não batem com o esperado nem depois de corrigir");
      estado.filtros = certo; estado.ajustado = true; correcoes++;
      continue;
    }
    if (payload?.limit) {
      if (de >= ate || nivel >= 6) throw new Error("O Klingo cortou as marcações mesmo em faixa curta");
      const meio = new Date((Date.parse(`${de}T00:00:00Z`) + Date.parse(`${ate}T00:00:00Z`)) / 2).toISOString().slice(0, 10);
      const a = await marcacoes(token, id, de, meio, meta, estado, nivel + 1);
      const b = await marcacoes(token, id, new Date(Date.parse(`${meio}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), ate, meta, estado, nivel + 1);
      return [...a, ...b];
    }
    if (payload?.result === "") return [];
    const dados = payload?.result?.data;
    if (!Array.isArray(dados)) throw new Error("Formato inesperado nas marcações");
    // Lista de colunas ({name:"col17", title:"Atendido"}) que o Klingo manda junto: guarda a primeira que vier.
    if (!meta.colunas) {
      const cols = [...(Array.isArray(payload?.result?.group_cols) ? payload.result.group_cols : []), ...(Array.isArray(payload?.result?.columns) ? payload.result.columns : [])];
      if (cols.length) meta.colunas = cols as Coluna[];
    }
    return dados as Row[];
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg } = await supabase.from("config").select("chave, valor").in("chave", ["ia_segredo", "jornada_relatorio_id", "jornada_relatorio_filtro"]);
  const config = Object.fromEntries((cfg ?? []).map((c: { chave: string; valor: string }) => [c.chave, c.valor]));
  if (!config.ia_segredo || req.headers.get("x-sync-key") !== config.ia_segredo) return json({ error: "Forbidden" }, 403);
  const token = Deno.env.get("KLINGO_APP_TOKEN");
  if (!token) {
    await supabase.rpc("jornada_klingo_falha", { p_erro: "KLINGO_APP_TOKEN não configurado" });
    return json({ error: "KLINGO_APP_TOKEN não configurado" }, 500);
  }

  const corpo = await req.json().catch(() => ({}));
  const modo = modoValido(corpo?.modo);
  const filtro = filtroValido(config.jornada_relatorio_filtro);
  const relatorio = relatorioValido(config.jornada_relatorio_id);
  const hoje = hojeBrasilia();
  let { de, ate } = janelaLeitura(modo, hoje);
  // historico: faixa opcional {de, ate} no corpo (carga por faixa). O Klingo recusa (erro ".") período maior que ~12 meses.
  const dataOk = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (modo === "historico" && dataOk(corpo?.de) && dataOk(corpo?.ate) && corpo.de <= corpo.ate && corpo.ate <= hoje) { de = corpo.de; ate = corpo.ate; }
  const inicio = Date.now();
  const estado: Estado = { filtros: { periodo: FILTROS_INICIAIS.periodo, limpar: [...FILTROS_INICIAIS.limpar] }, ajustado: false, extras: [] };
  const resumoFiltros = () => ({ periodo: estado.filtros.periodo, limpos: estado.filtros.limpar.length, ajustado: estado.ajustado, outros_periodos: estado.extras.length });

  try {
    const meta: { colunas?: Coluna[] } = {};

    // Layout: pelo título quando o Klingo manda a lista de colunas; senão a ordem fixa (reserva).
    const layoutDoRelatorio = () => {
      let layout = layoutDe(filtro), colunasPor = "ordem fixa", diferentes: string[] = [];
      if (filtro === "exame" && meta.colunas?.length) {
        const r = layoutPorTitulos(meta.colunas, layout);
        if (r.faltando.length) throw new Error(`Coluna(s) sumiram do relatório (título mudou?): ${r.faltando.join(", ").slice(0, 200)}`);
        layout = r.layout; colunasPor = "título"; diferentes = r.diferenteDoFixo;
      }
      return { layout, colunasPor, diferentes };
    };
    // primeira-consulta: atendimentos já feitos com o profissional (toda data lida, mesmo fora da janela da Jornada). Falha aqui nunca derruba a Jornada.
    const gravarFeitas = async (brutas: Row[], layout: ReturnType<typeof layoutDe>) => {
      let gravadas = 0;
      const feitas = consultasFeitas(brutas, layout);
      try {
        for (const lote of emLotes(feitas, TAMANHO_LOTE)) {
          const { data, error } = await supabase.rpc("consulta_feita_lote", { p_linhas: lote });
          if (!error) gravadas += (data as { gravadas?: number })?.gravadas ?? 0;
        }
      } catch (_) { /* segue */ }
      return { feitas: feitas.length, gravadas };
    };

    // histórico (um ano): só as consultas já atendidas, faixa por faixa. Não mexe na Jornada.
    if (modo === "historico") {
      let linhasKlingo = 0, feitas = 0, gravadas = 0, colunasPor = "";
      for (const [a, b] of faixas(de, ate, 30)) {
        const brutas = await marcacoes(token, relatorio, a, b, meta, estado);
        const { layout, colunasPor: cp } = layoutDoRelatorio(); colunasPor = cp;
        const suspeito = layoutSuspeito(brutas, layout) ?? idsRepetidos(brutas, layout, meta.colunas);
        if (suspeito) throw new Error(suspeito);
        const r = await gravarFeitas(brutas, layout);
        linhasKlingo += brutas.length; feitas += r.feitas; gravadas += r.gravadas;
      }
      return json({ ok: true, modo, janela: `${de}..${ate}`, linhas_klingo: linhasKlingo, consultas_feitas: feitas, gravadas, colunas_por: colunasPor, filtros: resumoFiltros(), leitura_ms: Date.now() - inicio });
    }

    const brutas = await marcacoes(token, relatorio, de, ate, meta, estado);
    // Uma leitura completa que volta vazia é quase sempre o Klingo fora do ar ou o relatório mudado: não finge que deu certo.
    if (modo === "completo" && brutas.length === 0) throw new Error("O relatório veio vazio na leitura completa");
    const { layout, colunasPor, diferentes } = layoutDoRelatorio();
    const suspeito = layoutSuspeito(brutas, layout) ?? idsRepetidos(brutas, layout, meta.colunas);
    if (suspeito) throw new Error(suspeito);
    const feitas = await gravarFeitas(brutas, layout);
    const { linhas, descartadas, descartes, fora, semProntuario, checkinLidos, checkinInvalidos } = await prepararLinhas(brutas, config.ia_segredo, hoje, layout);
    const checkinIgnorado = checkinSuspeito(checkinLidos, checkinInvalidos);
    if (checkinIgnorado) for (const l of linhas) delete l.k;   // coluna do check-in estranha: não grava (o banco mantém o que já tinha)

    let lidas = 0, alteradas = 0, cartoesCriados = 0;
    for (const lote of emLotes(linhas, LOTE_JORNADA)) {
      for (const { data, error } of await gravarLote((l) => supabase.rpc("jornada_klingo_lote", { p_linhas: l }), lote)) {
        if (error) throw new Error(`O banco recusou um lote (${error.code ?? "sem código"}): ${error.message.slice(0, 120)}`);
        const r = data as { lidas?: number; alteradas?: number; cartoes_criados?: number };
        lidas += r?.lidas ?? 0; alteradas += r?.alteradas ?? 0; cartoesCriados += r?.cartoes_criados ?? 0;
      }
    }

    const resumo = { modo, relatorio, filtro, filtros: resumoFiltros(), colunas_por: colunasPor, colunas_fora_da_ordem_fixa: diferentes, janela: `${de}..${ate}`, linhas_klingo: brutas.length, descartadas, descartes, chave_por_nome: semProntuario, checkin_lidos: checkinLidos, checkin_invalidos: checkinInvalidos, checkin_ignorado: checkinIgnorado, fora_da_janela: fora, consultas_feitas: feitas.feitas, consultas_gravadas: feitas.gravadas, lidas, alteradas, cartoes_criados: cartoesCriados, leitura_ms: Date.now() - inicio };
    const { data: fechado, error: e2 } = await supabase.rpc("jornada_klingo_fechar", { p_atras: CARTOES_ATRAS, p_frente: CARTOES_FRENTE, p_resumo: resumo });
    if (e2) throw new Error(`O banco recusou o fechamento (${e2.code ?? "sem código"}): ${e2.message.slice(0, 120)}`);
    return json({ ok: true, ...(fechado as Record<string, unknown>) });
  } catch (e) {
    const mensagem = e instanceof Error ? e.message.slice(0, 300) : "erro desconhecido";
    await supabase.rpc("jornada_klingo_falha", { p_erro: mensagem });
    return json({ error: mensagem }, 502);
  }
});
