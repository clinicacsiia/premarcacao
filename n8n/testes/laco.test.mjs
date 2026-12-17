// Simula o laço do n8n (Preparar -> Motor -> [chamada HTTP] -> Anexar -> Motor ...) com um Supabase e um Klingo de mentira.
// Valida o motor de replay, o cliente PostgREST e as respostas, sem rede.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const cod = JSON.parse(readFileSync(new URL("./.gerado/codigos.json", import.meta.url), "utf8"));
const AF = Object.getPrototypeOf(async function () {}).constructor;
const fPrep = new AF("$input", "$getWorkflowStaticData", "$prevNode", "$", cod.preparar);
const fMotor = new AF("$input", "$getWorkflowStaticData", "$prevNode", "$", cod.motor);
const fAnexa = new AF("$input", "$getWorkflowStaticData", "$prevNode", "$", cod.anexar);
const ORIGEM = "https://clinicacsiia.github.io", SB = "https://nrvuynjwcgwpjdptkiay.supabase.co";
const CPF = "52998224725";
const dia = (n) => new Date(Date.now() + n * 864e5 - 3 * 3600e3).toISOString().slice(0, 10);

function mundo(o = {}) {
  const log = [], gravados = [];
  const sbJson = (corpo, status = 200) => ({ statusCode: status, headers: { "content-type": "application/json" }, body: corpo === undefined ? "" : JSON.stringify(corpo) });
  const idt = o.idt ?? { ok: true, titular_id: "t1", filho_id: null, nome: "Fulano Silva", nascimento: "2018-05-04", cpf: CPF };
  const rpcs = {
    pre_marcacao_modo: () => o.modo ?? { teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2 },
    klingo_cota_pegar: () => ({ ok: true }), klingo_cota_429: () => null,
    pre_marcacao_identidade: () => idt, klingo_agendamento_passar: () => ({ ok: true, id: 1 }), klingo_agendamento_resultado: () => null,
    convenio_ativo: () => o.ativo ?? true, klingo_plano_resolver: () => ({ plano_id: 77 }),
    pre_marcacao_regras: (a) => { log.push(["regras", a]); return o.regra ?? { bloqueia: false }; },
    medico_restricoes_checar: () => o.restr ?? { bloqueia: false },
    pre_marcacao_real_gravar: (a) => { gravados.push(a.p); return null; },
    klingo_hash: () => "hash", plano_exato_itens: () => [{ valor: "1", rotulo: "Amil 400" }, { valor: "2", rotulo: "Amil 500" }, { valor: "3", rotulo: "Bradesco Ouro" }],
    pre_marcacao_identidade_ref: () => ({ ok: true, nome: "X", nascimento: "2018-05-04", cpf: CPF }),
  };
  const tabelas = {
    klingo_especialidade: () => o.esps ?? [{ cbos: "225124", procedimentos: [1132] }],
    pre_marcacao_real: () => o.real ?? [], config: () => [], catalogo_agenda: () => [{ profissional: "Maria Souza" }],
    klingo_plano_map: () => o.mapa ?? [{ operadora: "AMIL", convenio_id: 5, plano_id: null, origem: "auto" }, { operadora: "Particular", convenio_id: null, plano_id: 1, origem: "auto" }],
    agentes: () => o.agente ?? [{ nome: "Ana", papel: "atendente", ativo: true }],
  };
  const H = (data, hora = "10:00") => ({ id: `${data}|63|308|2|${hora}`, data, hora, procedimento: "1132", profissional: { id: "63", nome: "MARIA SOUZA" }, unidade: { id: "2", nome: "Desenvoar" } });
  async function http(req) {
    log.push([req.alvo, req.metodo, req.url.replace(SB, "").replace("https://api-externa.klingo.app/api", "K:"), req.corpo]);
    if (o.cair && o.cair(req)) return { error: { message: "timeout of 30000ms exceeded" } };
    if (req.alvo === "espera") return {};
    if (req.alvo === "auth") return o.semLogin ? sbJson({ message: "x" }, 401) : sbJson({ id: "u1" });
    if (req.alvo === "sb") {
      const u = new URL(req.url);
      const mr = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)/);
      if (mr) { const f = rpcs[mr[1]]; return f ? sbJson(f(req.corpo)) : sbJson({ code: "42883", message: "função não existe" }, 404); }
      const mt = u.pathname.match(/\/rest\/v1\/(\w+)/)[1];
      if (req.metodo === "GET") return sbJson((tabelas[mt] ?? (() => []))());
      return { statusCode: 204, headers: {}, body: "" };
    }
    // Klingo
    const p = req.url.replace("https://api-externa.klingo.app/api", "").split("?")[0];
    const K = (c, b, s = 200) => ({ statusCode: s, headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    if (p === "/paciente/cpf") return K(0, o.pac ?? { id: "P100", dt_nasc: "2018-05-04" });
    if (p === "/externo/login") return K(0, { access_token: "sess", user: { id: "P100", nascimento: "2018-05-04", plano: { id: 5 } } });
    if (p === "/agenda/horarios") return o.horariosResp ?? K(0, { horarios: [{ data: dia(5), profissional: { id: "63", nome: "MARIA SOUZA" }, unidade: { id: "2", nome: "Desenvoar" }, procedimento: "1132", horarios: { [`${dia(5)}|63|308|2|10:00`]: "10:00", [`${dia(5)}|63|308|2|10:20`]: "10:20" } }] });
    if (p === "/vouchers") return K(0, o.vouchers ?? []);
    if (p === "/agenda/reservar") return K(0, { id: 555 });
    if (p === "/agenda/horario") { if (o.ocupado) return { statusCode: 409, headers: {}, body: "Horário já ocupado" }; const id = (req.corpo.id || "").split("|").pop(); return K(0, { voucher: { id: 9000 + Number(id.slice(3, 5)), data: req.corpo.id.slice(0, 10), hora: id + ":00", id_externo: req.corpo.id_externo } }); }
    if (p === "/voucher") return K(0, {});
    return K(0, {}, 404);
  }
  return { log, gravados, http };
}
const sdGlobal = {};
async function rodar(webhook, headers, body, m, sd = sdGlobal) {
  const getSd = () => sd;
  let item = (await fPrep({ first: () => ({ json: { headers, body } }) }, getSd, { name: webhook }, () => {}))[0].json;
  for (let i = 0; i < 200; i++) {
    const out = (await fMotor({ first: () => ({ json: item }) }, getSd, null, null))[0].json;
    if (out.done) return { ...out, voltas: i };
    const resp = await m.http(out.req);
    item = (await fAnexa({ item: { json: resp } }, getSd, null, () => ({ item: { json: out } }))).json;
  }
  throw new Error("laço sem fim");
}
const W = { klingo: "Webhook marcação (pre-marcacao-klingo)", agenda: "Webhook horários (teste-agenda-klingo)", opcoes: "Webhook opções (teste-opcoes-klingo)", planos: "Webhook planos (teste-planos-klingo)" };
const h = { origin: ORIGEM, "x-forwarded-for": "9.9.9.9", authorization: "Bearer pk" };
const marcarCorpo = (o = {}) => ({ acao: "marcar", token: "tokentokentoken", pessoa: "eu", protocolo: "PM-123456", chave: "chavechavechavechave", consulta: 1132, pagador: "Particular", slot: { data: dia(5), hora: "10:00", profissionalId: "63", unidade: "Desenvoar" }, ...o });
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log("ok  -", nome); } catch (e) { console.log("FALHOU -", nome, "\n", e.stack); process.exitCode = 1; } };

