/* CSI WebChat — camada de integração (TESTE simulado OU marcação REAL no Klingo, conforme o interruptor do painel).
   MODO TESTE (padrão): a marcação é SIMULADA: solicitações FICTÍCIAS que ficam só neste navegador (localStorage "teste_*") e vão ao painel como pré-marcações; nada é marcado no Klingo.
   MODO REAL (o administrador desliga o "ambiente de teste" no painel): marcar / remarcar / cancelar passam pela função pre-marcacao-klingo, que marca DE VERDADE na agenda do Klingo.
   O CPF e o nascimento nunca passam por aqui: a função de servidor os lê do cadastro do acesso rápido (código do aparelho + PIN destravado).
   O contrato (nomes e formatos) espelha as funções reais do motor, para a troca futura ser pontual:
     catalogo()            ~ chat_exames_buscar / chat_consultas
     convenios()           ~ convênios aceitos e ativos, AO VIVO do banco (função teste-opcoes-klingo, só leitura)
     disponibilidade()     ~ chat_horarios / chat-agenda-api   (HOJE: horários REAIS do Klingo ao vivo, pela função teste-agenda-klingo, só leitura)
     marcar()              ~ chat_horario_escolher + klingo-executar   (aqui NUNCA chama o Klingo)
     solicitacoes*()       ~ app_pedidos / "Acompanhe seus pedidos"
   Regras de negócio (antecedência, ativação de exames, exigência de carteirinha, política) ficam na CONFIG, não na tela. */
