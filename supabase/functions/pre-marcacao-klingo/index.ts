// FLUXOGRAMA: entrada (POST JSON {"acao": "marcar" | "remarcar" | "cancelar" | "cancelar_equipe", ...} vindo do site da clínica; o paciente vai com o código do aparelho do acesso rápido, a equipe com o login do painel)
//   -> validação (origem; tamanho; campos um a um; o modo "ambiente de teste" desligado; PIN destravado; CPF com dígito verificador; trava por IP/CPF do banco; antecedência e prazo de cancelamento)
//   -> processamento (CPF e nascimento vêm do cadastro do acesso rápido, NUNCA do navegador; confere o paciente no Klingo antes e depois do login; regras da clínica; reserva e marca / cancela / remarca no Klingo)
//   -> persistência (pre_marcacao_real + situação do pedido, pela função pre_marcacao_real_gravar)
//   -> saída (JSON enxuto: nunca corpo de erro do Klingo, CPF nem token; nada de paciente vai para log)
// Versão 1.8 — 22/12/2026 / Mudança: consulta de 2 horários: paciente sem prontuário vai direto para a equipe (o Klingo vinha recusando o 2º horário); 2º horário recusado por outro motivo que não "ocupado" também vai para a equipe; o texto da recusa vai para o log (klingo_recusa_texto), sem dados do paciente.
// Versão 1.7 — 16/12/2026 / Mudança: regras da reunião de 16/12/2026 (SQL pre-marcacao-regras-medicas.sql + pre-marcacao-blocos-por-medica.sql revisado): (1) a consulta que a regra da médica manda ocupar 2 horários SEMPRE (neuropediatra da Dra. Ludmila) pede 2 blocos também de quem não é primeira vez (antes só na primeira); (2) restrições por médica (config medico_restricoes: idade, convênio, só particular, antecedência de 10 dias dos planos Unimed, limite diário por convênio): quem não cumpre vai para a pré-marcação com aviso (regra_clinica), e o limite diário lotado devolve "convenio_lotado" (o paciente escolhe outro dia); (3) aviso do valor do retorno da Dra. Ludmila (até 15 dias sem custo; 16 a 30 dias R$ 100 na recepção; ela é a única que atende antes de 30 dias): "checar_medico" devolve `aviso` e "marcar" devolve `aviso_retorno` e grava no histórico do pedido; "checar_medico" aceita `pagador` para avaliar as regras de convênio. Sem o SQL/config, nada muda (erro na consulta das regras não derruba a marcação).
// Versão 1.6 — 16/12/2026 / Mudança: quantos horários a PRIMEIRA consulta ocupa depende da médica (SQL pre-marcacao-blocos-por-medica.sql: Geanne 1, Lívia 2, Ludmila 2 só no neuropediatra ou no RN, senão 1). "checar_medico" devolve `primeira` e `blocos` (1 ou 2) e o limite por dia/turno (`lotados`) vale também com 1 bloco; "marcar" grava `primeira` no registro para o limite contar a marcação do site mesmo com 1 bloco.
// Versão 1.5 — 14/12/2026 / Mudança: o limite de PRIMEIRAS consultas por médica passa de MENSAL para POR DIA ou POR TURNO (manhã/tarde), conforme a médica (config primeira_consulta_limites, SQL pre-marcacao-limite-primeira-dia.sql): "checar_medico" devolve `lotados` (dias AAAA-MM-DD cheios, ou AAAA-MM-DD/M e /T para manhã e tarde cheias) e "marcar" recusa o horário lotado com o motivo "primeira_lotada" (a conferência agora é feita aqui, em cima da lista `lotados`). Sem o SQL, nada muda.
// Versão 1.4 — 14/12/2026 / Mudança: limite MENSAL de PRIMEIRAS consultas por médica (substituído pela 1.5).
// Versão 1.3 — 07/12/2026 / Mudança: ação NOVA "agendar_equipe": o painel da equipe marca DE VERDADE no Klingo o horário escolhido, para o paciente do pedido (identidade pelo cadastro ligado ao pedido; não cria cadastro; avisa o motivo se não marcar). Precisa do SQL supabase/pre-marcacao-agendar-equipe-klingo.sql.
// Versão 1.2 — 01/12/2026 / Mudança: CPF repetido no mesmo cadastro (a criança com o CPF do responsável, ou irmãos com o mesmo CPF) bloqueia a MARCAÇÃO direta com o aviso "cpf_repetido" (e com quem repete), para a pessoa atualizar o cadastro; remarcar e cancelar não são barrados.
// Versão 1.1 — 01/12/2026 / Mudança: paciente NOVO (sem cadastro no Klingo): pergunta uma vez o sexo e o nome da mãe (salvar_dados), cria o PRÉ-CADASTRO no Klingo (mesmas travas da página pública: uma marca por CPF, teto diário) e marca; devolve primeira_vez. Criança com o CPF do responsável nunca é cadastrada (evita CPF repetido).
// Versão 1.0 — 01/12/2026 / Mudança: função NOVA. Marca, remarca e cancela DE VERDADE no Klingo, só quando o administrador desliga o "ambiente de teste" no painel (config pre_marcacao_ambiente_teste = nao).
//   Reaproveita o cliente do Klingo testado da função klingo-agendamento (api.ts) e a mesma trava do banco (klingo_agendamento_passar, cota global).
// Publicar com verify_jwt=false (o paciente usa a chave pública; quem protege é o código do aparelho + PIN destravado e as travas do banco). A equipe (cancelar_equipe) é conferida por dentro: login do painel + papel ativo.
// Secrets: KLINGO_APP_TOKEN (o mesmo das outras funções).
import { createClient } from "jsr:@supabase/supabase-js@2";
import { cotaGlobal, cpfValido, dataIso, type Horario, KlingoApi, KlingoErro, resumoVoucher } from "./api.ts";

const ORIGENS = ["https://clinicacsiia.github.io"];
const MAX_CORPO = 16 * 1024;
const cors = (origem: string | null): Record<string, string> => ({
  ...(origem && ORIGENS.includes(origem) ? { "Access-Control-Allow-Origin": origem, Vary: "Origin" } : {}),
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
});

type R = { status: number; corpo: Record<string, unknown> };
// deno-lint-ignore no-explicit-any
type Sb = any;
type Modo = { teste: boolean; antecedencia_horas: number; cancelamento_horas: number; max_remarcacoes: number };
type Ctx = { sb: Sb; api: KlingoApi; modo: Modo; evento?: number; nomes?: string[] };   // nomes: do paciente e da mãe, para tirar do log
type Voucher = ReturnType<typeof resumoVoucher>;
type Sessao = { token: string; id: string; user: Record<string, unknown> };

