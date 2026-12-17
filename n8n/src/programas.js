// ====== PROGRAMAS: o que cada endereço (webhook) faz. Portados das funções de servidor do Supabase ======
const MS_BAHIA = 3 * 3_600_000;
const semAcento = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const normNome = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const hojeBahiaL = () => new Date(Date.now() - MS_BAHIA).toISOString().slice(0, 10);
const horaBahiaL = () => new Date(Date.now() - MS_BAHIA).toISOString().slice(11, 16);
const somaDias = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const minutos = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const resposta = (status, corpo, guardar) => ({ status, corpo, ...(guardar ? { guardar } : {}) });

// ---------------------------------------------------------------- pre-marcacao-klingo (marcar, remarcar, cancelar, conferir, checar_medico, salvar_dados, agendar_equipe, cancelar_equipe)
async function tratarKlingo(ent) {
  if (!ent.origem || !cfg.ORIGENS.includes(ent.origem)) return resposta(403, { ok: false, motivo: "origem" });
  if (ent.tamanho > MAX_CORPO) return resposta(413, { ok: false, motivo: "corpo_grande" });
  const b = ent.corpo;
  if (!b || typeof b !== "object" || Array.isArray(b)) return resposta(400, { ok: false, motivo: "json_invalido" });
  const acao = String(b.acao ?? "");
  if (!["marcar", "remarcar", "cancelar", "cancelar_equipe", "agendar_equipe", "salvar_dados", "conferir", "checar_medico"].includes(acao)) return resposta(400, { ok: false, motivo: "acao_invalida" });

  const sb = criarSb();
  const rpc = (n, a) => sb.rpc(n, a);
  const { data: modoDb, error: eModo } = await sb.rpc("pre_marcacao_modo");
  if (eModo || !modoDb) return nega("erro", {}, 500);
  const modo = modoDb;
  const api = new KlingoApi("n8n", fetchIO, { antes: cotaGlobal(rpc, { esperar: espera }), aoLimite: async () => { await sb.rpc("klingo_cota_429"); }, esperar: espera });
  const c = { sb, api, modo };
  const ip = String(ent.ip || "desconhecido");
  const req = { headers: { get: (k) => (String(k).toLowerCase() === "authorization" ? (ent.authorization || null) : null) } };   // a equipe (painel) manda o login no cabeçalho Authorization
  let r;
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
  return resposta(r.status, r.corpo);
}

