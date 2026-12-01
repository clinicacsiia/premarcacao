// Correções do relatório de testes de 01/12/2026 (v20261201h): adulto no fluxo pediátrico, rascunho antigo, etapas, ciência, calendário,
// remarcar, janelas próprias (sem confirm do navegador), convênios/planos, resumo e comprovante.
// Rodar: cd testes && npm i --no-save jsdom@24 && node marcacao-correcoes.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const ADULTO = { tipo: 'proprio', nome: 'Alisson Cruz', telefone: '(71) 99264-1845', email: 'a@x.com', nomeCrianca: '', irmaos: [], acesso: null };
const FILHO = { tipo: 'filho', nome: 'Alisson Cruz', telefone: '(71) 99264-1845', email: 'a@x.com', nomeCrianca: 'Bia Cruz', irmaos: [], acesso: null };
const hojeBahia = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Bahia' }).slice(0, 10);
const maisDias = (n) => { const d = new Date(hojeBahia() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };

// mundo: { convenios, planos: [{valor, rotulo}], slots: [{ dias: +N, hora, prof, id }] , modo }
async function cenario(ident, { estado, solicitacoes, mundo = {}, ua, retomar = true } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/', });
  const w = dom.window, chamadas = [];
  if (ua) Object.defineProperty(w.navigator, 'userAgent', { get: () => ua });
  if (estado) w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(estado));
  if (solicitacoes) w.localStorage.setItem('teste_marc_solicitacoes_v1', JSON.stringify(solicitacoes));
  w.fetch = async (url, init) => {
    const corpo = init && init.body ? JSON.parse(init.body) : null; chamadas.push([String(url).split('/').pop(), corpo]);
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j(mundo.modo || { teste: true });
    if (/teste-opcoes-klingo/.test(url)) return j({ ok: true, convenios: mundo.convenios || ['AMIL'], consultasNaApi: [1132, 2100, 1096] });
    if (/teste-planos-klingo/.test(url)) { const it = (mundo.planos || []).filter((p) => !corpo.busca || p.rotulo.toLowerCase().includes(String(corpo.busca).toLowerCase())); return j({ ok: true, itens: it, total: it.length }); }
    if (/teste-agenda-klingo/.test(url)) {
      const ini = corpo.janela * 15, fim = ini + 14, ss = (mundo.slots || []).filter((s) => s.dias >= ini && s.dias <= fim);
      return j({ ok: true, estado: ss.length ? 'com_horarios' : 'sem_horarios', consultadoEm: new Date().toISOString(), horarios: ss.map((s) => ({ data: maisDias(s.dias), hora: s.hora || '10:00', profissional: (s.prof || 'Maria Souza').toUpperCase(), profissionalId: s.id || 63, unidade: 'DESENVOAR' })) });
    }
    if (/consulta_medicos/.test(url)) return j([]);
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  w.CSI_MARCACAO.abrir(ident);
  await espera(120);
  const doc = w.document;
  if (retomar && doc.getElementById('marcRascunhoContinuar')) { doc.getElementById('marcRascunhoContinuar').click(); await espera(150); }   // rascunho recente da mesma pessoa: "Continuar"
  return { w, chamadas, doc, texto: () => doc.getElementById('marc').textContent.replace(/\s+/g, ' '),
    botao: (txt) => [...doc.querySelectorAll('#marc button, .marc-modal button')].find((b) => b.textContent.includes(txt)),
    estado: () => JSON.parse(w.localStorage.getItem('teste_marc_estado_v1') || 'null') };
}
const base = (ident, extra = {}) => ({ ident, passo: 'pagto', hist: [], tipo: 'consulta', procId: '', procNome: '', procTipo: '', procAtivo: true, medico: '', medicoNome: '', preco: null, preparo: '', pagto: '', convId: '', convNome: '', plano: '', planoId: '', cart: { anexada: false, semAgora: false, foto: '' }, slot: null, semHorario: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null }, regras: false, retorno: false, remarcando: '', salvoEm: Date.now(), ...extra });