const ok = (corpo: Record<string, unknown> = {}): R => ({ status: 200, corpo: { ok: true, ...corpo } });
const MSG: Record<string, string> = {
  ambiente_teste: "A marcação direta ainda não está ligada.",
  desligado: "A marcação direta está temporariamente indisponível.",
  limite_servidor: "Muitas tentativas. Aguarde um pouco e tente de novo.",
  limite: "O sistema da clínica está muito ocupado. Tente de novo em alguns segundos.",
  indisponivel: "O sistema de agenda não respondeu agora.",
  incerto: "Não conseguimos confirmar se o horário foi marcado. Confira em “Acompanhar” antes de tentar de novo.",
  horario_ocupado: "Este horário acabou de ser ocupado. Escolha outro.",
  antecedencia: "Este horário está muito próximo para marcar pelo site.",
  prazo_cancelamento: "Faltam menos horas do que o prazo para cancelar ou remarcar pelo site. Ligue para a clínica.",
  limite_remarcacoes: "Este pedido já foi remarcado o máximo de vezes pelo site.",
  nao_confere: "Os dados do cadastro (CPF e data de nascimento) não batem com o cadastro da clínica.",
  cpf_repetido: "O CPF cadastrado aparece em mais de um cadastro. Cada pessoa precisa do próprio CPF.",
  sem_cpf: "Falta o CPF no seu cadastro.",
  sem_cadastro_klingo: "Você ainda não tem cadastro na clínica.",
  sem_cadastro_definitivo: "O seu cadastro precisa ser conferido pela recepção.",
  sessao_nao_confere: "Não foi possível confirmar o seu cadastro.",
  plano_nao_resolvido: "Não foi possível usar este convênio ou plano na agenda.",
  convenio_inativo: "Este convênio não está disponível para marcação agora.",
  remarcar_dupla: "Esta primeira consulta ocupa 2 horários seguidos. Para mudar, cancele e marque de novo.",
  primeira_lotada: "Para este dia/período, esta médica já atingiu o limite de primeiras consultas. Escolha outro dia ou período.",
  convenio_lotado: "Para este dia, esta médica já atingiu o limite de pacientes deste convênio. Escolha outro dia.",
  sem_segundo_bloco: "Este horário precisa de 2 blocos seguidos livres e o seguinte acabou de ser ocupado. Escolha outro.",
  fora_do_escopo: "Esta consulta é agendada apenas pela equipe.",
  regra_clinica: "Pela regra da clínica, este agendamento precisa ser feito pela equipe.",
  ja_tem_marcacao_horario: "Você já tem uma marcação neste mesmo horário.",
  voucher_nao_encontrado: "Não achamos esta marcação entre as suas marcações ativas.",
  pessoa_diferente: "Esta marcação é de outra pessoa do cadastro.",
  precisa_dados_cadastro: "Para criar o cadastro na clínica (só na primeira vez) precisamos de mais duas informações.",
  sem_cpf_proprio: "A criança usa o CPF do responsável. A equipe faz o cadastro dela na clínica.",
  sem_celular: "Falta o celular no cadastro do responsável.",
  dados_cadastro_invalidos: "Confira o nome e a data de nascimento no cadastro.",
  limite_diario: "Muitos cadastros novos hoje. A equipe faz o seu.",
  cadastro_em_andamento: "O seu cadastro na clínica está sendo conferido. A equipe continua com você.",
  cadastro_recusado: "Não foi possível criar o cadastro por aqui. A equipe faz com você.",
  cadastro_incerto: "Não conseguimos confirmar se o cadastro foi criado. A equipe confere e continua com você.",
  bloqueado: "Digite o seu PIN de novo para continuar.",
  sessao: "Entre de novo com o seu acesso.",
  pedido_nao_encontrado: "Não achei este pedido.",
  pedido_cancelado: "O paciente cancelou este pedido.",
  ja_marcado_klingo: "Este pedido já tem uma marcação ativa no Klingo. Cancele antes de marcar outra.",
  paciente_nao_identificado: "Não achei o cadastro deste paciente no aplicativo (telefone e nome do pedido).",
  paciente_ambiguo: "Mais de um cadastro do aplicativo combina com este pedido.",
  horario_passado: "Este horário já passou.",
  dados_invalidos: "Dados inválidos.",
  erro: "Não foi possível concluir agora.",
};
// Primeira consulta de 2 horários que o site não consegue fechar: o pedido vai para a equipe (a tela já transforma regra_clinica em pré-marcação).
const MSG_DOIS = {
  paciente_novo: "Como é o seu primeiro cadastro na clínica e esta consulta ocupa 2 horários, o seu pedido segue como pré-marcação: envie a mensagem pelo WhatsApp e a equipe confirma o horário.",
  segundo_recusado: "Não foi possível marcar os 2 horários seguidos pelo site. O seu pedido segue como pré-marcação: envie a mensagem pelo WhatsApp e a equipe confirma o horário com você.",
};
/** Tira do texto do erro os nomes conhecidos do pedido (sem diferenciar acento nem maiúscula). */
function semNomes(texto: string, nomes: string[] = []): string {
  const chave = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const fora = new Set(nomes.join(" ").split(/\s+/).map(chave).filter((x) => x.length >= 3));
  return texto.replace(/\p{L}+/gu, (p) => (fora.has(chave(p)) ? "[nome]" : p));
}
// Lista `lotados` do banco: "AAAA-MM-DD" = dia cheio; "AAAA-MM-DD/M" = manhã cheia; "AAAA-MM-DD/T" = tarde cheia (só valores válidos).
function listaLotados(v: unknown): string[] {
  return Array.isArray(v) ? (v as unknown[]).map((d) => String(d)).filter((d) => /^\d{4}-\d{2}-\d{2}(\/[MT])?$/.test(d)).slice(0, 800) : [];
}
function horarioLotado(lot: string[], data: string, hora: string): boolean {
  const turno = String(hora ?? "").slice(0, 5) < "12:00" ? "M" : "T";   // manhã = antes das 12:00
  return lot.includes(data) || lot.includes(`${data}/${turno}`);
}
// Aviso específico de cada regra da clínica (substitui a frase genérica de regra_clinica).
const MSG_REGRA: Record<string, string> = {
  primeira_consulta: "Não encontramos atendimento recente seu com esta médica. Por isso, o seu pedido segue como pré-marcação: com ela, o primeiro agendamento é feito pela equipe, pelo WhatsApp. Preencha tudo certinho, confirme e envie a mensagem pelo WhatsApp: a equipe responde por lá para confirmar o horário. As próximas consultas você marca direto por aqui, sem precisar da equipe.",
  retorno_recente: "Você já foi atendido nesta especialidade há pouco tempo, então o seu pedido segue como pré-marcação: envie a mensagem pelo WhatsApp e a equipe responde por lá para confirmar.",
};
// Restrições por médica (SQL medico_restricoes_checar): texto para o paciente. `curta` = sem a frase final da pré-marcação (a tela já avisa).
type Restricao = { bloqueia?: boolean; motivo?: string; idade?: number; min?: number | null; max?: number | null; primeira?: boolean; a_partir_de?: number; operadora?: string; dias?: number; liberada_a_partir?: string;
  aviso?: { tipo?: string; dias?: number; ultimo?: string; gratis_dias?: number; de?: number; ate?: number; valor?: number } };