// ---------------------------------------------------------------- teste-agenda-klingo (horários ao vivo, só leitura)
const AG_JANELA_DIAS = 14, AG_JANELA_MAX = 12, AG_MAX_HORARIOS = 1500;
async function tratarAgenda(ent) {
  if (!ent.origem || !cfg.ORIGENS.includes(ent.origem)) return resposta(403, { error: "Origem não permitida" });
  const c = ent.corpo && typeof ent.corpo === "object" ? ent.corpo : {};
  const consulta = Number(c.consulta), pagador = String(c.pagador ?? "").trim().slice(0, 80);
  const janela = Math.min(Math.max(Number.isInteger(c.janela) ? Number(c.janela) : 0, 0), AG_JANELA_MAX);
  if (!Number.isInteger(consulta) || consulta <= 0 || !pagador || /[\r\n]/.test(pagador)) return resposta(400, { error: "Pedido inválido" });
  const chave = `${consulta}|${pagador.toLowerCase()}|${janela}|${c.semFiltro === true ? "sf" : ""}`;
  const sb = criarSb();

  // 1) consulta -> especialidade liberada na API; as demais são da equipe (pode haver consultas extras só da pré-marcação)
  const { data: esps } = await sb.from("klingo_especialidade").select("cbos, procedimentos").eq("liberada_api", true);
  let esp = (esps ?? []).find((e) => Array.isArray(e.procedimentos) && e.procedimentos.includes(consulta));
  if (!esp) {
    const { data: cf } = await sb.from("config").select("valor").eq("chave", "pre_marcacao_consultas_extra").maybeSingle();
    try { const cb = String(JSON.parse(String(cf?.valor ?? "{}"))[String(consulta)] ?? "").trim(); if (/^\d{4,8}$/.test(cb)) esp = { cbos: cb }; } catch { /* config inválida: segue sem a extra */ }
  }
  if (!esp) return resposta(200, { ok: true, estado: "fora_do_escopo", motivo: "A API do Klingo não oferece horários desta consulta; só a equipe agenda.", horarios: [] }, { chave, ttl: 15 });

  // 1b) convênio desativado ou suspenso no painel não mostra horário
  const { data: ativo, error: eAtivo } = await sb.rpc("convenio_ativo", { p_operadora: pagador });
  if (eAtivo) return resposta(200, { ok: false, estado: "indisponivel", motivo: "erro_banco" });
  if (ativo === false) return resposta(200, { ok: true, estado: "sem_plano", motivo: "convenio_inativo", horarios: [] });

  // 2) pagador -> plano do Klingo
  const { data: pl } = await sb.rpc("klingo_plano_resolver", { p_operadora: pagador });
  const planoId = pl?.plano_id ?? null;
  if (!planoId) return resposta(200, { ok: true, estado: "sem_plano", motivo: pl?.motivo ?? "sem_traducao", horarios: [] }, { chave, ttl: 15 });

  // 3) horários reais (GET /agenda/horarios), só leitura
  const inicio = somaDias(hojeBahiaL(), janela * (AG_JANELA_DIAS + 1)), fim = somaDias(inicio, AG_JANELA_DIAS);
  const q = new URLSearchParams({ especialidade: esp.cbos, plano: String(planoId), inicio, fim });
  const r = await io({ alvo: "klingo", metodo: "GET", url: `${KLINGO_API}/agenda/horarios?${q}` });
  if (r.erro) return resposta(200, { ok: false, estado: "indisponivel", motivo: "klingo_fora" });
  const t = r.texto ?? "";
  if (r.status === 429) return resposta(200, { ok: false, estado: "limite", motivo: "klingo_limite" });
  if (r.status === 403) {   // só é regra de negócio (nenhum médico credenciado) quando o texto diz isso
    if (!/credenciado|m[eé]dico/i.test(t)) return resposta(200, { ok: false, estado: "indisponivel", motivo: "klingo_recusou", status: 403 });
    return resposta(200, { ok: true, estado: "sem_horarios", motivo: "sem_medico_credenciado", horarios: [], inicio, fim }, { chave, ttl: 15 });
  }
  if (!(r.status >= 200 && r.status < 300)) return resposta(200, { ok: false, estado: "indisponivel", motivo: "klingo_recusou", status: r.status });
  let bruto = null;
  try { bruto = JSON.parse(t); } catch { return resposta(200, { ok: false, estado: "indisponivel", motivo: "resposta_invalida" }); }
  const dias = bruto?.horarios;
  if (!Array.isArray(dias)) return resposta(200, { ok: false, estado: "indisponivel", motivo: "estrutura_inesperada" });

  // profissionais que atendem esta consulta no catálogo: o Klingo às vezes rotula o horário com outro procedimento
  const hoje = hojeBahiaL(), hora = horaBahiaL();
  const { data: cat } = c.semFiltro === true ? { data: [] } : await sb.from("catalogo_agenda").select("profissional").eq("procedimento_id", consulta).gte("vig_fim", hoje);
  const profsDaConsulta = new Set((cat ?? []).map((x) => normNome(x.profissional)).filter(Boolean));
  const out = [], vistos = new Set(), porProc = {};
  for (const d of dias) {
    const prof = d.profissional, uni = d.unidade, proc = texto(d.procedimento);
    const nHoras = Array.isArray(d.horarios) ? d.horarios.length : d.horarios && typeof d.horarios === "object" ? Object.keys(d.horarios).length : 0;
    porProc[proc ?? "?"] = (porProc[proc ?? "?"] ?? 0) + nHoras;
    if (c.semFiltro !== true && proc && Number(proc) !== consulta && !profsDaConsulta.has(normNome(texto(prof?.nome)))) continue;
    const data = String(d.data ?? ""), lista = d.horarios, horas = [];
    if (Array.isArray(lista)) for (const h of lista) { const s = typeof h === "string" ? h : String(h?.hora ?? h?.horario ?? ""); if (/^\d{2}:\d{2}/.test(s)) horas.push(s.slice(0, 5)); }
    else if (lista && typeof lista === "object") for (const [k, v] of Object.entries(lista)) { const s = typeof v === "string" && /^\d{2}:\d{2}/.test(v) ? v : /^\d{2}:\d{2}/.test(k) ? k : ""; if (s) horas.push(s.slice(0, 5)); }
    for (const h of horas) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data < hoje || (data === hoje && h <= hora)) continue;
      const k = `${data}|${h}|${texto(prof?.id)}|${texto(uni?.id)}`;
      if (vistos.has(k)) continue; vistos.add(k);
      out.push({ data, hora: h, profissional: texto(prof?.nome), profissionalId: texto(prof?.id), unidade: texto(uni?.nome) ?? texto(uni?.sigla), ordemChegada: d.ordem_chegada === true });
    }
  }
  out.sort((a, b) => (String(a.data) + String(a.hora)).localeCompare(String(b.data) + String(b.hora)));
  // `par`: existe um bloco logo depois (mesma médica, unidade e dia, até 30 min): a primeira consulta de 2 blocos só mostra estes
  const porDia = new Map();
  for (const o of out) { const k = `${o.data}|${o.profissionalId}|${o.unidade}`; if (!porDia.has(k)) porDia.set(k, []); porDia.get(k).push(minutos(String(o.hora))); }
  for (const o of out) o.par = (porDia.get(`${o.data}|${o.profissionalId}|${o.unidade}`) ?? []).some((m) => m > minutos(String(o.hora)) && m - minutos(String(o.hora)) <= 30);
  return resposta(200, { ok: true, estado: out.length ? "com_horarios" : "sem_horarios", fonte: "klingo_api", procedimentos: porProc, consultadoEm: new Date().toISOString(), inicio, fim, total: out.length, truncado: out.length > AG_MAX_HORARIOS, horarios: out.slice(0, AG_MAX_HORARIOS) }, { chave, ttl: 15 });
}