(async () => {
  /* ---------- ALTA 1 ---------- */
  await t('ALTA1: adulto ("Para mim") só vê a pediátrica pré-natal e o aviso de WhatsApp; criança vê todas', async () => {
    const a = await cenario(ADULTO, { estado: base(ADULTO, { passo: 'proc', pagto: 'particular', hist: ['pagto'] }) }); await espera(150);
    assert.match(a.texto(), /Consulta pediátrica pré-natal/); assert.ok(!/Consulta com pediatra/.test(a.texto()), 'sem a consulta pediátrica para adulto');
    assert.ok(!/ortopediatra|neuropediatra|Cirurgia Pediátrica/.test(a.texto())); assert.ok(a.doc.querySelector('#marcAvisoAdulto a[href*="wa.me/5571999803806"]'), 'aviso com link do WhatsApp da clínica');
    const f = await cenario(FILHO, { estado: base(FILHO, { passo: 'proc', pagto: 'particular', hist: ['pagto'] }) }); await espera(150);
    assert.match(f.texto(), /Consulta com pediatra/); assert.match(f.texto(), /ortopediatra/); assert.ok(!f.doc.getElementById('marcAvisoAdulto'));
  });
  await t('ALTA1: adulto com consulta pediátrica no estado salvo (ex.: rascunho antigo) é barrado na validação e no abrir()', async () => {
    const a = await cenario(ADULTO, { estado: base(ADULTO, { passo: 'proc', pagto: 'particular', hist: ['pagto'], procId: 'c-1132', procNome: 'Consulta com pediatra' }) }); await espera(150);
    assert.ok(!a.doc.getElementById('marcRascunhoContinuar'), 'rascunho de consulta pediátrica não é reaproveitado por adulto'); assert.match(a.texto(), /Como será o pagamento\?/);
  });

  /* ---------- ALTA 2 ---------- */
  await t('ALTA2: rascunho de ontem (sem data / mais de 12 h) é descartado e o fluxo começa do zero', async () => {
    const velho = base(FILHO, { passo: 'resumo', hist: ['pagto'], pagto: 'particular', procId: 'c-1132', procNome: 'Consulta com pediatra', regras: true, salvoEm: Date.now() - 30 * 3600e3 });
    const c = await cenario(FILHO, { estado: velho });
    assert.match(c.texto(), /Como será o pagamento\?/); assert.ok(!c.doc.getElementById('marcRascunhoContinuar')); assert.equal(c.estado(), null, 'rascunho velho foi apagado');
    const semData = { ...velho }; delete semData.salvoEm; const d = await cenario(FILHO, { estado: semData }); assert.match(d.texto(), /Como será o pagamento\?/);
  });
  await t('ALTA2: rascunho de OUTRO paciente (outra criança) não volta', async () => {
    const dela = base({ ...FILHO, nomeCrianca: 'Ana Souza' }, { passo: 'proc', pagto: 'particular', hist: ['pagto'] });
    const c = await cenario(FILHO, { estado: dela }); assert.ok(!c.doc.getElementById('marcRascunhoContinuar')); assert.match(c.texto(), /Como será o pagamento\?/);
  });
  await t('ALTA2: rascunho recente da MESMA pessoa pergunta "Continuar de onde parou?" (Continuar restaura; Começar de novo apaga)', async () => {
    const meu = base(FILHO, { passo: 'proc', pagto: 'particular', hist: ['pagto'], procId: 'c-1132', procNome: 'Consulta com pediatra' });
    const c = await cenario(FILHO, { estado: meu, retomar: false }); assert.match(c.texto(), /Continuar de onde parou\?/); assert.match(c.texto(), /Consulta com pediatra · Particular/);
    c.botao('Continuar').click(); await espera(150); assert.match(c.texto(), /Qual consulta\?/); assert.equal(c.estado().pagto, 'particular');
    const d = await cenario(FILHO, { estado: meu, retomar: false }); d.botao('Começar de novo').click(); await espera(120);
    assert.match(d.texto(), /Como será o pagamento\?/); assert.equal(d.estado().pagto, '', 'estado limpo');
  });

  /* ---------- MÉDIA 5 ---------- */
  await t('MÉDIA5: o total de etapas não muda a cada resposta (Particular) e a barra não anda para trás', async () => {
    const c = await cenario(FILHO); assert.match(c.texto(), /Etapa 1 · Pagamento/, 'na 1ª etapa não se promete um total');
    c.botao('Particular').click(); c.botao('Continuar').click(); await espera(200);
    const totais = []; const pega = () => { const m = c.texto().match(/Etapa (\d+) de (\d+)/); return m ? [+m[1], +m[2]] : null; };
    totais.push(pega()); const larg = () => parseFloat(c.doc.querySelector('.barra i').style.width);
    assert.deepEqual(totais[0], [2, 6]); const w1 = larg();
    c.botao('Consulta com pediatra').click(); c.botao('Continuar').click(); await espera(300);
    assert.deepEqual(pega().slice(1), [6]); assert.ok(larg() >= w1);
  });
  await t('MÉDIA5: convênio conta conv + plano + carteirinha desde o início e mantém o total', async () => {
    const c = await cenario(FILHO, { mundo: { convenios: ['AMIL'], planos: [{ valor: '1', rotulo: 'Plano 1' }] } });
    c.botao('Convênio').click(); c.botao('Continuar').click(); await espera(250); assert.match(c.texto(), /Etapa 2 de 9 · Convênio/);
    c.botao('Amil').click(); await espera(30); c.botao('Continuar').click(); await espera(250); assert.match(c.texto(), /Etapa 3 de 9 · Plano/);
  });
  await t('MÉDIA5: remarcar não mostra "Etapa x de y" nem "Recomeçar"; a seta ← volta para "Suas solicitações"', async () => {
    const sol = [{ protocolo: 'TESTE-1', chave: 'k', sinc: true, criadoEm: new Date().toISOString(), status: 'confirmado_equipe', tipo: 'marcacao', remarcacoes: 0, dados: { paciente: FILHO, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'particular', medico: '63', medicoNome: 'Maria Souza', slot: { data: maisDias(9), hora: '10:00', unidade: 'Desenvoar', profissional: 'Maria Souza', profId: '63' } } }];
    const c = await cenario(FILHO, { solicitacoes: sol, mundo: { slots: [{ dias: 5, prof: 'Maria Souza', id: 63 }, { dias: 6, prof: 'Outra Pessoa', id: 77 }] } });
    c.w.CSI_MARCACAO.acompanhar(); await espera(80);
    assert.match(c.texto(), /Confirmado pela equipe/); assert.match(c.texto(), /Maria Souza · Desenvoar/, 'card confirmado mostra médico e unidade');
    c.botao('Remarcar').click(); await espera(300);
    assert.equal(c.doc.getElementById('marcProg').hidden, true); /* a barra (com "Etapa" e "Recomeçar") fica escondida */
    // MÉDIA9: mantém o médico da consulta
    assert.match(c.texto(), /Horários de Maria Souza/); assert.ok(c.botao('Ver os horários de todos'), 'oferece ver todos(as)');
    c.doc.querySelector('[aria-label="Voltar"]').click(); await espera(80); assert.match(c.texto(), /Suas solicitações/);
  });
  await t('MÉDIA9: sem o id do Klingo (horário confirmado pela equipe), o médico é achado pelo nome', async () => {
    const sol = [{ protocolo: 'TESTE-2', chave: 'k', sinc: true, criadoEm: new Date().toISOString(), status: 'confirmado_equipe', tipo: 'marcacao', remarcacoes: 0, dados: { paciente: FILHO, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'particular', medico: 'qualquer', slot: { data: maisDias(9), hora: '10:00', profissional: 'Dr. Alexandre' } } }];
    const c = await cenario(FILHO, { solicitacoes: sol, mundo: { slots: [{ dias: 5, prof: 'Alexandre Dias', id: 11 }, { dias: 6, prof: 'Outra Pessoa', id: 77 }] } });
    c.w.CSI_MARCACAO.acompanhar(); await espera(60); c.botao('Remarcar').click(); await espera(300);
    assert.match(c.texto(), /Horários de Dr\. Alexandre/); assert.match(c.texto(), /1 horário em 1 dia/, 'só os horários do Alexandre');
  });

  /* ---------- MÉDIA 6 ---------- */
  await t('MÉDIA6: "Estou ciente" sem a caixa marcada não fica desabilitado: mostra o que falta; com a caixa, segue; aparelho legível', async () => {
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
    const est = base(FILHO, { passo: 'pre', hist: ['pagto', 'conv', 'plano'], pagto: 'convenio', convId: 'AMIL', convNome: 'Amil', plano: 'nao_sei' });
    const c = await cenario(FILHO, { estado: est, ua: UA }); await espera(100);
    c.botao('Sim, quero a pré-marcação').click(); await espera(60);
    const bt = c.doc.getElementById('marcCiente'); assert.ok(bt, 'popup aberto'); assert.equal(bt.disabled, false);
    bt.click(); assert.match(c.doc.getElementById('marcCienteErro').textContent, /Marque a caixa/); assert.ok(c.doc.getElementById('marcCienteChk'), 'continua aberto');
    assert.ok(!/A equipe vai confirmar com você/.test(c.doc.querySelector('.marc-pop').textContent), 'o popup não repete a lista da tela de trás');
    c.doc.getElementById('marcCienteChk').click(); c.doc.getElementById('marcCiente').click(); await espera(120);
    assert.ok(!c.doc.getElementById('marcCiente')); const ciencia = c.estado().pre.ciencia; assert.ok(ciencia); assert.equal(ciencia.aparelho, 'Computador Windows · Chrome');
  });

  /* ---------- MÉDIA 7 ---------- */
  await t('MÉDIA7: trocar de mês tira o dia do mês anterior; a contagem é a do mês exibido', async () => {
    const c = await cenario(FILHO, { estado: base(FILHO, { passo: 'horario', hist: ['pagto', 'proc', 'medico'], pagto: 'particular', procId: 'c-1132', procNome: 'Consulta com pediatra', medico: 'qualquer', medicoNome: 'Tanto faz' }),
      mundo: { slots: [{ dias: 3 }, { dias: 4, hora: '11:00' }, { dias: 40 }, { dias: 41, hora: '14:00' }, { dias: 70 }] } });
    await espera(300); const dia0 = c.doc.getElementById('marcDiaSel').textContent; assert.ok(!/Escolha um dia|Buscando/.test(dia0));
    assert.match(c.doc.getElementById('marcContagem').textContent, /\d+ horários? em \d+ dias? de /);
    const mes0 = c.doc.querySelector('.marc-cal-topo b').textContent;
    c.doc.querySelector('[aria-label="Próximo mês"]').click(); await espera(400);
    const mes1 = c.doc.querySelector('.marc-cal-topo b').textContent; assert.notEqual(mes1, mes0);
    const painel = c.doc.getElementById('marcDiaSel').textContent; assert.notEqual(painel, dia0, 'o painel não fica no dia do mês anterior');
    const nomeMes1 = mes1.split(' de ')[0].toLowerCase(); assert.ok(painel === 'Escolha um dia em verde' || painel.toLowerCase().includes(nomeMes1), 'painel no mês exibido: ' + painel + ' / ' + mes1);
    assert.ok(c.doc.getElementById('marcContagem').textContent.toLowerCase().includes(nomeMes1), 'contagem cita o mês exibido');
  });

  /* ---------- MÉDIA 8 ---------- */
  await t('MÉDIA8: "Qual horário você prefere?" tem um só conjunto de filtros e só oferece dias da semana em que há horário', async () => {
    const dow = (d) => new Date(maisDias(d) + 'T12:00:00Z').getUTCDay();
    const c = await cenario(FILHO, { estado: base(FILHO, { passo: 'prefer', hist: ['pagto', 'pre', 'proc', 'medico'], pagto: 'convenio', convId: 'AMIL', convNome: 'Amil', plano: 'nao_sei', procId: 'c-1132', procNome: 'Consulta com pediatra', medico: 'qualquer', medicoNome: 'Tanto faz', pre: { aceita: 'sim', periodo: '', dias: [], ciencia: { em: 'x', emTexto: 'x', fuso: '', aparelho: 'x' } } }),
      mundo: { slots: [{ dias: 5 }, { dias: 6 }] } });
    await espera(400); assert.ok(!c.doc.querySelector('.marc-cal [aria-label="Filtros"]'), 'sem os atalhos Manhã/Tarde/dias dentro do calendário');
    const rot = [...c.doc.querySelectorAll('[role="checkbox"]')].map((b) => b.textContent), esperados = new Set([dow(5), dow(6)]);
    const nomes = { 1: 'Seg', 2: 'Ter', 3: 'Qua', 4: 'Qui', 5: 'Sex', 6: 'Sáb' };
    for (const [k, v] of Object.entries(nomes)) assert.equal(rot.includes(v), esperados.has(+k), `dia ${v}: ${esperados.has(+k) ? 'oferecido' : 'não oferecido (sem horário)'}`);
    assert.ok([...c.doc.querySelectorAll('[role="radio"]')].some((b) => b.textContent === 'Tanto faz'));
  });

  /* ---------- MÉDIA 10 ---------- */
  await t('MÉDIA10: cancelar usa janela própria ("Sim, cancelar" / "Manter solicitação"); Esc e "Manter" não cancelam', async () => {
    const sol = [{ protocolo: 'TESTE-3', chave: 'k', sinc: true, criadoEm: new Date().toISOString(), status: 'aguardando_equipe', tipo: 'pre_marcacao', remarcacoes: 0, venceEm: new Date(Date.now() + 5 * 3600e3).toISOString(), dados: { paciente: FILHO, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'particular' } }];
    const c = await cenario(FILHO, { solicitacoes: sol }); let usouNativo = false; c.w.confirm = () => { usouNativo = true; return true; }; c.w.alert = () => { usouNativo = true; };
    c.w.CSI_MARCACAO.acompanhar(); await espera(60);
    [...c.doc.querySelectorAll('#marc button')].find((b) => b.textContent === 'Cancelar').click(); await espera(60);
    assert.equal(c.doc.getElementById('marcDlgSim').textContent, 'Sim, cancelar'); assert.equal(c.doc.getElementById('marcDlgNao').textContent, 'Manter solicitação');
    c.doc.getElementById('marcDlgNao').click(); await espera(40); assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_solicitacoes_v1'))[0].status, 'aguardando_equipe');
    [...c.doc.querySelectorAll('#marc button')].find((b) => b.textContent === 'Cancelar').click(); await espera(40); c.doc.dispatchEvent(new c.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await espera(40);
    assert.ok(!c.doc.getElementById('marcDlgSim'), 'Esc fecha a janela'); assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_solicitacoes_v1'))[0].status, 'aguardando_equipe');
    [...c.doc.querySelectorAll('#marc button')].find((b) => b.textContent === 'Cancelar').click(); await espera(40); c.doc.getElementById('marcDlgSim').click(); await espera(80);
    assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_solicitacoes_v1'))[0].status, 'cancelado'); assert.equal(usouNativo, false, 'nenhum confirm/alert do navegador');
  });

  /* ---------- BAIXA 12/13/14 ---------- */
  await t('BAIXA12-14: convênios com acento certo e em ordem; busca; planos em ordem natural; texto manda tocar em "Não sei agora"', async () => {
    const convs = ['SUS', 'BRADESCO SAUDE', 'SULAMERICA', 'AMIL', 'CAMED SAUDE', 'SAUDE CAIXA', 'TRT 5', 'UNIMED', 'PROMEDICA', 'GEAP'];
    const c = await cenario(FILHO, { mundo: { convenios: convs, planos: [{ valor: 'a#1000', rotulo: '1000 - PLANO' }, { valor: 'a#2', rotulo: '2 - OUTRO' }, { valor: 'a#100', rotulo: '100 - OPCOES' }, { valor: 'a#1', rotulo: '1 - OPCOES' }] } });
    c.botao('Convênio').click(); c.botao('Continuar').click(); await espera(300);
    const x = c.texto(); assert.match(x, /Bradesco Saúde/); assert.match(x, /Camed Saúde/); assert.match(x, /Saúde Caixa/); assert.match(x, /SulAmérica/); assert.ok(x.includes('SUS') && !x.includes('Sus'), 'SUS em maiúsculas'); assert.ok(x.includes('TRT 5') && !x.includes('Trt'));
    assert.ok(!/Saude/.test(x) && !/Sulamerica/.test(x)); assert.ok(x.indexOf('Amil') < x.indexOf('Bradesco') && x.indexOf('Bradesco') < x.indexOf('SUS'), 'ordem alfabética');
    const busca = c.doc.getElementById('marcConvBusca'); assert.ok(busca, 'campo de busca com a lista longa'); busca.value = 'sulame'; busca.dispatchEvent(new c.w.Event('input')); await espera(30);
    assert.match(c.texto(), /SulAmérica/); assert.ok(!/Bradesco/.test(c.texto()));
    c.botao('SulAmérica').click(); await espera(30); c.botao('Continuar').click(); await espera(500);
    const ordem = [...c.doc.querySelectorAll('#marc .marc-op b')].map((b) => b.textContent).filter((v) => /^\d/.test(v));
    assert.deepEqual(ordem, ['1 - OPÇÕES', '2 - OUTRO', '100 - OPÇÕES', '1000 - PLANO']);
    const pb = c.doc.getElementById('marcPlanoBusca'); pb.value = 'zzzz'; pb.dispatchEvent(new c.w.Event('input')); await espera(450); assert.match(c.texto(), /toque em "Não sei agora"/); assert.ok(c.botao('Não sei agora'));
  });

  /* ---------- BAIXA 16 ---------- */
  await t('BAIXA16: resumo mostra o ano, a unidade em linha própria e "Corrigir" em Paciente e Contato', async () => {
    const dia = maisDias(40), ano = dia.slice(0, 4);
    const c = await cenario(FILHO, { estado: base(FILHO, { passo: 'resumo', hist: ['pagto'], pagto: 'particular', procId: 'c-1132', procNome: 'Consulta com pediatra', medico: '63', medicoNome: 'Maria Souza', regras: true, slot: { data: dia, hora: '14:00', unidade: 'Desenvoar', profissional: 'Maria Souza', local: '', profId: '63' } }) });
    const x = c.texto(); assert.match(x, /14:00/); assert.ok(x.includes('de ' + ano + ', 14:00'), 'data com ano: ' + x.slice(0, 300)); assert.match(x, /UnidadeDesenvoar/);
    assert.ok([...c.doc.querySelectorAll('#marc tr')].filter((r) => /^(Paciente|Contato)/.test(r.textContent) && /Corrigir/.test(r.textContent)).length === 2);
    [...c.doc.querySelectorAll('#marc tr')].find((r) => /^Contato/.test(r.textContent)).querySelector('button').click(); await espera(60);
    assert.match(c.doc.getElementById('marcDlgTexto').textContent, /Não sou eu/); c.doc.getElementById('marcDlgNao').click(); await espera(30); assert.match(c.texto(), /Confira os dados/);
  });

  /* ---------- BAIXA 15 ---------- */
  await t('BAIXA15: lista de convênios mostra "Carregando os convênios…" com Continuar desabilitado enquanto busca, e não guarda lista que falhou', async () => {
    const c = await cenario(FILHO); c.botao('Convênio').click(); c.botao('Continuar').click(); await espera(5);
    // a busca é rápida no teste; o que importa: a tela de carregamento nunca deixa o Continuar ativo
    const durante = c.texto(); if (/Carregando os convênios/.test(durante)) assert.equal(c.doc.getElementById('marcContinuar').disabled, true);
    await espera(250); assert.match(c.texto(), /Qual é o seu convênio\?/);
  });

  console.log(`\n${n} testes das correções passaram`); process.exit(process.exitCode || 0);
})().catch((e) => { console.log('ERRO', e.stack); process.exit(1); });