const capital = (v: unknown) => String(v ?? "").toLowerCase().replace(/(^|[\s/(-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase()).trim();
const dataBR = (iso: unknown) => String(iso ?? "").slice(0, 10).split("-").reverse().join("/");
const anos = (n: number) => `${n} ${n === 1 ? "ano" : "anos"}`;
const SEGUE_PRE = " O seu pedido segue como pré-marcação: preencha tudo certinho, confirme e envie a mensagem pelo WhatsApp; a equipe responde por lá para confirmar o horário.";
function textoRestricao(r: Restricao, curta = false): string {
  const op = capital(r.operadora) || "escolhido";
  let t: string;
  switch (r.motivo) {
    case "idade": {
      const min = r.min ?? null, max = r.max ?? null;
      const faixa = min !== null && max !== null ? `de ${min} a ${max} anos` : max !== null ? `até ${anos(max)}` : `a partir de ${anos(min ?? 0)}`;
      t = r.primeira && max !== null ? `Pela regra da clínica, a primeira consulta com esta médica é para pacientes ${faixa}.` : `Pela regra da clínica, esta médica atende pacientes ${faixa}.`; break;
    }
    case "adulto_particular": t = `Pela regra da clínica, esta médica atende adultos (a partir de ${anos(Number(r.a_partir_de ?? 18))}) somente no particular.`; break;
    case "so_particular": t = "Pela regra da clínica, esta médica atende somente particular."; break;
    case "convenio_nao_atendido": t = `Pela regra da clínica, esta médica não atende o convênio ${op}.`; break;
    case "convenio_fora_da_lista": t = `Pela regra da clínica, esta médica atende só alguns convênios, e o ${op} não está entre eles.`; break;
    case "antecedencia": t = `Para o convênio ${op}, a autorização prévia precisa de pelo menos ${Number(r.dias ?? 10)} dias de antecedência${r.liberada_a_partir ? ` (a partir de ${dataBR(r.liberada_a_partir)})` : ""}.`; break;
    default: t = MSG.regra_clinica;
  }
  return curta ? t : t + SEGUE_PRE;
}
/** Aviso (não barra) do retorno da médica que atende antes de 30 dias. */
function textoAviso(a: NonNullable<Restricao["aviso"]>): string {
  if (a.tipo === "retorno_gratis") return `Retorno em até ${Number(a.gratis_dias ?? 15)} dias da última consulta com esta médica: sem custo.`;
  if (a.tipo === "retorno_pago") return `Retorno de ${Number(a.de ?? 16)} a ${Number(a.ate ?? 30)} dias da última consulta com esta médica: cobrança de R$ ${Number(a.valor ?? 100).toFixed(2).replace(".", ",")}, feita na recepção.`;
  return "";
}
/** Consulta as restrições da médica (só leitura). Falha ou função ausente NÃO derruba a marcação (segue sem as restrições). */
async function restricoes(c: Ctx, cpf: string, nasc: string, medico: string, pagador: string | null, data: string | null, primeira: boolean): Promise<Restricao> {
  try {
    const { data: d, error } = await c.sb.rpc("medico_restricoes_checar", { p_cpf: cpf, p_nasc: nasc, p_medico: medico, p_pagador: pagador ?? "", p_data: data, p_primeira: primeira });
    if (error || !d || typeof d !== "object") { if (error) console.error("restricoes_erro"); return { bloqueia: false }; }
    return d as Restricao;
  } catch { return { bloqueia: false }; }
}
const nega = (motivo: string, extra: Record<string, unknown> = {}, status = 200): R => ({ status, corpo: { ok: false, motivo, mensagem: MSG[motivo] ?? MSG.erro, ...extra } });
const invalido = (campo: string): R => nega("dados_invalidos", { campo }, 400);
const ehR = (x: unknown): x is R => !!x && typeof x === "object" && "corpo" in (x as object) && "status" in (x as object);

/** Erro do Klingo -> resposta (só o tipo; o corpo do Klingo nunca sai). */
function traduzir(e: unknown): R {
  if (e instanceof KlingoErro) {
    console.error("klingo_erro", e.status, e.caminho, e.tipo);   // só status, rota e tipo (sem corpo nem dado de paciente): para achar a causa de "não respondeu"
    if (e.tipo === "limite") return nega("limite", {}, 429);
    if (e.tipo === "horario_ocupado" || e.tipo === "sem_medico" || e.tipo === "outra_data") return nega("horario_ocupado");
    if (e.tipo === "plano_inativo" || e.tipo === "plano_desconhecido") return nega("plano_nao_resolvido");
    return nega("indisponivel", {}, 502);
  }
  return nega("erro", {}, 500);
}

// ----------------------------------------------------------------------------------------------------------------------------- entradas
const curto = (v: unknown, max: number, min = 1): string | null => { const s = String(v ?? "").trim(); return s.length >= min && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s) ? s : null; };
const protocoloDe = (v: unknown): string | null => { const s = String(v ?? "").trim().toUpperCase(); return /^[A-Z0-9-]{6,40}$/.test(s) ? s : null; };
const chaveDe = (v: unknown): string | null => { const s = String(v ?? "").trim(); return s.length >= 16 && s.length <= 80 && !/[\u0000-\u001f\u007f]/.test(s) ? s : null; };
const inteiro = (v: unknown): number | null => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 1_000_000_000 ? n : null; };
function slotDe(v: unknown): { data: string; hora: string; profissionalId: string; unidade: string } | null {
  const o = (v ?? {}) as Record<string, unknown>;
  const data = dataIso(o.data), hora = String(o.hora ?? "").slice(0, 5), profissionalId = String(o.profissionalId ?? "").trim();
  if (!data || !/^\d{2}:\d{2}$/.test(hora) || !/^\d{1,9}$/.test(profissionalId)) return null;
  return { data, hora, profissionalId, unidade: String(o.unidade ?? "").slice(0, 120) };
}
/** Início do horário em milissegundos. A Bahia é UTC-3 o ano todo (sem horário de verão). */
const quandoMs = (data: string, hora: string): number => { const [y, m, d] = data.split("-").map(Number), [H, M] = hora.split(":").map(Number); return Date.UTC(y, m - 1, d, H + 3, M); };
const norm = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

// ----------------------------------------------------------------------------------------------------------------------------- Klingo
const dia10 = (v: Voucher): Voucher => ({ ...v, data: v.data ? String(v.data).slice(0, 10) : null });   // o Klingo pode mandar a data com hora junto
async function vouchersAtivos(c: Ctx, sessao: string): Promise<Array<Record<string, unknown>>> {
  const l = await c.api.chamar<unknown>("GET", "/vouchers", { sessao });
  return Array.isArray(l) ? l as Array<Record<string, unknown>> : [];
}

/** Confere o paciente no Klingo (CPF + nascimento) e abre a sessão dele. Nunca segue com identidade duvidosa. */
async function abrirSessao(c: Ctx, cpf: string, nasc: string): Promise<Sessao | R> {
  let pac: Record<string, unknown> | null = null;
  try { pac = (await c.api.pacientePorCpf(cpf)) as Record<string, unknown> | null; } catch (e) { if (!(e instanceof KlingoErro && e.tipo === "paciente_nao_identificado")) return traduzir(e); }
  let idLogin: string, tipo: "definitivo" | "pre" = "definitivo";
  if (pac && pac.id !== undefined && pac.id !== null && pac.id !== "") {
    if (dataIso(pac.dt_nasc) !== nasc) return nega("nao_confere");
    const id = String(pac.id);
    if (!/^P\d+$/.test(id)) return nega("sem_cadastro_definitivo");
    idLogin = id;
  } else {   // quem só tem pré-cadastro não aparece na busca por CPF: o id fica no nosso banco, ligado a CPF + nascimento
    const { data: chave } = await c.sb.rpc("klingo_hash", { p_texto: `${cpf}|${nasc}` });
    const { data } = typeof chave === "string" ? await c.sb.from("klingo_identidade").select("klingo_id").eq("chave", chave).eq("tipo", "pre").maybeSingle() : { data: null };
    const kid = (data as { klingo_id: string | null } | null)?.klingo_id;
    if (!kid || !/^\d+$/.test(kid)) return nega("sem_cadastro_klingo");
    idLogin = kid; tipo = "pre";
  }
  try {
    const { token, user } = await c.api.login(idLogin);
    if (String(user.id ?? "") !== idLogin || dataIso(user.nascimento) !== nasc) return nega("sessao_nao_confere");
    if (tipo === "pre" && user.id_paciente) return nega("sessao_nao_confere");
    return { token, id: idLogin, user };
  } catch (e) { return traduzir(e); }
}

/** reservar -> marcar. Se o resultado for incerto, reconcilia pelas marcações ativas (id_externo); se não achar, INCERTO (nunca marca de novo sozinho). */
async function marcarNoKlingo(c: Ctx, sessao: string, corpo: Record<string, unknown>, remarcacao: string | null, idExterno: string): Promise<{ voucher: Voucher } | R> {
  let reserva: string | null = null;
  try {
    const r = await c.api.chamar<{ id?: number | string }>("POST", "/agenda/reservar", { sessao, corpo });
    reserva = r?.id !== undefined && r?.id !== null ? String(r.id) : null;
  } catch (e) { return traduzir(e); }
  const soltar = async () => { if (reserva) await c.api.chamar("DELETE", "/agenda/reservar", { sessao, corpo: { id: Number(reserva) } }).catch(() => {}); };
  const reconciliar = async (): Promise<{ voucher: Voucher } | null> => {
    try { const a = (await vouchersAtivos(c, sessao)).map(resumoVoucher).find((v) => v.idExterno === idExterno); if (a?.id) return { voucher: a }; } catch { /* segue incerto */ }
    return null;
  };
  try {
    const v = await c.api.chamar<Record<string, unknown>>("POST", "/agenda/horario", { sessao, corpo: { ...corpo, ...(remarcacao ? { remarcacao: Number(remarcacao) } : {}) }, timeoutMs: 25_000 });
    const voucher = resumoVoucher((v as { voucher?: Record<string, unknown> })?.voucher ?? v);
    if (!voucher.id) return (await reconciliar()) ?? nega("incerto", {}, 502);
    return { voucher };
  } catch (e) {
    if (e instanceof KlingoErro && e.detalhe) console.error("klingo_recusa_texto", e.status, e.caminho, idExterno.endsWith("-b") ? "2o_horario" : "1o_horario", semNomes(e.detalhe, c.nomes));
    if (e instanceof KlingoErro && e.tipo === "horario_ocupado") { await soltar(); return nega("horario_ocupado"); }
    if (e instanceof KlingoErro && !e.incerto) { await soltar(); return traduzir(e); }
    return (await reconciliar()) ?? nega("incerto", {}, 502);
  }
}

/** Cancela um voucher que JÁ foi conferido como sendo da sessão. */
async function cancelarNoKlingo(c: Ctx, sessao: string, voucher: string): Promise<R> {
  try { await c.api.chamar("DELETE", "/voucher", { sessao, corpo: { id: voucher } }); } catch (e) {
    if (e instanceof KlingoErro && e.tipo === "ja_cancelado") return ok({ cancelado: voucher, ja_estava: true });
    if (e instanceof KlingoErro && e.incerto) {   // o Klingo pode ter cancelado: confere pela lista
      try { if (!(await vouchersAtivos(c, sessao)).some((x) => String(x.id) === voucher)) return ok({ cancelado: voucher, reconciliado: true }); } catch { /* continua incerto */ }
      return nega("incerto", {}, 502);
    }
    return traduzir(e);
  }
  return ok({ cancelado: voucher });
}

/** Segundo bloco de uma primeira consulta (voucher2): cancela junto com o primeiro. Sem voucher2, ou já cancelado no Klingo, não há o que fazer. */
async function cancelarSegundo(c: Ctx, sessao: string, real: Record<string, unknown> | null, meus: Voucher[]): Promise<R> {
  const v2 = real?.voucher2 ? String(real.voucher2) : null;
  if (!v2 || !meus.some((v) => v.id === v2)) return ok({});
  return await cancelarNoKlingo(c, sessao, v2);
}

async function gravar(c: Ctx, dados: Record<string, unknown>) {
  const { error } = await c.sb.rpc("pre_marcacao_real_gravar", { p: dados });
  return !error;
}

/** Consulta -> especialidade (CBOS) liberada para a API. Além das liberadas no cadastro (klingo_especialidade, compartilhado com o chat do WhatsApp),
 *  vale a lista só da pré-marcação (config pre_marcacao_consultas_extra = {"id da consulta": "CBOS"}), que não mexe no chat. */
async function especialidadeLiberada(c: Ctx, consulta: number): Promise<{ cbos: string } | null> {
  const { data: esps } = await c.sb.from("klingo_especialidade").select("cbos, procedimentos").eq("liberada_api", true);
  const esp = ((esps ?? []) as Array<{ cbos: string; procedimentos: number[] }>).find((e) => Array.isArray(e.procedimentos) && e.procedimentos.includes(consulta));
  if (esp) return esp;
  const { data: cf } = await c.sb.from("config").select("valor").eq("chave", "pre_marcacao_consultas_extra").maybeSingle();
  try {
    const m = JSON.parse(String((cf as { valor?: string } | null)?.valor ?? "{}")) as Record<string, unknown>;
    const cbos = String(m[String(consulta)] ?? "").trim();
    return /^\d{4,8}$/.test(cbos) ? { cbos } : null;
  } catch { return null; }
}
/** O bloco logo depois do horário escolhido (mesma médica, unidade e dia), a no máximo 30 min de distância. Sem ele, não é "2 blocos seguidos". */
function proximoBloco(lista: Horario[], h: Horario): Horario | undefined {
  const min = (x: string) => { const [a, b] = x.split(":").map(Number); return a * 60 + b; };
  const un = (x: Horario) => norm(x.unidade?.nome ?? x.unidade?.sigla);
  return lista
    .filter((x) => x.data === h.data && String(x.profissional?.id ?? "") === String(h.profissional?.id ?? "") && un(x) === un(h) && min(x.hora) > min(h.hora) && min(x.hora) - min(h.hora) <= 30)
    .sort((a, b) => min(a.hora) - min(b.hora))[0];
}

// ----------------------------------------------------------------------------------------------------------------------------- paciente
type Idt = { titular_id: string; filho_id: string | null; nome: string; nascimento: string; cpf: string; sexo?: string | null; mae?: string | null; telefone?: string | null; email?: string | null; cpf_compartilhado?: boolean; repetido_com?: string | null };
async function identidade(c: Ctx, b: Record<string, unknown>): Promise<{ idt: Idt; cpf: string; nasc: string } | R> {
  const token = curto(b.token, 200, 8), pessoa = b.pessoa === undefined || b.pessoa === null || b.pessoa === "" ? "eu" : curto(b.pessoa, 40);
  if (!token) return invalido("token");
  if (!pessoa) return invalido("pessoa");
  const { data, error } = await c.sb.rpc("pre_marcacao_identidade", { p_token: token, p_pessoa: pessoa });
  if (error || !data || typeof data !== "object") return nega("erro", {}, 500);
  const d = data as Record<string, unknown>;
  if (d.ok !== true) { const e = String(d.erro ?? ""); return nega(e === "bloqueado" ? "bloqueado" : e === "indisponivel" ? "desligado" : "sessao", {}, e === "bloqueado" || e === "sessao" ? 401 : 200); }
  const cpf = cpfValido(d.cpf), nasc = dataIso(d.nascimento);
  if (!cpf) return nega("sem_cpf");
  if (!nasc) return nega("nao_confere");
  return { idt: d as unknown as Idt, cpf, nasc };
}

async function passar(c: Ctx, ip: string, acao: string, cpf: string | null): Promise<R | null> {
  try {
    const { data, error } = await c.sb.rpc("klingo_agendamento_passar", { p_ip: ip, p_acao: acao, p_cpf: cpf });
    if (error || !data || typeof data !== "object") return nega("erro", {}, 503);   // na dúvida, NÃO libera
    const d = data as { ok?: boolean; motivo?: string; id?: number };
    if (d.ok !== true) { const desligado = d.motivo === "desligado" || d.motivo === "escrita_desligada"; return nega(desligado ? "desligado" : "limite_servidor", {}, desligado ? 503 : 429); }
    c.evento = d.id;
    return null;
  } catch { return nega("erro", {}, 503); }
}

// ----------------------------------------------------------------------------------------------------------------------------- paciente NOVO (sem cadastro no Klingo)
const MAX_PRE_DIA = 40;   // teto diário de pré-cadastros novos, o mesmo da página pública (conta junto)
const OPERACAO_PAGINA = "00000000-0000-4000-8000-0000000a9e11";
const hojeBahia = () => new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);