await t("marcar (caminho feliz): marca no Klingo, grava e devolve o voucher", async () => {
  const m = mundo(), r = await rodar(W.klingo, h, marcarCorpo(), m);
  assert.equal(r.status, 200, JSON.stringify(r.corpo)); assert.equal(r.corpo.ok, true); assert.equal(r.corpo.voucher, "9000");
  assert.equal(r.corpo.data, dia(5)); assert.equal(r.corpo.profissional, "MARIA SOUZA");
  const post = m.log.find((l) => l[0] === "klingo" && l[2] === "K:/agenda/horario"); assert.ok(post); assert.equal(post[3].plano, 77); assert.equal(post[3].id_externo, "premarc-PM-123456");
  assert.equal(m.gravados.length, 1); assert.equal(m.gravados[0].estado, "marcado"); assert.equal(m.gravados[0].voucher, "9000");
  assert.equal(JSON.stringify(m.gravados).includes(CPF), false, "CPF não vai para a gravação");
  assert.equal(r.cors_origem, ORIGEM);
});
await t("cada chamada nova roda UMA vez (o replay não repete a marcação)", async () => {
  const m = mundo(); await rodar(W.klingo, h, marcarCorpo(), m);
  const escritas = m.log.filter((l) => l[2] === "K:/agenda/horario" || l[2] === "K:/agenda/reservar");
  assert.equal(escritas.length, 2, JSON.stringify(escritas.map((e) => e[2])));
});
await t("marcar: horário ocupado no Klingo -> motivo horario_ocupado", async () => {
  const r = await rodar(W.klingo, h, marcarCorpo(), mundo({ ocupado: true }));
  assert.equal(r.corpo.motivo, "horario_ocupado");
});
await t("marcar: resposta perdida (timeout) vira incerto e NÃO marca de novo", async () => {
  const m = mundo({ cair: (q) => q.url.endsWith("/agenda/horario") });
  const r = await rodar(W.klingo, h, marcarCorpo(), m);
  assert.equal(r.corpo.motivo, "incerto"); assert.equal(r.status, 502);
  assert.equal(m.log.filter((l) => l[2] === "K:/agenda/horario").length, 1);
});
await t("primeira consulta de 2 blocos: marca os 2 horários seguidos", async () => {
  const m = mundo({ regra: { bloqueia: false, primeira: true, blocos: 2 } });
  const r = await rodar(W.klingo, h, marcarCorpo(), m);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.hora2, "10:20"); assert.ok(r.corpo.voucher2);
  assert.equal(m.log.filter((l) => l[2] === "K:/agenda/horario").length, 2);
});
await t("regra da clínica: primeira_consulta barra e NÃO marca", async () => {
  const m = mundo({ regra: { bloqueia: true, motivo: "primeira_consulta" } });
  const r = await rodar(W.klingo, h, marcarCorpo(), m);
  assert.equal(r.corpo.motivo, "regra_clinica"); assert.equal(r.corpo.regra, "primeira_consulta");
  assert.ok(!m.log.some((l) => l[2] === "K:/agenda/horario"));
});
await t("restrição da médica (so_particular) vai para a pré-marcação com o aviso", async () => {
  const m = mundo({ restr: { bloqueia: true, motivo: "so_particular" } });
  const r = await rodar(W.klingo, h, marcarCorpo({ pagador: "AMIL#5" }), m);
  assert.equal(r.corpo.motivo, "regra_clinica"); assert.match(r.corpo.mensagem, /somente particular/);
});
await t("modo teste ligado: não marca", async () => {
  const r = await rodar(W.klingo, h, marcarCorpo(), mundo({ modo: { teste: true, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2 } }));
  assert.equal(r.corpo.motivo, "ambiente_teste");
});
await t("antecedência: horário a menos de 24 h é recusado", async () => {
  const r = await rodar(W.klingo, h, marcarCorpo({ slot: { data: dia(0), hora: "23:59", profissionalId: "63", unidade: "x" } }), mundo());
  assert.ok(["antecedencia", "horario_ocupado"].includes(r.corpo.motivo), r.corpo.motivo);
});
await t("checar_medico: devolve primeira, blocos e lotados", async () => {
  const r = await rodar(W.klingo, h, { acao: "checar_medico", token: "tokentokentoken", pessoa: "eu", consulta: 1132, medico: "LIVIA NASCIMENTO SENA" }, mundo({ regra: { bloqueia: false, primeira: true, blocos: 2, dias: 365, lotados: [dia(3), `${dia(4)}/M`, "lixo"] } }));
  assert.equal(r.corpo.verificado, true); assert.equal(r.corpo.primeira, true); assert.equal(r.corpo.blocos, 2); assert.deepEqual(r.corpo.lotados, [dia(3), `${dia(4)}/M`]);
});
await t("cancelar pela equipe: confere o login do painel e cancela o voucher no Klingo", async () => {
  const real = [{ protocolo: "PM-123456", chave_cliente: "chavechavechavechave", estado: "marcado", voucher: "9001", titular_id: "t1", filho_id: null, data: dia(5), hora: "10:00" }];
  const m = mundo({ real, vouchers: [{ id: 9001, data: dia(5), hora: "10:00:00", id_externo: "premarc-PM-123456" }] });
  const r = await rodar(W.klingo, { ...h, authorization: "Bearer jwt-da-equipe" }, { acao: "cancelar_equipe", protocolo: "PM-123456" }, m);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.cancelado, "9001");
  assert.ok(m.log.some((l) => l[0] === "auth")); assert.ok(m.log.some((l) => l[1] === "DELETE" && l[2] === "K:/voucher"));
  assert.equal(m.gravados.at(-1).estado, "cancelado");
});
await t("cancelar pela equipe sem login válido: recusa e não toca no Klingo", async () => {
  const m = mundo({ semLogin: true });
  const r = await rodar(W.klingo, { ...h, authorization: "Bearer falso" }, { acao: "cancelar_equipe", protocolo: "PM-123456" }, m);
  assert.equal(r.corpo.motivo, "sessao"); assert.ok(!m.log.some((l) => l[0] === "klingo"));
});
await t("origem não permitida: 403 sem chamar nada", async () => {
  const m = mundo(), r = await rodar(W.klingo, { ...h, origin: "https://outro.site" }, marcarCorpo(), m);
  assert.equal(r.status, 403); assert.equal(r.corpo.motivo, "origem"); assert.equal(m.log.length, 0); assert.equal(r.cors_origem, ORIGEM);
});
await t("ação inválida: 400", async () => { const r = await rodar(W.klingo, h, { acao: "apagar" }, mundo()); assert.equal(r.status, 400); assert.equal(r.corpo.motivo, "acao_invalida"); });
await t("corpo grande: 413", async () => { const r = await rodar(W.klingo, h, { acao: "marcar", lixo: "x".repeat(17000) }, mundo()); assert.equal(r.status, 413); });
await t("agenda: lista horários do Klingo e marca `par` (bloco seguinte)", async () => {
  const r = await rodar(W.agenda, h, { consulta: 1132, pagador: "Particular", janela: 0, semFiltro: true }, mundo(), {});
  assert.equal(r.status, 200); assert.equal(r.corpo.estado, "com_horarios"); assert.equal(r.corpo.total, 2);
  assert.equal(r.corpo.horarios[0].par, true); assert.equal(r.corpo.horarios[1].par, false); assert.equal(r.corpo.horarios[0].profissionalId, "63");
});
await t("agenda: segunda chamada igual vem do cache (15 s), sem falar com o Klingo", async () => {
  const sd = {}, c = { consulta: 1132, pagador: "Particular", janela: 0, semFiltro: true };
  await rodar(W.agenda, h, c, mundo(), sd);
  const m2 = mundo(), r = await rodar(W.agenda, h, c, m2, sd);
  assert.equal(r.corpo.cache, true); assert.equal(m2.log.length, 0);
});
await t("agenda: limite de 20 consultas por minuto por IP", async () => {
  const sd = {}; let ult;
  for (let i = 0; i < 21; i++) ult = await rodar(W.agenda, h, { consulta: 1132, pagador: "P" + i, janela: 0, semFiltro: true }, mundo(), sd);
  assert.equal(ult.status, 429); assert.equal(ult.corpo.motivo, "muitas_consultas");
});
await t("agenda: consulta que a API não oferece vira fora_do_escopo", async () => {
  const r = await rodar(W.agenda, h, { consulta: 9999, pagador: "Particular", janela: 0 }, mundo(), {});
  assert.equal(r.corpo.estado, "fora_do_escopo");
});
await t("agenda: Klingo recusa (403 sem médico credenciado) vira sem_horarios", async () => {
  const r = await rodar(W.agenda, h, { consulta: 1132, pagador: "Particular", janela: 0, semFiltro: true }, mundo({ horariosResp: { statusCode: 403, headers: {}, body: "Nenhum médico credenciado" } }), {});
  assert.equal(r.corpo.estado, "sem_horarios"); assert.equal(r.corpo.motivo, "sem_medico_credenciado");
});
await t("agenda: 403 sem esse texto NÃO vira 'sem horário' (é falha)", async () => {
  const r = await rodar(W.agenda, h, { consulta: 1132, pagador: "Particular", janela: 0, semFiltro: true }, mundo({ horariosResp: { statusCode: 403, headers: {}, body: "token inválido" } }), {});
  assert.equal(r.corpo.estado, "indisponivel");
});
await t("opções: convênios ativos e consultas da API (sem Particular/Teste)", async () => {
  const r = await rodar(W.opcoes, h, {}, mundo(), {});
  assert.equal(r.corpo.ok, true); assert.deepEqual(r.corpo.convenios, ["AMIL"]); assert.deepEqual(r.corpo.consultasNaApi, [1132]);
});
await t("planos: lista com busca sem acento e máximo de 40", async () => {
  const r = await rodar(W.planos, h, { operadora: "AMIL", busca: "amil" }, mundo(), {});
  assert.equal(r.corpo.total, 2); assert.equal(r.corpo.itens[0].rotulo, "Amil 400"); assert.equal(r.corpo.exato, true);
});
await t("planos: convênio desativado não devolve planos", async () => {
  const r = await rodar(W.planos, h, { operadora: "AMIL" }, mundo({ ativo: false }), {});
  assert.equal(r.corpo.motivo, "convenio_inativo"); assert.equal(r.corpo.total, 0);
});
console.log(`\n${n} testes do laço passaram`);