// ---------------------------------------------------------------- teste-opcoes-klingo (convênios aceitos e consultas da API)
async function tratarOpcoes(ent) {
  if (!ent.origem || !cfg.ORIGENS.includes(ent.origem)) return resposta(403, { error: "Origem não permitida" });
  const sb = criarSb();
  const { data: mapa, error: e1 } = await sb.from("klingo_plano_map").select("operadora").neq("origem", "nao_atende");
  const { data: esps, error: e2 } = await sb.from("klingo_especialidade").select("procedimentos").eq("liberada_api", true);
  if (e1 || e2 || !Array.isArray(mapa) || !Array.isArray(esps)) return resposta(200, { ok: false, motivo: "indisponivel" });
  const nomes = [...new Set(mapa.map((m) => String(m.operadora ?? "").trim()).filter((o) => o && !/^(teste|particular)$/i.test(o)))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const ativos = [];
  for (const o of nomes) { const { data, error } = await sb.rpc("convenio_ativo", { p_operadora: o }); ativos.push(error ? null : data === true); }
  if (ativos.some((a) => a === null)) return resposta(200, { ok: false, motivo: "indisponivel" });   // na dúvida não mostra lista errada
  const { data: cf } = await sb.from("config").select("valor").eq("chave", "pre_marcacao_consultas_extra").maybeSingle();
  let extras = [];
  try { extras = Object.keys(JSON.parse(String(cf?.valor ?? "{}"))).map(Number).filter((n) => Number.isInteger(n) && n > 0); } catch { /* config inválida: sem extras */ }
  const consultasNaApi = [...new Set([...esps.flatMap((e) => e.procedimentos ?? []), ...extras])].sort((a, b) => a - b);
  return resposta(200, { ok: true, convenios: nomes.filter((_, i) => ativos[i]), consultasNaApi, consultadoEm: new Date().toISOString() }, { chave: "opcoes", ttl: 30 });
}

// ---------------------------------------------------------------- teste-planos-klingo (planos reais de um convênio)
async function tratarPlanos(ent) {
  if (!ent.origem || !cfg.ORIGENS.includes(ent.origem)) return resposta(403, { error: "Origem não permitida" });
  const c = ent.corpo && typeof ent.corpo === "object" ? ent.corpo : {};
  const operadora = String(c.operadora ?? "").trim().slice(0, 80), busca = semAcento(String(c.busca ?? "").trim().slice(0, 60));
  if (!operadora || /[\r\n]/.test(operadora)) return resposta(400, { error: "Pedido inválido" });
  const sb = criarSb();
  const { data: m } = await sb.from("klingo_plano_map").select("convenio_id, plano_id, origem, operadora").neq("origem", "nao_atende").eq("operadora", operadora).limit(1);
  const mapa = (m ?? [])[0];
  if (!mapa || !mapa.convenio_id) return resposta(200, { ok: true, total: 0, exato: false, itens: [] });
  const { data: ativo, error: eAtivo } = await sb.rpc("convenio_ativo", { p_operadora: operadora });
  if (eAtivo) return resposta(200, { ok: false, motivo: "indisponivel" });
  if (ativo === false) return resposta(200, { ok: true, total: 0, exato: false, itens: [], motivo: "convenio_inativo" });
  const { data: it, error } = await sb.rpc("plano_exato_itens", { p_convenio: mapa.convenio_id });
  if (error || !Array.isArray(it)) return resposta(200, { ok: false, motivo: "indisponivel" });
  const achados = busca ? it.filter((x) => semAcento(x.rotulo).includes(busca)) : it;
  return resposta(200, { ok: true, total: achados.length, exato: mapa.plano_id === null, itens: achados.slice(0, 40) });
}

const tratar = (prog, ent) => prog === "klingo" ? tratarKlingo(ent) : prog === "agenda" ? tratarAgenda(ent) : prog === "opcoes" ? tratarOpcoes(ent) : prog === "planos" ? tratarPlanos(ent) : Promise.resolve(resposta(404, { ok: false, motivo: "programa" }));