/** Cria o PRÉ-CADASTRO no Klingo e abre a sessão dele. A API do Klingo aceita registrar o mesmo CPF duas vezes: por isso a marca por CPF (índice único) vem ANTES. Resposta perdida: a marca fica e nunca se registra de novo. */
async function cadastrarNovo(c: Ctx, idt: Idt, cpf: string, nasc: string): Promise<Sessao | R> {
  if (idt.cpf_compartilhado) return nega("sem_cpf_proprio");   // criança com o CPF do responsável: criar repetiria o CPF dele no Klingo
  const sexo = String(idt.sexo ?? "").toUpperCase();
  if (sexo !== "M" && sexo !== "F") return nega("precisa_dados_cadastro", { faltam: ["sexo", "mae"] });
  const nome = curto(idt.nome, 100, 5);
  if (!nome || !/^\S+\s+\S+/.test(nome) || /[<>{}\\]/.test(nome) || nasc > hojeBahia() || nasc < "1900-01-01") return nega("dados_cadastro_invalidos");
  const celular = String(idt.telefone ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  if (!/^\d{10,11}$/.test(celular)) return nega("sem_celular");
  const email = idt.email && String(idt.email).length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(idt.email)) ? String(idt.email) : "";
  const mae = idt.mae && curto(idt.mae, 100, 3) && !/[<>{}\\]/.test(String(idt.mae)) ? String(idt.mae).trim() : "";

  const desde = new Date(Date.now() - 86_400_000).toISOString();
  const { count } = await c.sb.from("klingo_identidade").select("id", { count: "exact", head: true }).eq("tipo", "pre").or(`criado_pela_operacao.is.null,criado_pela_operacao.eq.${OPERACAO_PAGINA}`).gte("conferido_em", desde);
  if ((count ?? 0) >= MAX_PRE_DIA) return nega("limite_diario");

  const { data: chave } = await c.sb.rpc("klingo_hash", { p_texto: `${cpf}|${nasc}` }), { data: cpfHash } = await c.sb.rpc("klingo_hash", { p_texto: cpf });
  if (typeof chave !== "string" || typeof cpfHash !== "string") return nega("erro", {}, 500);
  const { error: eMarca } = await c.sb.from("klingo_identidade").insert({ chave, cpf_hash: cpfHash, tipo: "pre", klingo_id: null, situacao: "pre_cadastro" });
  if (eMarca) {
    if ((eMarca as { code?: string }).code !== "23505") return nega("erro", {}, 500);
    const { data: ex } = await c.sb.from("klingo_identidade").select("chave").eq("cpf_hash", cpfHash).eq("tipo", "pre").limit(1).maybeSingle();
    if (ex) return nega((ex as { chave?: string }).chave === chave ? "cadastro_em_andamento" : "cadastro_recusado");   // outro nascimento para o mesmo CPF: nunca cria um segundo
    // Sem marca de pré-cadastro: a chave já existe por causa da conferência ("nao_encontrado": o Klingo não achou esta pessoa, sem id e sem tipo).
    // Essa linha é só um registro de consulta; a pessoa continua sem cadastro. Assume a linha como a marca (só se ainda estiver assim: "divergente" fica com a equipe).
    const { data: tomada, error: eTomar } = await c.sb.from("klingo_identidade").update({ tipo: "pre", situacao: "pre_cadastro", conferido_em: new Date().toISOString() })
      .eq("chave", chave).eq("situacao", "nao_encontrado").is("tipo", null).is("klingo_id", null).select("chave");
    if (eTomar || !Array.isArray(tomada) || tomada.length !== 1) return nega("cadastro_recusado");
  }
  let novoId: string;
  try {
    novoId = (await c.api.registrar({ nome, sexo, nascimento: nasc, cpf, celular, ...(email ? { email } : {}), ...(mae ? { mae } : {}) })).id;
  } catch (e) {
    if (e instanceof KlingoErro && e.incerto) return nega("cadastro_incerto");   // pode ter criado: a marca FICA e a equipe confere
    await c.sb.from("klingo_identidade").delete().eq("chave", chave).eq("tipo", "pre").is("klingo_id", null);   // o Klingo recusou: solta a marca
    return nega("cadastro_recusado");
  }
  const { error: eGrava } = await c.sb.rpc("klingo_pre_gravar", { p_op: OPERACAO_PAGINA, p_cpf: cpf, p_nasc: nasc, p_klingo_id: novoId });
  if (eGrava) return nega("cadastro_incerto");   // criado no Klingo, mas o id não foi guardado: a marca fica para a equipe acertar
  try {
    const { token, user } = await c.api.login(novoId);
    if (String(user.id ?? "") !== novoId || dataIso(user.nascimento) !== nasc || user.id_paciente) return nega("sessao_nao_confere");
    return { token, id: novoId, user };
  } catch (e) { return traduzir(e); }   // o cadastro já existe (a próxima tentativa o acha pela marca)
}

/** Guarda o sexo e o nome da mãe no cadastro do acesso rápido (uma vez; depois não pergunta de novo). */
async function salvarDados(c: Ctx, b: Record<string, unknown>, ip: string): Promise<R> {
  const token = curto(b.token, 200, 8), pessoa = b.pessoa === undefined || b.pessoa === null || b.pessoa === "" ? "eu" : curto(b.pessoa, 40);
  const sexo = String(b.sexo ?? "").toUpperCase(), mae = String(b.mae ?? "").trim();
  if (!token) return invalido("token"); if (!pessoa) return invalido("pessoa");
  if (sexo !== "M" && sexo !== "F") return invalido("sexo");
  if (mae && (mae.length < 3 || mae.length > 100 || /[<>{}\\\u0000-\u001f]/.test(mae))) return invalido("mae");
  const bloq = await passar(c, ip, "salvar_dados", null); if (bloq) return bloq;
  const { data, error } = await c.sb.rpc("pre_marcacao_dados_salvar", { p_token: token, p_pessoa: pessoa, p_sexo: sexo, p_mae: mae });
  if (error || !data || typeof data !== "object") return nega("erro", {}, 500);
  const d = data as { ok?: boolean; erro?: string };
  if (d.ok === true) return ok({});
  if (d.erro === "bloqueado") return nega("bloqueado", {}, 401);
  if (d.erro === "sexo" || d.erro === "mae") return invalido(d.erro);
  return nega(d.erro === "pessoa" ? "pessoa_diferente" : "sessao", {}, d.erro === "pessoa" ? 200 : 401);
}

async function realDe(c: Ctx, protocolo: string, chave: string) {
  const { data } = await c.sb.from("pre_marcacao_real").select("*").eq("protocolo", protocolo).eq("chave_cliente", chave).maybeSingle();
  return data as Record<string, unknown> | null;
}