(function () {
  'use strict';
  const K_CFG = 'teste_marc_config_v1', K_SOL = 'teste_marc_solicitacoes_v1';
  const ler = (k, pad) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? pad : v; } catch { return pad; } };
  const gravar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };   // false = não coube / sem armazenamento (quem chama avisa o paciente)
  const espera = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------- catálogo fictício ---------- */
  // Lista oficial em produção (consultas_da_unidade, unidade DESENVOAR, 24/11/2026). Sem valor e sem médico: o chat real não os traz nesta etapa.
  const CATALOGO = [
    { id: 'c-1132', tipo: 'consulta', nome: 'Consulta com pediatra', detalhe: '9 profissionais', preco: null, preparo: '' },
    { id: 'c-1003', tipo: 'consulta', nome: 'Consulta de Cirurgia Pediátrica', detalhe: '1 profissional', preco: null, preparo: '' },
    { id: 'c-1474', tipo: 'consulta', nome: 'Consulta com ortopediatra', detalhe: '2 profissionais', preco: null, preparo: '' },
    { id: 'c-1470', tipo: 'consulta', nome: 'Consulta com endocrinopediatra', detalhe: '1 profissional', preco: null, preparo: '' },
    { id: 'c-1471', tipo: 'consulta', nome: 'Consulta com gastropediatra', detalhe: '1 profissional', preco: null, preparo: '' },
    { id: 'c-1472', tipo: 'consulta', nome: 'Consulta com neuropediatra', detalhe: '1 profissional', preco: null, preparo: '' },
    { id: 'c-2100', tipo: 'consulta', nome: 'Consulta pediátrica pré-natal', detalhe: '7 profissionais', preco: null, preparo: '' }
  ];
  // As horas de cancelamento e o limite de remarcações vêm do servidor (MODO); o texto acompanha, em vez de ficar fixo em "24 horas" e "2 vezes".
  const politicaDe = (horas) => {
    const cancel = MODO.cancelamento_horas || 24, rem = MODO.max_remarcacoes == null ? 2 : MODO.max_remarcacoes;
    return [
      `A pré-marcação não garante o horário. Você tem até ${horas} horas para resolver o que falta: se resolver sozinho neste link, a consulta é marcada. Se não conseguir, toque em “Abrir WhatsApp para enviar” e envie a mensagem para a equipe poder ajudar. Se o prazo passar, ela é cancelada e você precisa fazer uma nova.`,   // só vale para PRÉ-MARCAÇÃO: a tela tira esta linha de quem marcou direto
      `Você pode cancelar ou remarcar sem custo até ${cancel} horas antes do horário marcado.`,
      `Com menos de ${cancel} horas, o cancelamento deve ser feito pelo telefone da clínica.`,
      `Cada solicitação pode ser remarcada até ${rem} ${rem === 1 ? 'vez' : 'vezes'} pelo site.`,
      'Se faltar sem avisar, o horário é liberado e uma nova marcação pode precisar de confirmação da equipe.'
    ];
  };

  /* ---------- modo: teste ou marcação REAL (função pre_marcacao_modo, só leitura, sem dado pessoal) ---------- */
  const SB_URL = 'https://nrvuynjwcgwpjdptkiay.supabase.co', PAINEL_KEY = 'sb_publishable_e2GK1YGEj06STa_ESCevow_nvtATB-y';
  const ZAP_PADRAO = '5571999803806', K_ZAP = 'csi_whatsapp_clinica_v1';   // número usado se o servidor não responder (o último válido fica guardado no aparelho)
  const zapValido = (n) => /^55\d{10,11}$/.test(String(n || ''));
  let MODO = { teste: true, conhecido: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24, whatsapp: (() => { try { const v = localStorage.getItem(K_ZAP); return zapValido(v) ? v : ZAP_PADRAO; } catch { return ZAP_PADRAO; } })(), whatsapp_aviso_horas: 6 }, modoP = null, modoEm = 0;
  const real = () => MODO.conhecido && MODO.teste === false;   // na dúvida (sem rede, sem resposta) vale o TESTE: nada é marcado de verdade
  function modo(forcar) {
    if (!forcar && modoP && Date.now() - modoEm < 30000) return modoP;
    modoEm = Date.now();
    modoP = (async () => {
      try {
        const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
        try {
          const r = await fetch(SB_URL + '/rest/v1/rpc/pre_marcacao_modo', { method: 'POST', headers: { apikey: PAINEL_KEY, Authorization: 'Bearer ' + PAINEL_KEY, 'Content-Type': 'application/json' }, body: '{}', signal: ac.signal });
          const d = r.ok ? await r.json() : null;
          if (d && typeof d.teste === 'boolean') { const mudou = !MODO.conhecido || MODO.teste !== d.teste, zapAntes = MODO.whatsapp; MODO = Object.assign({}, MODO, d, { conhecido: true }); if (!zapValido(MODO.whatsapp)) MODO.whatsapp = ZAP_PADRAO; else { try { localStorage.setItem(K_ZAP, MODO.whatsapp); } catch { /* sem espaço: ignora */ } } if (MODO.whatsapp !== zapAntes) document.dispatchEvent(new CustomEvent('csi-whatsapp', { detail: MODO.whatsapp })); if (mudou) document.dispatchEvent(new CustomEvent('csi-modo', { detail: MODO })); }
        } finally { clearTimeout(t); }
      } catch { /* sem rede: fica como estava (teste, se nunca soube) */ }
      return MODO;
    })();
    return modoP;
  }

  /* ---------- configuração (o que a diretoria vai ajustar) ---------- */
  const CFG_PADRAO = {
    prazo_pre_horas: 24,             // regra configurável: quanto tempo o PACIENTE tem para voltar ao link e completar uma pré-marcação (plano, produto, carteirinha, médico e horário)
    antecedencia_horas: 24,          // regra configurável: horário com menos que isso só pela equipe (pré-marcação)
    exames_inativos: [],   // ativação/desativação por procedimento: inativo = só pré-marcação
    exigir_carteirinha: false,       // a foto da carteirinha NÃO é mais solicitada (etapa removida)
    simular_falha: false,            // simula a integração fora do ar
    politica: politicaDe(24)
  };
  const config = () => {
    const c = Object.assign({}, CFG_PADRAO, ler(K_CFG, {}));
    if (real()) { c.antecedencia_horas = MODO.antecedencia_horas; c.prazo_pre_horas = MODO.prazo_pre_horas; c.simular_falha = false; c.exames_inativos = []; }   // em produção valem as regras do servidor, não os ajustes de teste deste aparelho
    c.exigir_carteirinha = false;   // mesmo que o aparelho tenha uma configuração antiga guardada
    c.politica = politicaDe(c.prazo_pre_horas);   // o texto acompanha o prazo (e não fica preso a uma cópia antiga guardada no aparelho)
    return c;
  };
  // WhatsApp da clínica (vem das Configurações do painel) e aviso de "prazo chegando": sempre válidos, nunca um link quebrado
  const whatsapp = () => (zapValido(MODO.whatsapp) ? MODO.whatsapp : ZAP_PADRAO);
  const whatsappLink = (texto) => 'https://wa.me/' + whatsapp() + (texto ? '?text=' + encodeURIComponent(texto) : '');
  const whatsappBonito = (n) => { const d = String(n || whatsapp()).replace(/^55/, ''); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : d; };
  const avisoPrazoHoras = () => Math.max(1, Math.min(72, Number(MODO.whatsapp_aviso_horas) || 6));
  const configSalvar = (parcial) => { gravar(K_CFG, Object.assign(config(), parcial)); };
  const configRestaurar = () => { try { localStorage.removeItem(K_CFG); } catch { /* ignora */ } };

  /* ---------- consultas ---------- */
  async function convenios() { return convenios_(); }

  /* ---------- horários REAIS do Klingo (função teste-agenda-klingo: só leitura, não grava nada) ---------- */
  const FN = 'https://nrvuynjwcgwpjdptkiay.supabase.co/functions/v1/teste-agenda-klingo', CHAVE_PUB = 'sb_publishable_e2GK1YGEj06STa_ESCevow_nvtATB-y';
  const NOME_MIN = ['de', 'da', 'do', 'dos', 'das', 'e', 's/a'];
  const bonito = (n) => String(n).toLowerCase().split(' ').map((w, i) => (i && NOME_MIN.includes(w) ? (w === 's/a' ? 'S/A' : w) : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const pid = (procId) => Number(String(procId).replace(/^c-/, ''));
  // Convênios aceitos e consultas que a API oferece: AO VIVO do banco (função teste-opcoes-klingo, só leitura), com cache de 30 s no navegador.
  // Convênio desativado ou suspenso no painel some da lista, como no chat real. Se a consulta falhar, NÃO se inventa lista: só "Outro convênio" (texto livre) e o servidor decide as consultas.
  const FN_OPCOES = 'https://nrvuynjwcgwpjdptkiay.supabase.co/functions/v1/teste-opcoes-klingo';
  let opcoesCache = null;
  async function opcoes({ signal } = {}) {
    if (opcoesCache && Date.now() - opcoesCache.t < 30000) return opcoesCache.r;
    let r = { ok: false, convenios: [], consultasNaApi: null };
    try {
      const resp = await fetch(FN_OPCOES, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CHAVE_PUB, Authorization: 'Bearer ' + CHAVE_PUB }, body: '{}', signal });
      const d = resp.ok ? await resp.json() : null;
      if (d && d.ok && Array.isArray(d.convenios) && Array.isArray(d.consultasNaApi)) r = { ok: true, convenios: d.convenios, consultasNaApi: d.consultasNaApi };
    } catch { /* fica a lista vazia */ }
    if (r.ok) opcoesCache = { t: Date.now(), r };
    return r;
  }
  // Sem a lista (falha de rede) não se bloqueia a consulta: a função teste-agenda-klingo responde "fora_do_escopo" quando a API não oferece.
  const naApi = async (procId) => { const o = await opcoes(); return o.consultasNaApi ? o.consultasNaApi.includes(pid(procId)) : true; };
  async function convenios_() { const o = await opcoes(); return o.convenios.map((n) => ({ id: n, nome: bonito(n) })).concat([{ id: 'OUTRO', nome: 'Outro convênio' }]); }
  // Consulta ao vivo por janelas de 15 dias (janela 0 = hoje…+14, 1 = +15…+29…; a função aceita até a janela 12 ≈ 6 meses).
  // Cada janela tem cache de 15 s no navegador. Devolve { estado, motivo, slots, truncado, consultadoEm }.
  const JANELA_MAX = 12, vivo = new Map();
  // Regra ÚNICA "quem atende este convênio" (SQL consulta_medicos_convenio): vale para a lista de consultas, de médicos e de horários.
  // Devolve { '<id da consulta>': { sim, nao } } (nomes normalizados; sim vazio = ninguém atende; quem não está em nenhuma vale o que o Klingo disser); null = sem filtro (Particular, convênio não informado ou falha de rede).
  const nomeChave = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const atende = new Map();
  async function atendidos(pagador) {
    const op = String(pagador || '').split('#')[0].trim();
    if (!op || /^(particular|outro|nao_sei)$/i.test(op)) return null;
    const c0 = atende.get(op);
    if (c0 && Date.now() - c0.t < 300000) return c0.m;
    try {
      const r = await fetch('https://nrvuynjwcgwpjdptkiay.supabase.co/rest/v1/rpc/consulta_medicos_convenio', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CHAVE_PUB, Authorization: 'Bearer ' + CHAVE_PUB }, body: JSON.stringify({ p_operadora: op }) });
      const d = r.ok ? await r.json() : null;
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('resposta');
      const m = {}; for (const [k, v] of Object.entries(d)) if (v && Array.isArray(v.sim) && Array.isArray(v.nao)) m[k] = { sim: v.sim.map(nomeChave), nao: v.nao.map(nomeChave) };
      atende.set(op, { t: Date.now(), m }); return m;
    } catch { return c0 ? c0.m : null; }
  }
  async function buscarJanelas(procId, pagador, janelas) {
    const c = config();
    if (c.simular_falha) return { estado: 'indisponivel', motivo: 'simulado', slots: [] };
    const regra = await atendidos(pagador), quem = regra && regra[pid(procId)];
    if (quem && !quem.sim.length) return { estado: 'sem_plano', motivo: 'convenio_nao_atendido', slots: [] };
    if (!(await naApi(procId))) return { estado: 'fora_do_escopo', motivo: 'Esta consulta é agendada apenas pela equipe.', slots: [] };
    const chamar = async (janela) => {
      const chave = pid(procId) + '|' + String(pagador).toLowerCase() + '|' + janela, c0 = vivo.get(chave);
      if (c0 && Date.now() - c0.t < 15000) return c0.r;   // horários mudam o tempo todo (principalmente os de Ludmila): cache curto, igual ao da função
      const r = await (await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CHAVE_PUB, Authorization: 'Bearer ' + CHAVE_PUB }, body: JSON.stringify({ consulta: pid(procId), pagador, janela, semFiltro: true }) })).json();
      if (r && r.ok) vivo.set(chave, { t: Date.now(), r });
      return r;
    };
    let rs;
    try { rs = await Promise.all(janelas.map(chamar)); } catch { return { estado: 'indisponivel', motivo: 'rede', slots: [] }; }
    const ruim = rs.find((x) => !x || !x.ok);
    if (ruim) return { estado: ruim && ruim.estado === 'limite' ? 'limite' : 'indisponivel', motivo: (ruim && ruim.motivo) || 'erro', slots: [] };
    const sem = rs.find((x) => x.estado === 'fora_do_escopo' || x.estado === 'sem_plano');
    if (sem) return { estado: sem.estado, motivo: sem.motivo, slots: [] };
    const limite = new Date(Date.now() + c.antecedencia_horas * 3600e3), slots = [], vistos = new Set();
    for (const x of rs) for (const h of x.horarios || []) {
      if (quem && quem.nao.includes(nomeChave(h.profissional))) continue;
      const k = h.data + '|' + h.hora + '|' + (h.profissionalId || h.profissional); if (vistos.has(k)) continue; vistos.add(k);
      const [y, m, d] = h.data.split('-').map(Number), [H, M] = h.hora.split(':').map(Number), quando = new Date(Date.UTC(y, m - 1, d, H + 3, M));   // horário da Bahia (UTC-3, sem horário de verão): não depende do fuso do aparelho
      slots.push({ data: h.data, hora: h.hora, profissional: bonito(h.profissional || 'Médico(a)'), profId: String(h.profissionalId || h.profissional || 'sem-nome'), local: '', unidade: h.unidade ? bonito(h.unidade) : 'Desenvoar', segurada: quando < limite, par: h.par === true, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay(), min: H * 60 + M });
    }
    return { estado: slots.length ? 'com_horarios' : 'sem_horarios', motivo: rs[0].motivo || '', slots, truncado: rs.some((x) => x.truncado), consultadoEm: rs.map((x) => x.consultadoEm).filter(Boolean).sort()[0] || new Date().toISOString() };
  }
  // Os primeiros 45 dias (3 janelas), como antes.
  const buscarAoVivo = (procId, pagador) => buscarJanelas(procId, pagador, [0, 1, 2]);
  // Dia de hoje na Bahia (a função conta as janelas a partir dele).
  const hojeBahia = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Bahia' }).slice(0, 10);
  const diasEntre = (a, b) => Math.round((Date.UTC(...b.split('-').map((n, i) => i === 1 ? n - 1 : +n)) - Date.UTC(...a.split('-').map((n, i) => i === 1 ? n - 1 : +n))) / 864e5);
  const pagadorChave = (p) => (p || '').trim();
  // Planos reais do convênio (função teste-planos-klingo, só leitura). Devolve { itens: [{valor, rotulo}], total } (no máximo 40, filtrados por `busca`).
  const FN_PLANOS = 'https://nrvuynjwcgwpjdptkiay.supabase.co/functions/v1/teste-planos-klingo';
  async function planos(operadora, busca = '') {
    try {
      const r = await fetch(FN_PLANOS, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CHAVE_PUB, Authorization: 'Bearer ' + CHAVE_PUB }, body: JSON.stringify({ operadora, busca }) });
      const d = await r.json();
      return d && d.ok ? { itens: d.itens || [], total: d.total || 0, exato: !!d.exato } : { itens: [], total: 0, erro: true };
    } catch { return { itens: [], total: 0, erro: true }; }
  }
  // Consultas oferecidas. As que a API do Klingo não oferece ficam marcadas (a equipe agenda → pré-marcação).
  async function catalogo({ signal, exigirAoVivo = false } = {}) {
    const c = config();
    const o = await opcoes({ signal });
    if (exigirAoVivo && !o.ok) throw new Error('catalogo_indisponivel');
    return CATALOGO.map((p) => Object.assign({}, p, { ativo: !c.exames_inativos.includes(p.id), naApi: o.consultasNaApi ? o.consultasNaApi.includes(pid(p.id)) : true }));
  }
  // Médicas com horário real para o pagador (e quantos horários passam na regra de antecedência).
  // `forcar`: ignora o cache de 60 s desta consulta (botão "Atualizar" e atualização automática da tela de médicos).
  async function medicos(procId, pagador = '', { forcar = false } = {}) {
    if (forcar) for (const k of [...vivo.keys()]) if (k.startsWith(pid(procId) + '|')) vivo.delete(k);
    const r = await buscarAoVivo(procId, pagadorChave(pagador)), por = new Map();
    for (const sl of r.slots) { const m = por.get(sl.profId) || { id: sl.profId, nome: sl.profissional, horarios: 0, segurados: 0 }; if (sl.segurada) m.segurados++; else m.horarios++; por.set(sl.profId, m); }
    return { estado: r.estado, motivo: r.motivo, truncado: !!r.truncado, consultadoEm: r.consultadoEm, lista: [...por.values()].sort((a, b) => a.nome.localeCompare(b.nome)) };
  }
  // Médicos que atendem a consulta, pelo cadastro das agendas (função consulta_medicos, só leitura e só nomes): aparecem mesmo sem horário livre.
  // Cache de 5 min por consulta (`forcar` ignora). Se a consulta falhar, a lista volta vazia com `erro = true`
  // (a tela mostra "Tentar de novo" em vez de fingir que não há médicos); havendo cópia antiga, usa a cópia.
  const cadastroMed = new Map();
  async function medicosCadastro(procId, { forcar = false } = {}) {
    const id = pid(procId), c0 = cadastroMed.get(id);
    if (c0 && !forcar && Date.now() - c0.t < 300000) return c0.nomes;
    let nomes = [], erro = false;
    try {
      const r = await fetch('https://nrvuynjwcgwpjdptkiay.supabase.co/rest/v1/rpc/consulta_medicos', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CHAVE_PUB, Authorization: 'Bearer ' + CHAVE_PUB }, body: JSON.stringify({ p_procedimento_id: id }) });
      if (!r.ok) throw new Error('http ' + r.status);
      const d = await r.json(); nomes = (Array.isArray(d) ? d : []).filter((x) => typeof x === 'string' && x.trim()).map((n) => ({ nome: bonito(n) }));
    } catch { erro = true; nomes = []; }
    if (nomes.length) cadastroMed.set(id, { t: Date.now(), nomes });
    else if (erro && c0) return c0.nomes;
    if (erro) nomes.erro = true;
    return nomes;
  }
  // Horários reais do Klingo, filtrados pela(s) médica(s) escolhida(s) e pela regra de antecedência.
  // Regra do(a) médico(a) escolhido(a) (vem do servidor, em checarMedico): primeira consulta = só horários com 2 blocos seguidos (`par`);
  // retorno recente = só a partir da data liberada; limite de primeiras consultas (por dia ou por turno, conforme a médica) = os horários dos dias/turnos lotados (`lotados`: AAAA-MM-DD = dia cheio; AAAA-MM-DD/M e /T = manhã ou tarde cheia) somem para quem é primeira vez. Vale só para o(a) médico(a) a que se refere.
  let regraMed = null;
  const definirRegraMedico = (r) => { regraMed = r && (r.blocos === 2 || r.aPartirDe || r.primeira) ? r : null; };
  function montarDias(r, medico) {
    const rg = regraMed && medico && medico === regraMed.medico ? regraMed : null;
    const doMedico = r.slots.filter((x) => !medico || medico === 'qualquer' || x.profId === medico);
    const todos = doMedico.filter((x) => !rg || ((rg.blocos !== 2 || x.par) && (!rg.aPartirDe || x.data >= rg.aPartirDe) && !((rg.primeira || rg.blocos === 2) && rg.lotados && (rg.lotados.includes(x.data) || rg.lotados.includes(x.data + (String(x.hora).slice(0, 5) < '12:00' ? '/M' : '/T')))))), por = new Map(); let bloqueadosPelaRegra = 0;
    for (const x of todos) { if (x.segurada) { bloqueadosPelaRegra++; continue; } if (!por.has(x.data)) por.set(x.data, []); por.get(x.data).push(x); }
    const dias = [...por.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([data, hs]) => ({ data, horarios: hs.sort((a, b) => a.min - b.min || a.profissional.localeCompare(b.profissional)) }));
    return { dias, bloqueadosPelaRegra, existentes: todos.length, filtradosPelaRegraMed: doMedico.length - todos.length };   // filtradosPelaRegraMed: horários do(a) médico(a) escondidos pela regra dele(a) (2 blocos, retorno recente, mês lotado)
  }
  async function disponibilidade({ procId, medico = '', pagador = '' } = {}) {
    const c = config(), r = await buscarAoVivo(procId, pagadorChave(pagador));
    if (r.estado === 'indisponivel' || r.estado === 'limite') { const e = new Error('Klingo indisponível'); e.codigo = r.estado; throw e; }
    const m = montarDias(r, medico);
    // até onde os horários já vieram (o calendário busca ao vivo os meses depois disso) e até onde dá para buscar
    const h0 = hojeBahia(), soma = (n) => { const d = new Date(h0 + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    return Object.assign(m, { estado: r.estado, motivo: r.motivo || '', truncado: !!r.truncado, antecedenciaHoras: c.antecedencia_horas, consultadoEm: r.consultadoEm, carregadoAte: soma(44), buscaAte: soma((JANELA_MAX + 1) * 15 - 1) });
  }
  // Horários de UM mês (ano, mes 1..12), ao vivo: busca só as janelas de 15 dias que caem nesse mês.
  async function disponibilidadeMes({ procId, medico = '', pagador = '', ano, mes } = {}) {
    const h0 = hojeBahia(), ini = ano + '-' + String(mes).padStart(2, '0') + '-01', fim = ano + '-' + String(mes).padStart(2, '0') + '-' + String(new Date(ano, mes, 0).getDate()).padStart(2, '0');
    const j0 = Math.max(0, Math.floor(diasEntre(h0, ini) / 15)), j1 = Math.min(JANELA_MAX, Math.floor(diasEntre(h0, fim) / 15));
    if (j1 < j0 || diasEntre(h0, fim) < 0) return { dias: [] };
    const js = []; for (let j = j0; j <= j1; j++) js.push(j);
    const r = await buscarJanelas(procId, pagadorChave(pagador), js);
    if (r.estado === 'indisponivel' || r.estado === 'limite') { const e = new Error('Klingo indisponível'); e.codigo = r.estado; throw e; }
    const m = montarDias(r, medico);
    return { dias: m.dias.filter((d) => d.data >= ini && d.data <= fim), truncado: !!r.truncado };
  }

  /* ---------- solicitações (marcadas e pré-marcadas) ---------- */
  const solicitacoes = () => ler(K_SOL, []);
  const solicitacoesSalvar = (l) => { if (!gravar(K_SOL, l)) { const e = new Error('armazenamento'); e.codigo = 'armazenamento'; throw e; } };
  const protocolo = (prefixo = 'TESTE') => prefixo + '-' + new Date().toISOString().slice(2, 10).replace(/-/g, '') + '-' + String(Math.floor(Math.random() * 9000) + 1000);
  async function marcar(dados, { preMarcacao = false, motivo = '', acesso = null, completando = '' } = {}) {
    await modo(true);   // confere o modo AGORA: o administrador pode ter mudado o interruptor
    if (real() && !preMarcacao) return marcarReal(dados, acesso, completando);
    await espera(700);
    // Simulação: NÃO chama Klingo, NÃO envia aviso/WhatsApp/e-mail/push. Só grava aqui.
    const s = {
      protocolo: protocolo(real() ? 'CSI' : 'TESTE'), criadoEm: new Date().toISOString(), status: preMarcacao ? 'aguardando_equipe' : 'marcado',
      tipo: preMarcacao ? 'pre_marcacao' : 'marcacao', motivo, remarcacoes: 0, dados,
      venceEm: preMarcacao ? new Date(Date.now() + config().prazo_pre_horas * 3600e3).toISOString() : null
    };
    const l = solicitacoes(); l.unshift(s);
    try { solicitacoesSalvar(l); }
    catch (e) {   // não coube (foto da carteirinha): tenta de novo sem a foto; se ainda não couber, avisa o paciente em vez de fingir que gravou
      if (s.dados && s.dados.fotoCart) { delete s.dados.fotoCart; solicitacoesSalvar(l); s.semFoto = true; } else throw e;
    }
    sincronizar();
    return s;
  }

  /* ---------- marcação REAL (só com o teste desligado) ---------- */
  const aparelho = () => { try { const j = JSON.parse(localStorage.getItem('teste_csi_acesso_v2') || 'null'); return j && typeof j.dev === 'string' ? j.dev : ''; } catch { return ''; } };
  const FN_KLINGO = SB_URL + '/functions/v1/pre-marcacao-klingo';
  const erroReal = (motivo, mensagem, extra) => Object.assign(new Error('real'), { real: Object.assign({ motivo, mensagem }, extra || {}) });
  // Chama a função de servidor. `incertoSeFalhar`: numa MARCAÇÃO, a resposta perdida pode ter marcado de verdade: nunca se diz "falhou", e a equipe confere.
  async function chamarKlingo(corpo, incertoSeFalhar) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 55000);
    try {
      const r = await fetch(FN_KLINGO, { method: 'POST', headers: { apikey: PAINEL_KEY, Authorization: 'Bearer ' + PAINEL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo), signal: ac.signal });
      let d = null; try { d = await r.json(); } catch { /* corpo vazio */ }
      if (!d || typeof d !== 'object') return incertoSeFalhar ? { ok: false, motivo: 'incerto', mensagem: 'Não conseguimos confirmar se o horário foi marcado.' } : { ok: false, motivo: 'erro', mensagem: 'Não foi possível concluir agora. Tente de novo.' };
      return d;
    } catch {
      return incertoSeFalhar ? { ok: false, motivo: 'incerto', mensagem: 'Não conseguimos confirmar se o horário foi marcado.' } : { ok: false, motivo: 'rede', mensagem: 'Sem conexão com a internet. Tente de novo.' };
    } finally { clearTimeout(t); }
  }
  const slotServidor = (sl) => ({ data: sl && sl.data, hora: sl && sl.hora, profissionalId: String((sl && sl.profId) || ''), unidade: (sl && sl.unidade) || '' });
  const pagadorDe = (d) => (d.pagadorServidor ? d.pagadorServidor : d.pagto === 'particular' ? 'Particular' : d.pagto === 'convenio' && d.convId && d.convId !== 'nao_sei' ? (d.planoId ? d.convId + '#' + d.planoId : d.convId) : '');
  const slotConfirmado = (slot, d) => Object.assign({}, slot, { profissional: d.profissional ? bonito(d.profissional) : slot.profissional, unidade: d.unidade ? bonito(d.unidade) : slot.unidade });
  // Primeira trava da regra "primeira consulta": logo depois de escolher o(a) médico(a), pergunta ao servidor (só lê o histórico; não marca nada).
  async function checarMedico(procId, medicoNome, acesso, pagador) {
    const dev = aparelho();
    if (!real() || !dev || !acesso || !medicoNome) return { verificado: false };
    const d = await chamarKlingo({ acao: 'checar_medico', token: dev, pessoa: acesso.pessoa || 'eu', consulta: pid(procId), medico: medicoNome, ...(pagador ? { pagador } : {}) }, false);
    return d && d.ok === true && d.verificado === true ? { verificado: true, liberado: d.liberado !== false, mensagem: d.mensagem || '', aviso: typeof d.aviso === 'string' ? d.aviso : '', blocos: d.blocos === 2 ? 2 : 1, primeira: d.primeira === true, aPartirDe: d.retorno_recente && /^\d{4}-\d{2}-\d{2}$/.test(d.a_partir_de || '') ? d.a_partir_de : '', ultimo: /^\d{4}-\d{2}-\d{2}$/.test(d.ultimo || '') ? d.ultimo : '', lotados: Array.isArray(d.lotados) ? d.lotados.filter((x) => /^\d{4}-\d{2}-\d{2}(\/[MT])?$/.test(x)) : [] } : { verificado: false };
  }
  async function marcarReal(dados, acesso, completando) {
    const dev = aparelho();
    if (!dev || !acesso) throw erroReal('sem_acesso', 'Para marcar na hora, entre com o seu acesso (celular e PIN).');
    const antigo = completando ? solicitacoes().find((x) => x.protocolo === completando) : null;   // completar uma pré-marcação: o MESMO protocolo vira a marcação
    const proto = antigo ? antigo.protocolo : protocolo('CSI'), chave = (antigo && antigo.chave) || chaveNova(), pessoa = acesso.pessoa || 'eu';
    const d = await chamarKlingo({ acao: 'marcar', token: dev, pessoa, protocolo: proto, chave, consulta: pid(dados.procId), pagador: pagadorDe(dados), slot: slotServidor(dados.slot) }, true);
    if (!d.ok) throw erroReal(d.motivo, d.mensagem, { protocolo: proto, chave, regra: d.regra, com: d.com });
    if (antigo) {
      return solicitacaoAtualizar(proto, (x) => { x.chave = chave; x.dados = Object.assign({}, dados, { slot: slotConfirmado(dados.slot, d) }); x.status = 'marcado'; x.tipo = 'marcacao'; x.motivo = ''; x.venceEm = null; x.completadaEm = new Date().toISOString(); x.real = { pessoa, voucher: d.voucher, primeiraVez: !!d.primeira_vez, hora2: d.hora2 || '', primeira: d.primeira_consulta !== false, avisoRetorno: typeof d.aviso_retorno === 'string' ? d.aviso_retorno : '' }; });
    }
    const sol = { protocolo: proto, chave, criadoEm: new Date().toISOString(), status: 'marcado', tipo: 'marcacao', motivo: '', remarcacoes: 0, venceEm: null, real: { pessoa, voucher: d.voucher, primeiraVez: !!d.primeira_vez, hora2: d.hora2 || '', primeira: d.primeira_consulta !== false, avisoRetorno: typeof d.aviso_retorno === 'string' ? d.aviso_retorno : '' },
      dados: Object.assign({}, dados, { slot: slotConfirmado(dados.slot, d) }) };
    const l = solicitacoes(); l.unshift(sol);
    try { solicitacoesSalvar(l); }
    catch (e) { if (sol.dados.fotoCart) { delete sol.dados.fotoCart; try { solicitacoesSalvar(l); sol.semFoto = true; } catch { /* a marcação já existe no Klingo: segue mesmo sem guardar aqui */ } } }
    sincronizar();
    return sol;
  }
  // Sexo e nome da mãe (o Klingo exige o sexo para criar o cadastro de um paciente novo): perguntados UMA vez e guardados no cadastro do acesso rápido.
  async function salvarDadosCadastro(pessoa, { sexo, mae }) {
    const dev = aparelho(); if (!dev) throw erroReal('sem_acesso', 'Entre com o seu acesso (celular e PIN) para continuar.');
    const d = await chamarKlingo({ acao: 'salvar_dados', token: dev, pessoa: pessoa || 'eu', sexo, mae: mae || '' }, false);
    if (!d.ok) throw erroReal(d.motivo, d.mensagem, { campo: d.campo });
    return true;
  }
  async function remarcarReal(proto, dadosNovos) {
    const s = solicitacoes().find((x) => x.protocolo === proto);
    if (!s || !s.real || !s.chave) throw erroReal('sem_registro', 'Não foi possível remarcar este pedido por aqui. Fale com a clínica.');
    const dev = aparelho(); if (!dev) throw erroReal('sem_acesso', 'Entre com o seu acesso (celular e PIN) para remarcar.');
    const d = await chamarKlingo({ acao: 'remarcar', token: dev, pessoa: s.real.pessoa, protocolo: s.protocolo, chave: s.chave, consulta: pid(s.dados.procId), pagador: pagadorDe(s.dados), slot: slotServidor(dadosNovos.slot) }, true);
    if (!d.ok) throw erroReal(d.motivo, d.mensagem);
    return solicitacaoAtualizar(proto, (x) => { x.dados.slot = slotConfirmado(dadosNovos.slot, d); x.remarcacoes = Number.isInteger(d.remarcacoes) ? d.remarcacoes : x.remarcacoes + 1; x.status = 'marcado'; x.real.voucher = d.voucher; });
  }
  async function cancelarReal(s) {
    const dev = aparelho(); if (!dev) throw erroReal('sem_acesso', 'Entre com o seu acesso (celular e PIN) para cancelar.');
    const d = await chamarKlingo({ acao: 'cancelar', token: dev, pessoa: s.real.pessoa, protocolo: s.protocolo, chave: s.chave }, false);
    if (!d.ok) throw erroReal(d.motivo, d.mensagem);
    solicitacaoAtualizar(s.protocolo, (x) => { x.status = 'cancelado'; });
    return d;
  }
  // "Não quero a pré-marcação": encerra e registra o aviso à equipe para chamar no WhatsApp. SIMULADO: nada é enviado a ninguém.
  function avisoWhatsapp(dados) {
    const sol = { protocolo: 'ZAP-TESTE-' + Math.floor(Math.random() * 9000 + 1000), criadoEm: new Date().toISOString(), status: 'aviso_equipe', tipo: 'contato_whatsapp', remarcacoes: 0, dados };
    const l = solicitacoes(); l.unshift(sol); solicitacoesSalvar(l);
    sincronizar();
    return sol;
  }
  function solicitacaoAtualizar(proto, mudar) {
    const l = solicitacoes(); const s = l.find((x) => x.protocolo === proto);
    if (s) { mudar(s); if (!s.zap) s.sinc = false; s.mudouEm = Date.now(); solicitacoesSalvar(l); if (!s.zap) sincronizar(); }   // `zap` = marcação feita pelo robô do WhatsApp: o registro já é do servidor, não se reenvia ao painel
    return s;
  }
  /* ---------- envio ao painel da equipe (aba "Pré-marcação") ----------
     Única escrita fora do navegador: chama SÓ a função pre_marcacao_registrar (grava o que o paciente escolheu; sem foto da carteirinha).
     Não chama Klingo e não dispara aviso. Se a rede falhar, a solicitação fica marcada (sinc=false) e é reenviada na próxima oportunidade. */
  const PAINEL_URL = 'https://nrvuynjwcgwpjdptkiay.supabase.co/rest/v1/rpc/pre_marcacao_registrar';
  const chaveNova = () => { try { return crypto.randomUUID().replace(/-/g, '') + Math.random().toString(36).slice(2); } catch { return String(Date.now()) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); } };
  async function enviarUma(s) {
    if (!s.chave) s.chave = chaveNova();
    const d = Object.assign({}, s.dados || {}), e = d.estado || {}; delete d.fotoCart; delete d.estado;
    // "busca" = o que a pessoa pediu, para a equipe consultar os horários livres no painel (mesma regra de pagador do marcacao.js)
    const pag = d.pagto === 'particular' ? 'Particular' : d.pagto === 'convenio' && d.convId && d.convId !== 'nao_sei' && !/^n[aã]o/i.test(String(d.convId)) ? (d.planoId ? d.convId + '#' + d.planoId : d.convId) : '';
    const med = e.medico && e.medico !== 'qualquer' ? { medicoId: String(e.medico), medicoNome: e.medicoNome || '' } : {};
    if (d.procId) d.busca = Object.assign({ procId: d.procId, pagador: pag }, med);
    const corpo = { protocolo: s.protocolo, chave: s.chave, tipo: s.tipo, status: s.status, motivo: s.motivo || d.motivo || '', venceEm: s.venceEm || null, dados: d, ...(real() ? { origem: 'piloto' } : {}) };   // em produção o prazo da pré-marcação é decidido pelo servidor
    const texto = JSON.stringify({ p: corpo });   // keepalive deixa o envio terminar mesmo que a página seja trocada pelo WhatsApp (limite do navegador: 64 KB)
    const r = await fetch(PAINEL_URL, { method: 'POST', headers: { apikey: PAINEL_KEY, Authorization: 'Bearer ' + PAINEL_KEY, 'Content-Type': 'application/json' }, body: texto, ...(texto.length < 60000 ? { keepalive: true } : {}) });
    if (!r.ok) throw new Error('painel ' + r.status);
  }
  /* Fila de envios: um de cada vez, na ordem. Cada chamada devolve uma promessa que termina quando a fila esvazia (sincronizarAgora espera por ela, com limite de tempo).
     Se o pedido mudou ENQUANTO o envio estava a caminho (ex.: o paciente abriu o WhatsApp logo depois de registrar), ele NÃO é marcado como enviado: a versão nova segue no próximo envio. */
  let fila = Promise.resolve();
  async function rodarEnvios() {
    for (const x of solicitacoes().filter((y) => y.sinc !== true && !y.zap).slice(0, 20)) {
      const versao = x.mudouEm || 0;
      try { await enviarUma(x); } catch { continue; }
      const l = solicitacoes(), a = l.find((y) => y.protocolo === x.protocolo);
      if (a) { a.chave = x.chave; if ((a.mudouEm || 0) === versao) a.sinc = true; gravar(K_SOL, l); }
    }
  }
  function sincronizar() { fila = fila.then(rodarEnvios, rodarEnvios).catch(() => {}); return fila; }
  // Espera o envio ao painel terminar, no máximo `ms` (para registrar ANTES de sair da página rumo ao WhatsApp, sem travar se a rede estiver ruim).
  const sincronizarAgora = (ms = 3000) => Promise.race([sincronizar(), espera(ms)]);
  setTimeout(sincronizar, 1500);
  setTimeout(() => modo(true), 100);

  /* ---------- status que vem do banco (SÓ LEITURA: função pre_marcacao_consultar) ----------
     O aparelho envia as chaves dos próprios pedidos e o banco devolve apenas o status de cada um (situação, fila da equipe, prazo).
     Não volta nome, telefone, e-mail nem as anotações internas da equipe. Falha de rede: mantém o que já está na tela. */
  const CONSULTA_URL = 'https://nrvuynjwcgwpjdptkiay.supabase.co/rest/v1/rpc/pre_marcacao_consultar';
  // Do status que o paciente enviou (situacao) + o que a equipe fez (fila) para o status mostrado na tela.
  function statusMostrado(r) {
    const sit = String(r.situacao || ''), fila = String(r.fila || '');
    if (!sit) return null;                                   // linha antiga sem status: não mexe
    if (sit === 'vencido') return { status: 'vencido', equipe: false };
    if (sit === 'aguardando_equipe' || sit === 'aviso_equipe') {   // só pedidos abertos mudam pela equipe; marcação e cancelamento ficam como estão
      if (fila === 'resolvido') return { status: 'resolvido_equipe', equipe: false };
      if (fila === 'descartado') return { status: 'encerrado_equipe', equipe: false };
      return { status: sit, equipe: fila === 'em_contato' };
    }
    return { status: sit, equipe: false };
  }
  // Conferência com o Klingo (marcação REAL): se a clínica cancelou direto na agenda, o servidor acerta o banco e a consulta abaixo traz o "cancelado".
  // No máximo 1 vez por minuto por aparelho; falha de rede ou de acesso é ignorada (a tela segue com o último estado conhecido).
  let ultimaConf = 0;
  async function conferirKlingo() {
    if (!real() || Date.now() - ultimaConf < 60000) return;
    const dev = aparelho(); if (!dev) return;
    const pessoas = [...new Set(solicitacoes().filter((x) => x.real && x.status === 'marcado' && x.real.pessoa).map((x) => x.real.pessoa))];
    if (!pessoas.length) return;
    ultimaConf = Date.now();
    for (const pessoa of pessoas) { try { await chamarKlingo({ acao: 'conferir', token: dev, pessoa }, false); } catch { /* ignora */ } }
  }
  /* ---------- marcações feitas pelo robô do WhatsApp (função pre_marcacao_zap_minhas) ----------
     O robô marca com um protocolo ZAP-… e uma chave que não é de nenhum aparelho, então estas marcações não estavam na lista do site.
     O servidor liga cada uma à conta (mesmo telefone, mesmo nome do paciente) e devolve só as que continuam marcadas. Aqui elas entram na lista como marcação real,
     para cancelar e remarcar pelas mesmas funções do site. Falha de rede ou de acesso: segue sem elas (nada some da tela). No máximo 1 consulta a cada 15 s. */
  const ZAP_URL = 'https://nrvuynjwcgwpjdptkiay.supabase.co/rest/v1/rpc/pre_marcacao_zap_minhas';
  let ultimaZap = 0;
  const catalogoDe = (consulta) => CATALOGO.find((p) => pid(p.id) === Number(consulta)) || null;
  async function buscarZap() {
    const dev = aparelho();
    if (!real() || !dev || Date.now() - ultimaZap < 15000) return 0;
    ultimaZap = Date.now();
    let d;
    try {
      const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
      try {
        const r = await fetch(ZAP_URL, { method: 'POST', headers: { apikey: PAINEL_KEY, Authorization: 'Bearer ' + PAINEL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: dev }), signal: ac.signal });
        if (!r.ok) return 0;
        d = await r.json();
      } finally { clearTimeout(t); }
    } catch { return 0; }
    if (!d || d.ok !== true || !Array.isArray(d.itens)) return 0;
    const l = solicitacoes(); let novas = 0;
    for (const it of d.itens.slice(0, 20)) {
      const proto = String(it.protocolo || '').toUpperCase(), chave = String(it.chave || ''), pessoa = String(it.pessoa || '');
      if (!/^ZAP-[A-Z0-9-]{3,36}$/.test(proto) || chave.length < 16 || chave.length > 80 || !pessoa || !/^\d{4}-\d{2}-\d{2}$/.test(String(it.data || '').slice(0, 10)) || !/^\d{2}:\d{2}/.test(String(it.hora || ''))) continue;
      if (l.some((x) => x.protocolo === proto)) continue;
      const cat = catalogoDe(it.consulta), pag = String(it.pagador || '').trim(), particular = !pag || /^particular$/i.test(pag);
      const dados = { procId: cat ? cat.id : '', procNome: cat ? cat.nome : 'Consulta', pagto: particular ? 'particular' : 'convenio', convenio: particular ? '' : bonito(pag.split('#')[0]), convId: particular ? '' : pag.split('#')[0],
        plano: particular ? '' : 'Plano do seu cadastro', planoId: '', carteirinha: true, pagadorServidor: particular ? 'Particular' : pag,
        slot: { data: String(it.data).slice(0, 10), hora: String(it.hora).slice(0, 5), profissional: it.profissional ? bonito(it.profissional) : '', unidade: it.unidade ? bonito(it.unidade) : '' } };
      l.unshift({ protocolo: proto, chave, criadoEm: new Date().toISOString(), status: 'marcado', tipo: 'marcacao', motivo: '', remarcacoes: Number.isInteger(it.remarcacoes) ? it.remarcacoes : 0, venceEm: null, sinc: true, zap: true, zapNome: it.nome ? bonito(String(it.nome)) : '', zapDupla: it.dupla === true, novo: true,
        real: { pessoa, voucher: '', primeira: false }, dados });
      novas++;
    }
    if (novas) gravar(K_SOL, l);
    return novas;
  }
  let consultando = null;
  function atualizarStatus() {
    if (consultando) return consultando;
    consultando = (async () => {
      await conferirKlingo();
      const novasZap = await buscarZap();   // marcações do robô do WhatsApp entram na lista antes de consultar o status
      const inicio = Date.now();
      const chaves = solicitacoes().filter((x) => x.chave && x.sinc === true).slice(0, 30).map((x) => x.chave);
      if (!chaves.length) return { ok: true, mudou: novasZap };
      let linhas;
      try {
        const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
        try {
          const r = await fetch(CONSULTA_URL, { method: 'POST', headers: { apikey: PAINEL_KEY, Authorization: 'Bearer ' + PAINEL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ p: { chaves } }), signal: ac.signal });
          if (!r.ok) throw new Error('status ' + r.status);
          linhas = await r.json();
        } finally { clearTimeout(t); }
        if (!Array.isArray(linhas)) throw new Error('resposta');
      } catch { return { ok: false, mudou: novasZap }; }
      const porProto = new Map(linhas.map((x) => [x.protocolo, x])), l = solicitacoes(); let mudou = 0;
      for (const s of l) {
        const r = porProto.get(s.protocolo); if (!r) continue;
        if (s.sinc !== true || (s.mudouEm && s.mudouEm > inicio)) continue;   // o paciente mexeu enquanto a consulta ia: a mudança dele vale mais
        const n = statusMostrado(r); if (!n) continue;
        let alterou = s.status !== n.status || !!s.equipe !== n.equipe;
        if (alterou) { s.status = n.status; s.equipe = n.equipe; }
        // O que o Klingo mostra (a equipe marcou direto lá, confirmou, atendeu, cancelou): vem do relatório lido pelo servidor.
        const kl = r.klingo && r.klingo.status ? { status: String(r.klingo.status), confirmacao: String(r.klingo.confirmacao || ''), origem: String(r.klingo.origem || '') } : null;
        if (JSON.stringify(s.klingo || null) !== JSON.stringify(kl)) { if (kl) s.klingo = kl; else delete s.klingo; alterou = true; }
        // A equipe agendou pelo painel: o horário escolhido por ela passa a ser o horário do pedido na tela do paciente.
        const ag = r.agendado;
        if (ag && n.status === 'marcado' && /^\d{4}-\d{2}-\d{2}$/.test(String(ag.data)) && /^\d{2}:\d{2}/.test(String(ag.hora))) {
          const d = s.dados || (s.dados = {}), at = d.slot || {};
          if (at.data !== ag.data || at.hora !== String(ag.hora).slice(0, 5) || (ag.medico && at.profissional !== ag.medico)) {
            d.slot = Object.assign({}, at, { data: ag.data, hora: String(ag.hora).slice(0, 5), profissional: ag.medico || at.profissional || '', local: ag.local || at.local || '', unidade: at.unidade || '' });
            d.pendencias = []; s.agendadoEquipe = true; alterou = true;
          }
        }
        if (alterou) { s.novo = true; mudou++; }
      }
      if (mudou) gravar(K_SOL, l);   // não mexe em "sinc": o que veio do banco não precisa ser enviado de volta
      return { ok: true, mudou: mudou + novasZap };
    })().finally(() => { consultando = null; });
    return consultando;
  }
  function marcarVisto() { const l = solicitacoes(); if (l.some((x) => x.novo)) { l.forEach((x) => { delete x.novo; }); gravar(K_SOL, l); } }

  // Apaga UM pedido já encerrado só da lista deste aparelho (não mexe no Klingo nem no painel da equipe).
  function solicitacaoRemover(proto) { const l = solicitacoes(), n = l.filter((x) => x.protocolo !== proto); if (n.length !== l.length) solicitacoesSalvar(n); return n.length !== l.length; }
  const solicitacoesApagarTudo = () => { try { localStorage.removeItem(K_SOL); } catch { /* ignora */ } };

  window.CSI_SIM = { definirRegraMedico, modo, modoReal: real, checarMedico, marcarReal, remarcarReal, cancelarReal, salvarDadosCadastro, catalogo, convenios, planos, medicos, medicosCadastro, disponibilidade, disponibilidadeMes, atendidos, nomeChave, marcar, avisoWhatsapp, whatsapp, whatsappLink, whatsappBonito, avisoPrazoHoras, config, configSalvar, configRestaurar, solicitacoes, solicitacaoAtualizar, solicitacaoRemover, sincronizarAgora, atualizarStatus, marcarVisto, solicitacoesApagarTudo, CATALOGO, iso };
})();
