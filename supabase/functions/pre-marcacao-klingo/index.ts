// FLUXOGRAMA: entrada (POST JSON {"acao": "marcar" | "remarcar" | "cancelar" | "cancelar_equipe", ...} vindo do site da clínica; o paciente vai com o código do aparelho do acesso rápido, a equipe com o login do painel)
//   -> validação (origem; tamanho; campos um a um; o modo "ambiente de teste" desligado; PIN destravado; CPF com dígito verificador; trava por IP/CPF do banco; antecedência e prazo de cancelamento)
//   -> processamento (CPF e nascimento vêm do cadastro do acesso rápido, NUNCA do navegador; confere o paciente no Klingo antes e depois do login; regras da clínica; reserva e marca / cancela / remarca no Klingo)
//   -> persistência (pre_marcacao_real + situação do pedido, pela função pre_marcacao_real_gravar)
//   -> saída (JSON enxuto: nunca corpo de erro do Klingo, CPF nem token; nada de paciente vai para log)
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
type Ctx = { sb: Sb; api: KlingoApi; modo: Modo; evento?: number };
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
  nao_confere: "O cadastro na clínica não bate com o seu acesso.",
  sem_cpf: "Falta o CPF no seu cadastro.",
  sem_cadastro_klingo: "Você ainda não tem cadastro na clínica.",
  sem_cadastro_definitivo: "O seu cadastro precisa ser conferido pela recepção.",
  sessao_nao_confere: "Não foi possível confirmar o seu cadastro.",
  plano_nao_resolvido: "Não foi possível usar este convênio ou plano na agenda.",
  convenio_inativo: "Este convênio não está disponível para marcação agora.",
  fora_do_escopo: "Esta consulta é agendada apenas pela equipe.",
  regra_clinica: "Pela regra da clínica, este agendamento precisa ser feito pela equipe.",
  ja_tem_marcacao_horario: "Você já tem uma marcação neste mesmo horário.",
  voucher_nao_encontrado: "Não achamos esta marcação entre as suas marcações ativas.",
  pessoa_diferente: "Esta marcação é de outra pessoa do cadastro.",
  bloqueado: "Digite o seu PIN de novo para continuar.",
  sessao: "Entre de novo com o seu acesso.",
  dados_invalidos: "Dados inválidos.",
  erro: "Não foi possível concluir agora.",
};
const nega = (motivo: string, extra: Record<string, unknown> = {}, status = 200): R => ({ status, corpo: { ok: false, motivo, mensagem: MSG[motivo] ?? MSG.erro, ...extra } });
const invalido = (campo: string): R => nega("dados_invalidos", { campo }, 400);
const ehR = (x: unknown): x is R => !!x && typeof x === "object" && "corpo" in (x as object) && "status" in (x as object);