async function marcarOuRemarcar(c: Ctx, b: Record<string, unknown>, ip: string, remarcar: boolean): Promise<R> {
  if (c.modo.teste !== false) return nega("ambiente_teste");
  const protocolo = protocoloDe(b.protocolo), chave = chaveDe(b.chave), consulta = inteiro(b.consulta), pagador = curto(b.pagador, 80), slot = slotDe(b.slot);
  if (!protocolo) return invalido("protocolo"); if (!chave) return invalido("chave"); if (!consulta) return invalido("consulta"); if (!pagador) return invalido("pagador"); if (!slot) return invalido("slot");
  const quando = quandoMs(slot.data, slot.hora);
  if (quando < Date.now() + c.modo.antecedencia_horas * 3_600_000) return nega("antecedencia");

  const i = await identidade(c, b); if (ehR(i)) return i;
  const { idt, cpf, nasc } = i;
  c.nomes = [String(idt.nome ?? ""), String(idt.mae ?? "")];
  if (!remarcar && idt.repetido_com) return nega("cpf_repetido", { com: String(idt.repetido_com) });   // o mesmo CPF em duas pessoas do cadastro: o Klingo devolveria o cadastro errado; a pessoa atualiza o CPF antes
  const bloq = await passar(c, ip, remarcar ? "remarcar" : "marcar", cpf); if (bloq) return bloq;

  const real = await realDe(c, protocolo, chave);
  if (real && (String(real.titular_id ?? "") !== String(idt.titular_id ?? "") || String(real.filho_id ?? "") !== String(idt.filho_id ?? ""))) return nega("pessoa_diferente");
  if (remarcar) {
    if (!real || real.estado !== "marcado") return nega("voucher_nao_encontrado");
    if (Number(real.remarcacoes ?? 0) >= c.modo.max_remarcacoes) return nega("limite_remarcacoes");
  }

  // consulta -> especialidade liberada na API (as demais são só da equipe)
  const esp = await especialidadeLiberada(c, consulta);
  if (!esp) return nega("fora_do_escopo");
  if (remarcar && real?.voucher2) return nega("remarcar_dupla");   // primeira consulta de 2 blocos: para mudar, cancela e marca de novo
  const { data: ativo } = await c.sb.rpc("convenio_ativo", { p_operadora: pagador });
  if (ativo === false) return nega("convenio_inativo");

  // quem é no Klingo: já cadastrado (sessão) ou NOVO (sem cadastro: só vira cadastro depois de tudo conferido, logo abaixo)
  let s: Sessao | null = null, novo = false;
  const s0 = await abrirSessao(c, cpf, nasc);
  if (ehR(s0)) {
    if (s0.corpo.motivo === "nao_confere" && idt.cpf_compartilhado) return nega("sem_cpf_proprio");   // o Klingo devolveu o cadastro do responsável
    if (remarcar || s0.corpo.motivo !== "sem_cadastro_klingo") return s0;
    if (idt.cpf_compartilhado) return nega("sem_cpf_proprio");
    novo = true;
  } else s = s0;
  const { data: pl } = await c.sb.rpc("klingo_plano_resolver", { p_operadora: pagador, p_plano_cadastro: Number((s?.user.plano as Record<string, unknown> | undefined)?.id) || null });
  const plano = Number((pl as { plano_id?: number | null } | null)?.plano_id) || null;
  if (!plano) return nega("plano_nao_resolvido");

  // o horário ainda existe? (a chave do horário e o procedimento vêm do Klingo, nunca do navegador)
  let lista: Horario[];
  const consultaHorarios = (comSessao: boolean) => c.api.horarios({ especialidade: esp.cbos, plano, inicio: slot.data, fim: slot.data, ...(!(comSessao && s) && idt.sexo ? { sexo: String(idt.sexo).toUpperCase(), nascimento: nasc } : {}) }, comSessao ? s?.token : undefined);
  try {
    try { lista = await consultaHorarios(true); }
    catch (e) {   // o Klingo recusa (403) a consulta de horários com a sessão de alguns pacientes (ex.: remarcação); a mesma consulta sem sessão funciona (é a da tela). O horário continua sendo reservado/marcado COM a sessão.
      if (s && e instanceof KlingoErro && e.status === 403 && e.tipo === "outro") lista = await consultaHorarios(false); else throw e;
    }
  } catch (e) { return traduzir(e); }
  const cand = lista.filter((h) => h.data === slot.data && h.hora === slot.hora && String(h.profissional?.id ?? "") === slot.profissionalId);
  const h = cand.length > 1 ? (cand.find((x) => norm(x.unidade?.nome ?? x.unidade?.sigla) === norm(slot.unidade)) ?? cand[0]) : cand[0];
  if (!h) return nega("horario_ocupado");

  // marcações ativas do paciente: entram na regra do retorno recente (consulta já marcada e ainda não feita conta) e na conferência de repetição
  let ativos: Array<Record<string, unknown>> = [];
  if (s) { try { ativos = await vouchersAtivos(c, s.token); } catch (e) { return traduzir(e); } }
  const meus = ativos.map(resumoVoucher).map(dia10);

  let blocos = 1, primeiraVez = false, avisoRetorno: string | null = null;
  if (!remarcar) {   // regras da clínica (primeira consulta; retorno recente): na dúvida, a equipe decide. Vêm ANTES de criar qualquer cadastro novo.
    const agendadas = meus.filter((v) => v.id).map((v) => ({ data: v.data, hora: v.hora, procedimento: v.procedimento, profissional: v.profissional }));
    const { data: rg, error: eRg } = await c.sb.rpc("pre_marcacao_regras", { p_cpf: cpf, p_nasc: nasc, p_proc: consulta, p_medico: h.profissional?.nome ?? "", p_data: slot.data, p_agendadas: agendadas });   // "retorno recente" conta da última consulta (feita OU já marcada) até a DATA ESCOLHIDA
    if (eRg) return nega("erro", {}, 500);
    const r0 = (rg ?? {}) as { bloqueia?: boolean; motivo?: string; primeira?: boolean; blocos?: number; ultimo?: string; liberada_a_partir?: string; liberada_ate?: string | null; origem?: string; limite?: number; lotados?: unknown };
    // toque repetido (resposta perdida): este mesmo pedido já está marcado nesse horário e conta no limite; não pode ser barrado pela própria vaga
    const ehRepeticao = meus.some((v) => !!v.idExterno?.startsWith(`premarc-${protocolo}`) && !v.idExterno?.endsWith("-b") && v.data === slot.data && String(v.hora ?? "").slice(0, 5) === slot.hora);
    // limite de primeiras consultas da médica (por dia ou por turno): o horário escolhido está na lista de lotados? (toque repetido: a vaga é do próprio pedido, não barra)
    const lot = listaLotados(r0.lotados);
    if (!r0.bloqueia && r0.primeira && !ehRepeticao && horarioLotado(lot, slot.data, slot.hora)) return nega("primeira_lotada", { dia: slot.data });   // volta a escolher outro horário
    if (r0.bloqueia) {
      const regra = r0.motivo ?? "";
      const extra = regra === "retorno_recente" ? { ultimo: r0.ultimo ?? null, a_partir_de: r0.liberada_a_partir ?? null, ate: r0.liberada_ate ?? null, origem: r0.origem ?? null, limite: r0.limite ?? null } : {};
      return nega("regra_clinica", { regra, ...extra, ...(MSG_REGRA[regra] ? { mensagem: MSG_REGRA[regra] } : {}) });   // o aviso diz POR QUE vai para a equipe
    }
    // restrições da médica (idade, convênio, antecedência, limite por convênio): não cumpriu -> pré-marcação com aviso (equipe); limite do dia lotado -> escolhe outro dia
    const rs = await restricoes(c, cpf, nasc, h.profissional?.nome ?? "", pagador, slot.data, !!r0.primeira);
    if (rs.bloqueia) {
      if (rs.motivo === "convenio_lotado") { if (!ehRepeticao) return nega("convenio_lotado", { dia: slot.data }); }
      else return nega("regra_clinica", { regra: rs.motivo ?? "", mensagem: textoRestricao(rs) });
    }
    if (rs.aviso) avisoRetorno = textoAviso(rs.aviso) || null;
    primeiraVez = !!r0.primeira;   // vai no registro: conta no limite por dia/turno mesmo ocupando 1 bloco só
    if (Number(r0.blocos) >= 2) blocos = 2;   // a regra da médica manda esta consulta ocupar 2 horários (primeira consulta, ou a consulta que ocupa 2 sempre): precisa de 2 blocos seguidos (a regra pode mandar 1)
  }
  // paciente sem prontuário (novo ou só com pré-cadastro, id sem "P"): o Klingo recusa o 2º horário. Nem tenta marcar nem cria cadastro.
  if (blocos === 2 && (novo || !/^P\d+$/.test(String(s?.id ?? "")))) return nega("regra_clinica", { regra: "paciente_novo_2_horarios", mensagem: MSG_DOIS.paciente_novo });
  let h2: Horario | undefined;
  if (blocos === 2) {
    h2 = proximoBloco(lista, h);
    if (!h2) return nega("sem_segundo_bloco");   // o horário seguinte já não está livre: o paciente escolhe outro
  }

  if (novo) {   // tudo conferido: agora (e só agora) cria o pré-cadastro no Klingo
    const n = await cadastrarNovo(c, idt, cpf, nasc); if (ehR(n)) return n;
    s = n;
  }
  if (!s) return nega("erro", {}, 500);
  // já marcado por este mesmo pedido (resposta perdida, toque repetido): devolve o que já existe, sem marcar de novo
  const doPedido = (v: Voucher) => !!v.idExterno?.startsWith(`premarc-${protocolo}`);
  const jaDoPedido = meus.find((v) => doPedido(v) && !v.idExterno?.endsWith("-b") && v.data === slot.data && String(v.hora ?? "") === slot.hora);
  if (jaDoPedido?.id) {
    const seg = h2 ? meus.find((v) => doPedido(v) && v.idExterno === `${jaDoPedido.idExterno}-b` && v.data === slot.data && String(v.hora ?? "") === h2!.hora) : null;
    if (!h2 || seg?.id) {
      await gravar(c, { protocolo, chave, estado: "marcado", ...(primeiraVez ? { primeira: true } : {}), titular_id: idt.titular_id, filho_id: idt.filho_id, voucher: jaDoPedido.id, id_externo: jaDoPedido.idExterno, ...(seg?.id ? { voucher2: seg.id, id_externo2: seg.idExterno, hora2: seg.hora } : {}), consulta, plano, pagador, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", profissional_id: slot.profissionalId, unidade: h.unidade?.nome ?? "", remarcacoes: Number(real?.remarcacoes ?? 0) });
      return ok({ voucher: jaDoPedido.id, data: slot.data, hora: slot.hora, ...(seg?.id ? { hora2: seg.hora } : {}), profissional: h.profissional?.nome ?? "", unidade: h.unidade?.nome ?? "", repetido: true });
    }
    // só o 1º bloco ficou marcado (queda no meio): desfaz para refazer o par inteiro, nunca fica meio horário
    const d = await cancelarNoKlingo(c, s.token, jaDoPedido.id);
    if (d.corpo.ok !== true) return d;
  }
  if (meus.some((v) => !doPedido(v) && v.data === slot.data && String(v.hora ?? "").slice(0, 5) === slot.hora && v.id !== (real?.voucher as string | undefined))) return nega("ja_tem_marcacao_horario");

  let antigo: string | null = null;
  if (remarcar) {
    const v0 = meus.find((v) => v.id === String(real?.voucher));
    if (!v0) return nega("voucher_nao_encontrado");
    if (v0.data && v0.hora && quandoMs(v0.data, String(v0.hora).slice(0, 5)) < Date.now() + c.modo.cancelamento_horas * 3_600_000) return nega("prazo_cancelamento");
    antigo = String(v0.id);
  }
  const n = Number(real?.remarcacoes ?? 0) + (remarcar ? 1 : 0);
  const idExterno = remarcar ? `premarc-${protocolo}-r${n}` : `premarc-${protocolo}`;
  const corpo = { id: h.id, procedimento: h.procedimento ?? String(consulta), plano, email: false, id_externo: idExterno, obs: remarcar ? "Remarcado pela pré-marcação (site)" : "Marcado pela pré-marcação (site)" };
  const r = await marcarNoKlingo(c, s.token, corpo, antigo, idExterno);
  if (ehR(r)) return r;
  let seg: Voucher | null = null;
  if (h2) {   // 2º bloco (mesma médica/unidade/dia). Se falhar, o 1º é cancelado: nunca fica meio horário marcado.
    const idExterno2 = `${idExterno}-b`;
    const r2 = await marcarNoKlingo(c, s.token, { ...corpo, id: h2.id, procedimento: h2.procedimento ?? corpo.procedimento, id_externo: idExterno2 }, null, idExterno2);
    if (ehR(r2)) {
      const d = await cancelarNoKlingo(c, s.token, String(r.voucher.id));
      if (d.corpo.ok !== true) {   // não deu para desfazer agora: grava o 1º como marcado (com aviso) para a equipe ver e resolver
        await gravar(c, { protocolo, chave, estado: "marcado", ...(primeiraVez ? { primeira: true } : {}), titular_id: idt.titular_id, filho_id: idt.filho_id, voucher: r.voucher.id, id_externo: idExterno, consulta, plano, pagador, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", profissional_id: slot.profissionalId, unidade: h.unidade?.nome ?? "", remarcacoes: n, texto: "ATENÇÃO: só o 1º bloco da primeira consulta foi marcado e não deu para desfazer; a equipe precisa cancelar ou completar." });
        return nega("incerto", { meio_horario: true }, 502);
      }
      if (r2.corpo.motivo === "incerto") return r2;
      // ocupado de verdade: escolhe outro horário. Qualquer outra recusa: repetir não adianta, vai para a equipe.
      return r2.corpo.motivo === "horario_ocupado" ? nega("horario_ocupado", { meio_horario_desfeito: true }) : nega("regra_clinica", { regra: "segundo_horario_recusado", mensagem: MSG_DOIS.segundo_recusado, meio_horario_desfeito: true });
    }
    seg = r2.voucher;
  }
  const gravou = await gravar(c, { protocolo, chave, estado: "marcado", ...(primeiraVez ? { primeira: true } : {}), titular_id: idt.titular_id, filho_id: idt.filho_id, voucher: r.voucher.id, id_externo: idExterno, ...(seg ? { voucher2: seg.id, id_externo2: `${idExterno}-b`, hora2: h2!.hora } : {}), consulta, plano, pagador, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", profissional_id: slot.profissionalId, unidade: h.unidade?.nome ?? "", remarcacoes: n, texto: (remarcar ? "Remarcado no Klingo pelo paciente." : seg ? (primeiraVez ? "Primeira consulta marcada no Klingo pelo paciente (2 blocos seguidos)." : "Consulta marcada no Klingo pelo paciente (2 blocos seguidos).") : novo ? "Marcado no Klingo pelo paciente (primeira vez: pré-cadastro criado)." : "Marcado no Klingo pelo paciente.") + (avisoRetorno ? ` AVISO AO PACIENTE: ${avisoRetorno}` : "") });
  return ok({ voucher: r.voucher.id, data: slot.data, hora: slot.hora, ...(seg ? { hora2: h2!.hora, voucher2: seg.id, primeira_consulta: primeiraVez } : {}), profissional: h.profissional?.nome ?? "", unidade: h.unidade?.nome ?? "", remarcacoes: n, ...(novo ? { primeira_vez: true } : {}), ...(avisoRetorno ? { aviso_retorno: avisoRetorno } : {}), ...(gravou ? {} : { aviso: "registro_pendente" }) });
}

async function cancelarPaciente(c: Ctx, b: Record<string, unknown>, ip: string): Promise<R> {
  const protocolo = protocoloDe(b.protocolo), chave = chaveDe(b.chave);
  if (!protocolo) return invalido("protocolo"); if (!chave) return invalido("chave");
  const i = await identidade(c, b); if (ehR(i)) return i;
  const { idt, cpf, nasc } = i;
  const bloq = await passar(c, ip, "cancelar", cpf); if (bloq) return bloq;
  const real = await realDe(c, protocolo, chave);
  if (real && (String(real.titular_id ?? "") !== String(idt.titular_id ?? "") || String(real.filho_id ?? "") !== String(idt.filho_id ?? ""))) return nega("pessoa_diferente");
  if (real?.estado === "cancelado") return ok({ cancelado: real.voucher, ja_estava: true });
  const s = await abrirSessao(c, cpf, nasc); if (ehR(s)) return s;
  let meus: Voucher[];
  try { meus = (await vouchersAtivos(c, s.token)).map(resumoVoucher).map(dia10); } catch (e) { return traduzir(e); }
  // o voucher é o que o SERVIDOR guardou (ou, na falta, o que leva o id do pedido); nunca um número vindo do navegador
  const alvo = real?.voucher ? meus.find((v) => v.id === String(real.voucher)) : meus.find((v) => v.idExterno?.startsWith(`premarc-${protocolo}`));
  if (!alvo?.id && real?.voucher && real.estado === "marcado") {   // já não está ativa no Klingo (cancelada lá, ex.: pela recepção): só acerta o nosso registro, como faz o cancelamento da equipe
    await gravar(c, { modo: "estado", protocolo, chave, estado: "cancelado", texto: "Marcação já não estava ativa no Klingo (cancelada lá); registro acertado." });
    return ok({ cancelado: real.voucher, ja_estava: true });
  }
  if (!alvo?.id) return nega("voucher_nao_encontrado");
  if (alvo.data && alvo.hora && quandoMs(alvo.data, String(alvo.hora).slice(0, 5)) < Date.now() + c.modo.cancelamento_horas * 3_600_000) return nega("prazo_cancelamento");
  const r = await cancelarNoKlingo(c, s.token, alvo.id);
  if (r.corpo.ok !== true) return r;
  const r2 = await cancelarSegundo(c, s.token, real, meus);   // primeira consulta de 2 blocos: o 2º bloco sai junto
  if (r2.corpo.ok !== true) return nega("incerto", { meio_horario: true }, 502);
  await gravar(c, { modo: "estado", protocolo, chave, estado: "cancelado", texto: "Cancelado no Klingo pelo paciente." });
  return r;
}

/** Conferência periódica (só leitura no Klingo): as marcações reais ativas desta pessoa que a recepção cancelou direto no Klingo são acertadas aqui.
 *  Uma única consulta à lista de vouchers ativos; não usa tentativa de escrita (não gasta o limite do cancelamento), mas passa pela cota global do Klingo. */
async function conferirPaciente(c: Ctx, b: Record<string, unknown>): Promise<R> {
  const i = await identidade(c, b); if (ehR(i)) return i;
  const { idt, cpf, nasc } = i;
  const { data } = await c.sb.from("pre_marcacao_real").select("protocolo, chave_cliente, voucher, filho_id, data").eq("titular_id", idt.titular_id).eq("estado", "marcado");
  const hoje = hojeBahia();
  const minhas = ((data ?? []) as Array<Record<string, unknown>>).filter((r) => String(r.filho_id ?? "") === String(idt.filho_id ?? "") && !!r.voucher && String(r.data ?? "") >= hoje);
  if (!minhas.length) return ok({ conferidas: 0, canceladas: [] });
  const s = await abrirSessao(c, cpf, nasc); if (ehR(s)) return s;
  let ativos: Set<string>;
  try { ativos = new Set((await vouchersAtivos(c, s.token)).map((v) => String(v.id))); } catch (e) { return traduzir(e); }
  const canceladas: string[] = [];
  for (const r of minhas) {
    if (ativos.has(String(r.voucher))) continue;
    if (await gravar(c, { modo: "estado", protocolo: String(r.protocolo), chave: String(r.chave_cliente), estado: "cancelado", texto: "Marcação cancelada no Klingo (pela clínica); registro acertado na conferência automática." })) canceladas.push(String(r.protocolo));
  }
  return ok({ conferidas: minhas.length, canceladas });
}

// Primeira trava (logo depois de escolher a médica): só pergunta ao banco se a regra "primeira consulta" vai mandar o pedido para a equipe. Não marca nada e não chama o Klingo.
async function checarMedico(c: Ctx, b: Record<string, unknown>): Promise<R> {
  const medico = curto(b.medico, 120), consulta = inteiro(b.consulta);
  if (!medico || !consulta) return invalido("medico");
  const i = await identidade(c, b);
  if (ehR(i)) return ok({ verificado: false });   // sem CPF/cadastro: a conferência final decide
  const { cpf, nasc } = i;
  const dataEsc = dataIso(b.data);   // dia que o paciente está olhando (opcional): o retorno recente conta até ele
  const pagadorEsc = curto(b.pagador, 80);   // convênio escolhido (opcional): as restrições de convênio da médica só valem com ele
  const { data, error } = await c.sb.rpc("pre_marcacao_regras", { p_cpf: cpf, p_nasc: nasc, p_proc: consulta, p_medico: medico, p_data: dataEsc ?? null, p_agendadas: null });
  if (error) return ok({ verificado: false });
  const rg = data as { bloqueia?: boolean; motivo?: string; dias?: number; primeira?: boolean; blocos?: number; ultimo?: string; liberada_a_partir?: string; lotados?: unknown } | null;
  const lotados = listaLotados(rg?.lotados);   // dias (AAAA-MM-DD) ou dia/turno (AAAA-MM-DD/M, /T) em que a médica já atingiu o limite de primeiras consultas
  // restrições da médica (idade, convênio, só particular...): não cumpriu -> o pedido vai para a pré-marcação já aqui; o retorno da Dra. Ludmila só traz o aviso do valor
  let extra: Record<string, unknown> = {};
  if (!(rg?.bloqueia && rg.motivo === "primeira_consulta")) {
    const rs = await restricoes(c, cpf, nasc, medico, pagadorEsc, dataEsc ?? null, !!rg?.primeira);
    if (rs.bloqueia && rs.motivo !== "convenio_lotado") return ok({ verificado: true, liberado: false, regra: rs.motivo ?? "", mensagem: textoRestricao(rs, true) });
    if (rs.aviso) { const t = textoAviso(rs.aviso); if (t) extra = { aviso: t }; }
  }
  if (rg?.bloqueia && rg.motivo === "retorno_recente") return ok({ verificado: true, liberado: true, retorno_recente: true, ultimo: rg.ultimo ?? null, a_partir_de: rg.liberada_a_partir ?? null, ...extra, ...(rg.primeira ? { primeira: true, blocos: Number(rg.blocos) >= 2 ? 2 : 1, lotados } : {}) });   // não trava: a tela só mostra os dias a partir dessa data
  if (!rg?.bloqueia && rg?.primeira) return ok({ verificado: true, liberado: true, primeira: true, blocos: Number(rg.blocos) >= 2 ? 2 : 1, dias: Number(rg.dias ?? 365), lotados, ...extra });   // blocos 1 (ex.: Geanne) também devolve `lotados`: o limite por dia/turno vale com 1 bloco
  if (rg?.bloqueia && rg.motivo === "primeira_consulta") return ok({ verificado: true, liberado: false, regra: "primeira_consulta", dias: Number(rg.dias ?? 90), mensagem: MSG_REGRA.primeira_consulta.replace("atendimento recente", `atendimento nos últimos ${Number(rg.dias ?? 90)} dias`) });
  if (!rg?.bloqueia && Number(rg?.blocos) >= 2) return ok({ verificado: true, liberado: true, primeira: false, blocos: 2, lotados: [], ...extra });   // não é a primeira vez, mas esta consulta ocupa 2 horários (neuropediatra da Dra. Ludmila)
  return ok({ verificado: true, liberado: !rg?.bloqueia, ...extra });
}

// ----------------------------------------------------------------------------------------------------------------------------- equipe
/** Login do painel + papel ativo (admin ou atendente). Devolve quem é, ou a resposta de recusa. */
async function equipeDe(c: Ctx, req: Request): Promise<{ uid: string; nome: string } | R> {
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt) return nega("sessao", {}, 401);
  const { data: u, error } = await c.sb.auth.getUser(jwt);
  const uid = u?.user?.id as string | undefined;
  if (error || !uid) return nega("sessao", {}, 401);
  const { data: ag } = await c.sb.from("agentes").select("nome, papel, ativo").eq("id", uid).maybeSingle();
  const a = ag as { nome?: string; papel?: string; ativo?: boolean } | null;
  if (!a || a.ativo !== true || (a.papel !== "admin" && a.papel !== "atendente")) return nega("sessao", {}, 403);
  return { uid, nome: a.nome ?? "equipe" };
}

/** A EQUIPE marca no Klingo, DE VERDADE, o horário escolhido no painel, para o paciente do pedido.
 *  Mesmas travas do paciente (cota, plano, horário ainda livre, sem marcação repetida), mas: a identidade vem do cadastro ligado ao pedido
 *  (telefone + nome, 1 só cadastro), NÃO cria cadastro novo no Klingo e NÃO aplica as regras "primeira consulta / retorno recente" (a equipe é quem decide).
 *  Qualquer falha devolve o motivo e NÃO marca nada; resultado incerto devolve "incerto" (a equipe confere no Klingo; nunca marca de novo sozinho). */
async function agendarEquipe(c: Ctx, req: Request, b: Record<string, unknown>): Promise<R> {
  if (c.modo.teste !== false) return nega("ambiente_teste");
  const eq = await equipeDe(c, req); if (ehR(eq)) return eq;
  const protocolo = protocoloDe(b.protocolo), consulta = inteiro(b.consulta), pagador = curto(b.pagador, 80), slot = slotDe(b.slot);
  if (!protocolo) return invalido("protocolo"); if (!consulta) return invalido("consulta"); if (!pagador) return invalido("pagador"); if (!slot) return invalido("slot");
  if (quandoMs(slot.data, slot.hora) < Date.now()) return nega("horario_passado");

  const { data: ped } = await c.sb.from("pre_marcacao").select("protocolo, chave_cliente, situacao").eq("protocolo", protocolo).maybeSingle();
  const p0 = ped as { chave_cliente?: string; situacao?: string } | null;
  if (!p0 || !chaveDe(p0.chave_cliente)) return nega("pedido_nao_encontrado");
  if (p0.situacao === "cancelado") return nega("pedido_cancelado");
  const chave = String(p0.chave_cliente);
  const { data: real } = await c.sb.from("pre_marcacao_real").select("*").eq("protocolo", protocolo).maybeSingle();
  const r0 = real as Record<string, unknown> | null;
  if (r0?.estado === "marcado") return nega("ja_marcado_klingo");   // já existe marcação ativa: cancele antes de marcar outra

  // quem é o paciente (CPF e nascimento vêm do cadastro, nunca do navegador)
  const { data: idRaw, error: eId } = await c.sb.rpc("pre_marcacao_identidade_pedido", { p_protocolo: protocolo });
  if (eId || !idRaw || typeof idRaw !== "object") return nega("erro", {}, 500);
  const idt = idRaw as Idt & { ok?: boolean; erro?: string };
  if (idt.ok !== true) return nega(idt.erro === "ambiguo" ? "paciente_ambiguo" : "paciente_nao_identificado");
  const cpf = cpfValido(idt.cpf), nasc = dataIso(idt.nascimento);
  if (!cpf) return nega("sem_cpf");
  if (!nasc) return nega("nao_confere");
  if (idt.repetido_com) return nega("cpf_repetido", { com: String(idt.repetido_com) });
  const bloq = await passar(c, `equipe:${eq.uid}`, "marcar", cpf); if (bloq) return bloq;

  const { data: esps } = await c.sb.from("klingo_especialidade").select("cbos, procedimentos").eq("liberada_api", true);
  const esp = ((esps ?? []) as Array<{ cbos: string; procedimentos: number[] }>).find((e) => Array.isArray(e.procedimentos) && e.procedimentos.includes(consulta));
  if (!esp) return nega("fora_do_escopo");
  const { data: ativo } = await c.sb.rpc("convenio_ativo", { p_operadora: pagador });
  if (ativo === false) return nega("convenio_inativo");

  const s = await abrirSessao(c, cpf, nasc);   // nunca cria cadastro: sem cadastro no Klingo, a equipe cadastra lá
  if (ehR(s)) return idt.cpf_compartilhado && s.corpo.motivo === "nao_confere" ? nega("sem_cpf_proprio") : s;
  const { data: pl } = await c.sb.rpc("klingo_plano_resolver", { p_operadora: pagador, p_plano_cadastro: Number((s.user.plano as Record<string, unknown> | undefined)?.id) || null });
  const plano = Number((pl as { plano_id?: number | null } | null)?.plano_id) || null;
  if (!plano) return nega("plano_nao_resolvido");

  let lista: Horario[];
  try {
    try { lista = await c.api.horarios({ especialidade: esp.cbos, plano, inicio: slot.data, fim: slot.data }, s.token); }
    catch (e) { if (e instanceof KlingoErro && e.status === 403 && e.tipo === "outro") lista = await c.api.horarios({ especialidade: esp.cbos, plano, inicio: slot.data, fim: slot.data, ...(idt.sexo ? { sexo: String(idt.sexo).toUpperCase(), nascimento: nasc } : {}) }); else throw e; }
  } catch (e) { return traduzir(e); }
  const cand = lista.filter((h) => h.data === slot.data && h.hora === slot.hora && String(h.profissional?.id ?? "") === slot.profissionalId);
  const h = cand.length > 1 ? (cand.find((x) => norm(x.unidade?.nome ?? x.unidade?.sigla) === norm(slot.unidade)) ?? cand[0]) : cand[0];
  if (!h) return nega("horario_ocupado");

  let ativos: Array<Record<string, unknown>>;
  try { ativos = await vouchersAtivos(c, s.token); } catch (e) { return traduzir(e); }
  const meus = ativos.map(resumoVoucher).map(dia10);
  const gravarMarcado = (voucher: string, idExterno: string, extra: Record<string, unknown> = {}) => gravar(c, { protocolo, chave, estado: "marcado", titular_id: idt.titular_id, filho_id: idt.filho_id, voucher, id_externo: idExterno, consulta, plano, pagador, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", profissional_id: slot.profissionalId, unidade: h.unidade?.nome ?? "", remarcacoes: Number(r0?.remarcacoes ?? 0), por: eq.nome, texto: `Marcado no Klingo pela equipe (${eq.nome}).`, ...extra });
  const resposta = (voucher: string, gravou: boolean, extra: Record<string, unknown> = {}) => ok({ voucher, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", unidade: h.unidade?.nome ?? "", ...extra, ...(gravou ? {} : { aviso: "registro_pendente" }) });
  const marcarDonoPedido = async () => { try { await c.sb.from("pre_marcacao").update({ atendido_por: eq.uid, atendido_em: new Date().toISOString(), agendado_por: eq.uid, agendado_em: new Date().toISOString() }).eq("protocolo", protocolo); } catch { /* o registro principal já foi gravado */ } };
  // este mesmo pedido já tem esta marcação ativa no Klingo (toque repetido, resposta perdida): só acerta o registro, sem marcar de novo
  const jaDoPedido = meus.find((v) => v.idExterno?.startsWith(`premarc-${protocolo}`) && v.data === slot.data && String(v.hora ?? "") === slot.hora);
  if (jaDoPedido?.id) { const g = await gravarMarcado(jaDoPedido.id, jaDoPedido.idExterno ?? `premarc-${protocolo}`); if (g) await marcarDonoPedido(); return resposta(jaDoPedido.id, g, { repetido: true }); }
  if (meus.some((v) => v.data === slot.data && String(v.hora ?? "").slice(0, 5) === slot.hora)) return nega("ja_tem_marcacao_horario");

  const idExterno = `premarc-${protocolo}-eq${Math.floor(Date.now() / 1000)}`;
  const m = await marcarNoKlingo(c, s.token, { id: h.id, procedimento: h.procedimento ?? String(consulta), plano, email: false, id_externo: idExterno, obs: `Marcado pelo painel da equipe (${eq.nome})` }, null, idExterno);
  if (ehR(m)) return m;
  const g = await gravarMarcado(m.voucher.id as string, idExterno);
  if (g) await marcarDonoPedido();
  return resposta(m.voucher.id as string, g);
}

async function cancelarEquipe(c: Ctx, req: Request, b: Record<string, unknown>): Promise<R> {
  const a = await equipeDe(c, req); if (ehR(a)) return a;
  const protocolo = protocoloDe(b.protocolo); if (!protocolo) return invalido("protocolo");
  const { data: real } = await c.sb.from("pre_marcacao_real").select("*").eq("protocolo", protocolo).maybeSingle();
  const r0 = real as Record<string, unknown> | null;
  if (!r0) return nega("voucher_nao_encontrado");
  if (r0.estado === "cancelado") return ok({ cancelado: r0.voucher, ja_estava: true });
  const { data: p } = await c.sb.rpc("pre_marcacao_identidade_ref", { p_titular: r0.titular_id, p_filho: r0.filho_id ?? null });
  const cpf = cpfValido((p as { cpf?: string } | null)?.cpf), nasc = dataIso((p as { nascimento?: string } | null)?.nascimento);
  if (!cpf || !nasc) return nega("sem_cpf");
  const bloq = await passar(c, `equipe:${a.uid}`, "cancelar", cpf); if (bloq) return bloq;
  const s = await abrirSessao(c, cpf, nasc); if (ehR(s)) return s;
  let meus: Voucher[];
  try { meus = (await vouchersAtivos(c, s.token)).map(resumoVoucher).map(dia10); } catch (e) { return traduzir(e); }
  if (!meus.some((v) => v.id === String(r0.voucher))) {   // já não está ativa no Klingo (cancelada lá): só acerta o nosso registro
    await gravar(c, { modo: "estado", protocolo, chave: r0.chave_cliente, estado: "cancelado", por: a.nome, texto: "Marcação já não estava ativa no Klingo; registro acertado pela equipe." });
    return ok({ cancelado: r0.voucher, ja_estava: true });
  }
  const r = await cancelarNoKlingo(c, s.token, String(r0.voucher));
  if (r.corpo.ok !== true) return r;
  const r2 = await cancelarSegundo(c, s.token, r0, meus);
  if (r2.corpo.ok !== true) return nega("incerto", { meio_horario: true }, 502);
  await gravar(c, { modo: "estado", protocolo, chave: r0.chave_cliente, estado: "cancelado", por: a.nome, texto: "Cancelado no Klingo pela equipe." });
  return r;
}

// ----------------------------------------------------------------------------------------------------------------------------- entrada
Deno.serve(async (req: Request) => {
  const origem = req.headers.get("origin");
  const json = (r: R) => new Response(JSON.stringify(r.corpo), { status: r.status, headers: { ...cors(origem), "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origem) });
  if (req.method !== "POST") return json({ status: 405, corpo: { ok: false, motivo: "metodo" } });
  if (!origem || !ORIGENS.includes(origem)) return json({ status: 403, corpo: { ok: false, motivo: "origem" } });
  const tokenKlingo = Deno.env.get("KLINGO_APP_TOKEN");
  if (!tokenKlingo) return json({ status: 500, corpo: { ok: false, motivo: "sem_configuracao" } });

  const texto = await req.text().catch(() => "");
  if (texto.length > MAX_CORPO) return json({ status: 413, corpo: { ok: false, motivo: "corpo_grande" } });
  let b: Record<string, unknown>;
  try { const x = JSON.parse(texto); if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("x"); b = x; } catch { return json({ status: 400, corpo: { ok: false, motivo: "json_invalido" } }); }
  const acao = String(b.acao ?? "");
  if (!["marcar", "remarcar", "cancelar", "cancelar_equipe", "agendar_equipe", "salvar_dados", "conferir", "checar_medico"].includes(acao)) return json({ status: 400, corpo: { ok: false, motivo: "acao_invalida" } });

  const sb: Sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const rpc = (n: string, a: Record<string, unknown>) => sb.rpc(n, a);
  const { data: modoDb, error: eModo } = await sb.rpc("pre_marcacao_modo");
  if (eModo || !modoDb) return json(nega("erro", {}, 500));
  const modo = modoDb as Modo;
  const api = new KlingoApi(tokenKlingo, (u, i) => fetch(u, i), { antes: cotaGlobal(rpc), aoLimite: async () => { await sb.rpc("klingo_cota_429"); } });
  const c: Ctx = { sb, api, modo };
  // o IP que a plataforma informa, ou o ÚLTIMO item de x-forwarded-for (o começo pode ser escrito pelo cliente)
  const xs = (req.headers.get("x-forwarded-for") ?? "").split(",");
  const ip = (req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || xs[xs.length - 1] || "desconhecido").trim();
  let r: R;
  try {
    r = acao === "marcar" ? await marcarOuRemarcar(c, b, ip, false)
      : acao === "remarcar" ? await marcarOuRemarcar(c, b, ip, true)
      : acao === "cancelar" ? await cancelarPaciente(c, b, ip)
      : acao === "agendar_equipe" ? await agendarEquipe(c, req, b)
      : acao === "salvar_dados" ? await salvarDados(c, b, ip)
      : acao === "conferir" ? await conferirPaciente(c, b)
      : acao === "checar_medico" ? await checarMedico(c, b)
      : await cancelarEquipe(c, req, b);
  } catch { r = nega("erro", {}, 500); }   // nunca devolve a mensagem do erro
  if (c.evento) { try { await sb.rpc("klingo_agendamento_resultado", { p_id: c.evento, p_resultado: r.corpo.ok === true ? "ok" : "recusado" }); } catch { /* o registro é extra */ } }
  return json(r);
});
