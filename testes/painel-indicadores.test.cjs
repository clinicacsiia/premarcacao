// Aba "Indicadores" do painel: números, filtros e carregamento (respostas inventadas; sem rede).
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
const hojeBA = new Date().toLocaleString('sv-SE', { timeZone: 'America/Bahia' }).slice(0, 10), somaDias = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const iso = (diasAtras, h = 15) => `${somaDias(hojeBA, -diasAtras)}T${String(h).padStart(2, '0')}:00:00.000Z`;   // 15 h UTC = 12 h na Bahia, no mesmo dia
const base = { origem: 'piloto', fila: 'novo', tipo_ident: 'proprio', responsavel: '', email: '', pagamento: 'particular', convenio: '', plano: '', horario_local: '', periodo: '', dias: [], pendencias: [], motivo: '', carteirinha: false, obs: '', atendido_em: null, agendado_em: null, historico: [], proc_id: 'c-1132', pagador: 'Particular', telefone: '71999990000', horario_data: null, horario_hora: '', medico: '', klingo: null, vence_em: null };
const L = (o) => ({ ...base, criado_em: iso(0), atualizado_em: iso(0), nome_paciente: 'Fulano', consulta: 'Consulta com pediatra', ...o });
const LINHAS = [
  L({ id: '1', protocolo: 'P1', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', medico: 'MARIA SOUZA', criado_em: iso(0), horario_data: somaDias(hojeBA, 1), horario_hora: '10:00' }),
  L({ id: '2', protocolo: 'P2', tipo: 'pre_marcacao', situacao: 'marcado', fila: 'resolvido', agendado_em: iso(1), criado_em: iso(2), atendido_em: new Date(Date.parse(iso(2)) + 3600e3).toISOString(), pagador: 'Amil', medico: 'MARIA SOUZA' }),
  L({ id: '3', protocolo: 'P3', tipo: 'pre_marcacao', situacao: 'aguardando_equipe', fila: 'novo', criado_em: iso(1), vence_em: new Date(Date.now() + 5 * 3600e3).toISOString(), pagador: 'Amil' }),
  L({ id: '4', protocolo: 'P4', tipo: 'pre_marcacao', situacao: 'vencido', fila: 'descartado', criado_em: iso(3), consulta: 'Consulta com neuropediatra' }),
  L({ id: '5', protocolo: 'P5', tipo: 'marcacao', situacao: 'cancelado', fila: 'descartado', criado_em: iso(5) }),
  L({ id: '6', protocolo: 'P6', tipo: 'contato_whatsapp', situacao: 'aviso_equipe', fila: 'resolvido', criado_em: iso(4), atendido_em: new Date(Date.parse(iso(4)) + 3 * 3600e3).toISOString() }),
  L({ id: '7', protocolo: 'P7', tipo: 'pre_marcacao', situacao: 'cancelado', fila: 'novo', origem: 'teste', criado_em: iso(1) }),
  L({ id: '8', protocolo: 'P8', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', criado_em: iso(40) }),   // fora dos 30 dias, dentro dos 30 anteriores
];
async function cenario(linhas = LINHAS, falha) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
  const w = dom.window, log = { listar: [] };
  w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt', refresh: 'r', exp: Date.now() + 3600e3, email: 'eq@x.com' }));
  w.fetch = async (url, init) => {
    const u = String(url), corpo = init && init.body ? JSON.parse(init.body) : null, j = (d, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(d), json: async () => d });
    if (/rpc\/pre_marcacao_modo/.test(u)) return j({ teste: true, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 });
    if (/rpc\/pre_marcacao_listar/.test(u)) { log.listar.push(corpo.p.dias); if (falha && log.listar.length > 1) return j({ message: 'x' }, false, 500); return j(linhas.filter((r) => Date.parse(r.criado_em) > Date.now() - corpo.p.dias * 864e5 || r.fila === 'novo')); }
    return j({});
  };
  w.scrollTo = () => {}; w.eval(JS); await new Promise((r) => setTimeout(r, 100));
  return { w, log, doc: w.document, txt: (s) => w.document.querySelector(s).textContent.replace(/\s+/g, ' ') };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const clicar = async (c, sel, t) => { [...c.doc.querySelectorAll(sel)].find((b) => b.textContent.trim() === t).click(); await espera(60); };
const abrirInd = async (c) => { c.doc.getElementById('btIndic').click(); await espera(60); }, abrirPed = abrirInd;   // o mesmo botão do topo alterna as duas telas
const kpi = (c, rot) => { const k = [...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === rot); return k && k.querySelector('b').textContent; };
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('painel abre em Pedidos; Indicadores só aparece ao clicar na aba', async () => {
    const c = await cenario(); assert.equal(c.doc.getElementById('indicadores').hidden, true); assert.equal(c.doc.getElementById('paginaPedidos').hidden, false);
    assert.equal(c.doc.getElementById('visoes'), null, 'sem a faixa de abas: só o botão do topo'); assert.equal(c.doc.querySelector('.vaba'), null);
    await abrirInd(c); assert.equal(c.doc.getElementById('indicadores').hidden, false); assert.equal(c.doc.getElementById('paginaPedidos').hidden, true);
  });
  await t('botão "Indicadores" no topo abre o painel e vira "Pedidos" para voltar', async () => {
    const c = await cenario(); const b = c.doc.getElementById('btIndic'); assert.match(b.textContent, /Indicadores/); assert.equal(b.closest('header').className, 'topo');
    b.click(); await espera(60); assert.equal(c.doc.getElementById('indicadores').hidden, false); assert.match(b.textContent, /Pedidos/); assert.ok(c.doc.querySelector('.kpis'));
    b.click(); await espera(30); assert.equal(c.doc.getElementById('paginaPedidos').hidden, false); assert.match(b.textContent, /Indicadores/);
  });
  await t('botão "Indicadores" no topo abre o painel e vira "Pedidos" para voltar', async () => {
    const c = await cenario(); const b = c.doc.getElementById('btIndic'); assert.match(b.textContent, /Indicadores/); assert.equal(b.closest('header').className, 'topo');
    b.click(); await espera(60); assert.equal(c.doc.getElementById('indicadores').hidden, false); assert.match(b.textContent, /Pedidos/); assert.ok(c.doc.querySelector('.kpis'));
    b.click(); await espera(30); assert.equal(c.doc.getElementById('paginaPedidos').hidden, false); assert.match(b.textContent, /Indicadores/);
  });
  await t('30 dias, todos: conta pedidos, marcações, conversão, cancelados e vencidos', async () => {
    const c = await cenario(); await abrirInd(c);
    assert.equal(kpi(c, 'Pedidos recebidos'), '7');            // P8 (40 dias atrás) fica de fora
    assert.equal(kpi(c, 'Marcadas pelo paciente'), '1');
    assert.equal(kpi(c, 'Agendadas pela equipe'), '1');
    assert.equal(kpi(c, 'Pré-marcações que viraram horário'), '25%');   // 1 de 4 pré-marcações
    assert.equal(kpi(c, 'Canceladas'), '2'); assert.equal(kpi(c, 'Prazo encerrado'), '1');
    assert.match(kpi(c, 'Tempo até o 1º atendimento'), /^2 h 00 min$/);   // mediana de 1 h e 3 h
    assert.equal(kpi(c, 'Atendidos pela equipe'), '40%');       // 2 de 5 (pré-marcações e WhatsApp)
  });
  await t('compara com o período anterior (setas e valor anterior)', async () => {
    const c = await cenario(); await abrirInd(c);
    const d = (rot) => [...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === rot).querySelector('.delta').textContent;
    assert.match(d('Pedidos recebidos'), /▲ 600% · período anterior: 1/);   // 7 contra 1 (P8)
    assert.ok(c.log.listar.includes(61), 'pede também o período anterior ao banco');
  });
  await t('Ontem e Hoje: filtros de um dia, com comparação parcial para hoje', async () => {
    const c = await cenario(); await abrirInd(c);
    await clicar(c, '.chip', 'Ontem'); assert.equal(kpi(c, 'Pedidos recebidos'), '2'); assert.equal(c.doc.querySelector('.chip[aria-pressed="true"]').textContent, 'Ontem');
    await clicar(c, '.chip', 'Reais'); assert.equal(kpi(c, 'Pedidos recebidos'), '1');
    await clicar(c, '.chip', 'Todos'); await clicar(c, '.chip', 'Hoje'); assert.equal(kpi(c, 'Pedidos recebidos'), '1');
    const dl = [...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === 'Pedidos recebidos').querySelector('.delta').textContent;
    assert.equal(dl, 'ontem: 2');   // hoje ainda não acabou: só mostra o número de ontem, sem seta
    assert.match(c.doc.querySelector('.dash .bloco h3').textContent, /Pedidos por dia · 14 dias/);
  });
  await t('"Agora": fila, consultas de amanhã e atalho que abre a lista filtrada', async () => {
    const c = await cenario(); await abrirInd(c);
    assert.equal(kpi(c, 'Sem atendimento'), '1'); assert.equal(kpi(c, 'Consultas amanhã'), '1'); assert.equal(kpi(c, 'Próximos 7 dias'), '1'); assert.equal(kpi(c, 'Consultas hoje'), '0');
    await clicar(c, 'button.kpi span', 'Sem atendimento'); [...c.doc.querySelectorAll('button.kpi')].find((b) => b.textContent.includes('Sem atendimento')).click(); await espera(60);
    assert.equal(c.doc.getElementById('paginaPedidos').hidden, false); assert.match(c.txt('#resumo .num.sel'), /Novas/); assert.equal(c.doc.querySelectorAll('#lista .item').length, 1);
  });
  await t('filtro de origem: Reais ignora o teste; Teste mostra só o teste', async () => {
    const c = await cenario(); await abrirInd(c);
    await clicar(c, '.chip', 'Reais'); assert.equal(kpi(c, 'Pedidos recebidos'), '6');
    await clicar(c, '.chip', 'Teste'); assert.equal(kpi(c, 'Pedidos recebidos'), '1');
  });
  await t('período: 7 dias pede 30 ao banco (mínimo); 90 dias pede 180, traz o pedido antigo e agrupa por semana', async () => {
    const c = await cenario(); await abrirInd(c);
    await clicar(c, '.chip', '90 dias'); assert.ok(c.log.listar.includes(180)); assert.equal(kpi(c, 'Pedidos recebidos'), '8');
    assert.match(c.doc.querySelector('.dash .bloco h3').textContent, /por semana/);
    assert.match(c.txt('#indicadores'), /indisponível: passa de 180 dias/);
    await clicar(c, '.chip', '7 dias'); assert.equal(kpi(c, 'Pedidos recebidos'), '7');
    assert.match(c.doc.querySelector('.dash .bloco h3').textContent, /Pedidos por dia · 7 dias/);
  });
  await t('painel único: gráficos e rankings na mesma página, com tabela alternativa', async () => {
    const c = await cenario(); await abrirInd(c);
    const tit = [...c.doc.querySelectorAll('#indicadores h3')].map((x) => x.textContent);
    for (const e of ['Agora', 'Pedidos por dia', 'Consultas marcadas', 'Que horas os pedidos chegam', 'Pedidos por dia da semana', 'Situação dos pedidos', 'Tipos de consulta', 'Convênio', 'Médicas', 'Atendimentos por pessoa', 'Quem será atendido', 'Pendências']) assert.ok(tit.some((x) => x.startsWith(e)), 'falta: ' + e);
    assert.ok(c.doc.querySelectorAll('#indicadores details.tab-det').length >= 4); assert.ok(c.doc.querySelectorAll('#indicadores [data-dica]').length > 20);
    const txt = c.txt('#indicadores');
    assert.match(txt, /Consulta com pediatra6 · 86%/); assert.match(txt, /Amil2 · 29%/); assert.match(txt, /MARIA SOUZA2 · 100%/); assert.match(txt, /Aguardando a equipe/);
  });
  await t('sem pedidos no período: mensagem em vez de números', async () => {
    const c = await cenario([]); await abrirInd(c); assert.match(c.txt('#indicadores'), /Nenhum pedido neste período/);
  });
  await t('falha de rede ao carregar: avisa e deixa tentar de novo', async () => {
    const c = await cenario(LINHAS, true); await abrirInd(c); await espera(60);
    assert.match(c.txt('#indicadores'), /Não foi possível carregar os indicadores/);
  });
  await t('voltar para Pedidos mantém a lista e os filtros de sempre', async () => {
    const c = await cenario(); await abrirInd(c); await abrirPed(c);
    assert.equal(c.doc.getElementById('paginaPedidos').hidden, false); assert.ok(c.doc.querySelectorAll('#lista .item').length > 0);
  });
  console.log(`\n${n} testes dos indicadores passaram`);
  process.exit(process.exitCode || 0);
})();