/** Erro do Klingo -> resposta (só o tipo; o corpo do Klingo nunca sai). */
function traduzir(e: unknown): R {
  if (e instanceof KlingoErro) {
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
const norm = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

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

async function gravar(c: Ctx, dados: Record<string, unknown>) {
  const { error } = await c.sb.rpc("pre_marcacao_real_gravar", { p: dados });
  return !error;
}

// ----------------------------------------------------------------------------------------------------------------------------- paciente
type Idt = { titular_id: string; filho_id: string | null; nome: string; nascimento: string; cpf: string };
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
  const bloq = await passar(c, ip, remarcar ? "remarcar" : "marcar", cpf); if (bloq) return bloq;

  const real = await realDe(c, protocolo, chave);
  if (real && (String(real.titular_id ?? "") !== String(idt.titular_id ?? "") || String(real.filho_id ?? "") !== String(idt.filho_id ?? ""))) return nega("pessoa_diferente");
  if (remarcar) {
    if (!real || real.estado !== "marcado") return nega("voucher_nao_encontrado");
    if (Number(real.remarcacoes ?? 0) >= c.modo.max_remarcacoes) return nega("limite_remarcacoes");
  }

  // consulta -> especialidade liberada na API (as demais são só da equipe)
  const { data: esps } = await c.sb.from("klingo_especialidade").select("cbos, procedimentos").eq("liberada_api", true);
  const esp = ((esps ?? []) as Array<{ cbos: string; procedimentos: number[] }>).find((e) => Array.isArray(e.procedimentos) && e.procedimentos.includes(consulta));
  if (!esp) return nega("fora_do_escopo");
  const { data: ativo } = await c.sb.rpc("convenio_ativo", { p_operadora: pagador });
  if (ativo === false) return nega("convenio_inativo");

  const s = await abrirSessao(c, cpf, nasc); if (ehR(s)) return s;
  const { data: pl } = await c.sb.rpc("klingo_plano_resolver", { p_operadora: pagador, p_plano_cadastro: Number((s.user.plano as Record<string, unknown> | undefined)?.id) || null });
  const plano = Number((pl as { plano_id?: number | null } | null)?.plano_id) || null;
  if (!plano) return nega("plano_nao_resolvido");

  // o horário ainda existe? (a chave do horário e o procedimento vêm do Klingo, nunca do navegador)
  let lista: Horario[];
  try { lista = await c.api.horarios({ especialidade: esp.cbos, plano, inicio: slot.data, fim: slot.data }, s.token); } catch (e) { return traduzir(e); }
  const cand = lista.filter((h) => h.data === slot.data && h.hora === slot.hora && String(h.profissional?.id ?? "") === slot.profissionalId);
  const h = cand.length > 1 ? (cand.find((x) => norm(x.unidade?.nome ?? x.unidade?.sigla) === norm(slot.unidade)) ?? cand[0]) : cand[0];
  if (!h) return nega("horario_ocupado");

  if (!remarcar) {   // regras da clínica (primeira consulta só com atendente; retorno recente): na dúvida, a equipe decide
    const { data: rg, error: eRg } = await c.sb.rpc("pre_marcacao_regras", { p_cpf: cpf, p_nasc: nasc, p_proc: consulta, p_medico: h.profissional?.nome ?? "" });
    if (eRg) return nega("erro", {}, 500);
    if ((rg as { bloqueia?: boolean } | null)?.bloqueia) return nega("regra_clinica", { regra: (rg as { motivo?: string }).motivo ?? "" });
  }

  let ativos: Array<Record<string, unknown>>;
  try { ativos = await vouchersAtivos(c, s.token); } catch (e) { return traduzir(e); }
  const meus = ativos.map(resumoVoucher).map(dia10);
  // já marcado por este mesmo pedido (resposta perdida, toque repetido): devolve o que já existe, sem marcar de novo
  const jaDoPedido = meus.find((v) => v.idExterno?.startsWith(`premarc-${protocolo}`) && v.data === slot.data && String(v.hora ?? "") === slot.hora);
  if (jaDoPedido?.id) {
    await gravar(c, { protocolo, chave, estado: "marcado", titular_id: idt.titular_id, filho_id: idt.filho_id, voucher: jaDoPedido.id, id_externo: jaDoPedido.idExterno, consulta, plano, pagador, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", profissional_id: slot.profissionalId, unidade: h.unidade?.nome ?? "", remarcacoes: Number(real?.remarcacoes ?? 0) });
    return ok({ voucher: jaDoPedido.id, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", unidade: h.unidade?.nome ?? "", repetido: true });
  }
  if (meus.some((v) => v.data === slot.data && String(v.hora ?? "").slice(0, 5) === slot.hora && v.id !== (real?.voucher as string | undefined))) return nega("ja_tem_marcacao_horario");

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
  const gravou = await gravar(c, { protocolo, chave, estado: "marcado", titular_id: idt.titular_id, filho_id: idt.filho_id, voucher: r.voucher.id, id_externo: idExterno, consulta, plano, pagador, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", profissional_id: slot.profissionalId, unidade: h.unidade?.nome ?? "", remarcacoes: n, texto: remarcar ? "Remarcado no Klingo pelo paciente." : "Marcado no Klingo pelo paciente." });
  return ok({ voucher: r.voucher.id, data: slot.data, hora: slot.hora, profissional: h.profissional?.nome ?? "", unidade: h.unidade?.nome ?? "", remarcacoes: n, ...(gravou ? {} : { aviso: "registro_pendente" }) });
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
  if (!alvo?.id) return nega("voucher_nao_encontrado");
  if (alvo.data && alvo.hora && quandoMs(alvo.data, String(alvo.hora).slice(0, 5)) < Date.now() + c.modo.cancelamento_horas * 3_600_000) return nega("prazo_cancelamento");
  const r = await cancelarNoKlingo(c, s.token, alvo.id);
  if (r.corpo.ok === true) await gravar(c, { modo: "estado", protocolo, chave, estado: "cancelado", texto: "Cancelado no Klingo pelo paciente." });
  return r;
}

// ----------------------------------------------------------------------------------------------------------------------------- equipe
async function cancelarEquipe(c: Ctx, req: Request, b: Record<string, unknown>): Promise<R> {
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt) return nega("sessao", {}, 401);
  const { data: u, error } = await c.sb.auth.getUser(jwt);
  const uid = u?.user?.id as string | undefined;
  if (error || !uid) return nega("sessao", {}, 401);
  const { data: ag } = await c.sb.from("agentes").select("nome, papel, ativo").eq("id", uid).maybeSingle();
  const a = ag as { nome?: string; papel?: string; ativo?: boolean } | null;
  if (!a || a.ativo !== true || (a.papel !== "admin" && a.papel !== "atendente")) return nega("sessao", {}, 403);
  const protocolo = protocoloDe(b.protocolo); if (!protocolo) return invalido("protocolo");
  const { data: real } = await c.sb.from("pre_marcacao_real").select("*").eq("protocolo", protocolo).maybeSingle();
  const r0 = real as Record<string, unknown> | null;
  if (!r0) return nega("voucher_nao_encontrado");
  if (r0.estado === "cancelado") return ok({ cancelado: r0.voucher, ja_estava: true });
  const { data: p } = await c.sb.rpc("pre_marcacao_identidade_ref", { p_titular: r0.titular_id, p_filho: r0.filho_id ?? null });
  const cpf = cpfValido((p as { cpf?: string } | null)?.cpf), nasc = dataIso((p as { nascimento?: string } | null)?.nascimento);
  if (!cpf || !nasc) return nega("sem_cpf");
  const bloq = await passar(c, `equipe:${uid}`, "cancelar", cpf); if (bloq) return bloq;
  const s = await abrirSessao(c, cpf, nasc); if (ehR(s)) return s;
  let meus: Voucher[];
  try { meus = (await vouchersAtivos(c, s.token)).map(resumoVoucher).map(dia10); } catch (e) { return traduzir(e); }
  if (!meus.some((v) => v.id === String(r0.voucher))) {   // já não está ativa no Klingo (cancelada lá): só acerta o nosso registro
    await gravar(c, { modo: "estado", protocolo, chave: r0.chave_cliente, estado: "cancelado", por: a.nome ?? "equipe", texto: "Marcação já não estava ativa no Klingo; registro acertado pela equipe." });
    return ok({ cancelado: r0.voucher, ja_estava: true });
  }
  const r = await cancelarNoKlingo(c, s.token, String(r0.voucher));
  if (r.corpo.ok === true) await gravar(c, { modo: "estado", protocolo, chave: r0.chave_cliente, estado: "cancelado", por: a.nome ?? "equipe", texto: "Cancelado no Klingo pela equipe." });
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
  if (!["marcar", "remarcar", "cancelar", "cancelar_equipe"].includes(acao)) return json({ status: 400, corpo: { ok: false, motivo: "acao_invalida" } });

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
      : await cancelarEquipe(c, req, b);
  } catch { r = nega("erro", {}, 500); }   // nunca devolve a mensagem do erro
  if (c.evento) { try { await sb.rpc("klingo_agendamento_resultado", { p_id: c.evento, p_resultado: r.corpo.ok === true ? "ok" : "recusado" }); } catch { /* o registro é extra */ } }
  return json(r);
});
