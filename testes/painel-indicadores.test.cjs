// Aba "Indicadores" do painel: números, filtros e carregamento (respostas inventadas; sem rede).
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
const hoje = new Date(); const iso = (diasAtras, h = 15) => new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate() - diasAtras, h)).toISOString();
const base = { origem: 'piloto', fila: 'novo', tipo_ident: 'proprio', responsavel: '', email: '', pagamento: 'particular', convenio: '', plano: '', horario_local: '', periodo: '', dias: [], pendencias: [], motivo: '', carteirinha: false, obs: '', atendido_em: null, agendado_em: null, historico: [], proc_id: 'c-1132', pagador: 'Particular', telefone: '71999990000', horario_data: null, horario_hora: '', medico: '', klingo: null, vence_em: null };
const L = (o) => ({ ...base, criado_em: iso(0), atualizado_em: iso(0), nome_paciente: 'Fulano', consulta: 'Consulta com pediatra', ...o });
const LINHAS = [
  L({ id: '1', protocolo: 'P1', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', medico: 'MARIA SOUZA', criado_em: iso(0) }),
  L({ id: '2', protocolo: 'P2', tipo: 'pre_marcacao', situacao: 'marcado', fila: 'resolvido', agendado_em: iso(1), criado_em: iso(2), atendido_em: new Date(Date.parse(iso(2)) + 3600e3).toISOString(), pagador: 'Amil', medico: 'MARIA SOUZA' }),
  L({ id: '3', protocolo: 'P3', tipo: 'pre_marcacao', situacao: 'aguardando_equipe', fila: 'novo', criado_em: iso(1), vence_em: new Date(Date.now() + 5 * 3600e3).toISOString(), pagador: 'Amil' }),
  L({ id: '4', protocolo: 'P4', tipo: 'pre_marcacao', situacao: 'vencido', fila: 'descartado', criado_em: iso(3), consulta: 'Consulta com neuropediatra' }),
  L({ id: '5', protocolo: 'P5', tipo: 'marcacao', situacao: 'cancelado', fila: 'descartado', criado_em: iso(5) }),
  L({ id: '6', protocolo: 'P6', tipo: 'contato_whatsapp', situacao: 'aviso_equipe', fila: 'resolvido', criado_em: iso(4), atendido_em: new Date(Date.parse(iso(4)) + 3 * 3600e3).toISOString() }),
  L({ id: '7', protocolo: 'P7', tipo: 'pre_marcacao', situacao: 'cancelado', fila: 'novo', origem: 'teste', criado_em: iso(1) }),
  L({ id: '8', protocolo: 'P8', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', criado_em: iso(60) }),   // fora dos 30 dias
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
  w.eval(JS); await new Promise((r) => setTimeout(r, 100));
  return { w, log, doc: w.document, txt: (s) => w.document.querySelector(s).textContent.replace(/\s+/g, ' ') };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const clicar = async (c, sel, t) => { [...c.doc.querySelectorAll(sel)].find((b) => b.textContent.trim() === t).click(); await espera(60); };
const kpi = (c, rot) => { const k = [...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === rot); return k && k.querySelector('b').textContent; };
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('painel abre em Pedidos; Indicadores só aparece ao clicar na aba', async () => {
    const c = await cenario(); assert.equal(c.doc.getElementById('indicadores').hidden, true); assert.equal(c.doc.getElementById('paginaPedidos').hidden, false);
    assert.equal(c.doc.getElementById('vaba-pedidos').getAttribute('aria-selected'), 'true');
    await clicar(c, '.vaba', 'Indicadores'); assert.equal(c.doc.getElementById('indicadores').hidden, false); assert.equal(c.doc.getElementById('paginaPedidos').hidden, true);
  });
  await t('30 dias, todos: conta pedidos, marcações, conversão, cancelados e vencidos', async () => {
    const c = await cenario(); await clicar(c, '.vaba', 'Indicadores');
    assert.equal(kpi(c, 'Pedidos recebidos'), '7');            // P8 (60 dias atrás) fica de fora
    assert.equal(kpi(c, 'Marcadas pelo paciente'), '1');
    assert.equal(kpi(c, 'Agendadas pela equipe'), '1');
    assert.equal(kpi(c, 'Pré-marcações que viraram horário'), '25%');   // 1 de 4 pré-marcações
    assert.equal(kpi(c, 'Canceladas'), '2'); assert.equal(kpi(c, 'Prazo encerrado'), '1');
    assert.equal(kpi(c, 'Sem atendimento agora'), '1');         // só P3 (P7 é de teste mas já está cancelado)
    assert.match(kpi(c, 'Tempo até o 1º atendimento'), /^2 h 00 min$/);   // mediana de 1 h e 3 h
  });
  await t('filtro de origem: Reais ignora o teste; Teste mostra só o teste', async () => {
    const c = await cenario(); await clicar(c, '.vaba', 'Indicadores');
    await clicar(c, '.chip', 'Reais'); assert.equal(kpi(c, 'Pedidos recebidos'), '6');
    await clicar(c, '.chip', 'Teste'); assert.equal(kpi(c, 'Pedidos recebidos'), '1');
  });
  await t('período: 7 dias busca no banco com dias=7; 90 dias traz o pedido antigo', async () => {
    const c = await cenario(); await clicar(c, '.vaba', 'Indicadores');
    await clicar(c, '.chip', '90 dias'); assert.ok(c.log.listar.includes(90)); assert.equal(kpi(c, 'Pedidos recebidos'), '8');
    assert.match(c.doc.querySelector('.bloco h3').textContent, /por semana/);
    await clicar(c, '.chip', '7 dias'); assert.ok(c.log.listar.includes(7)); assert.equal(kpi(c, 'Pedidos recebidos'), '7');
    assert.match(c.doc.querySelector('.bloco h3').textContent, /por dia/);
  });
  await t('rankings: consulta, convênio e médica mais procurados', async () => {
    const c = await cenario(); await clicar(c, '.vaba', 'Indicadores');
    const txt = c.txt('#indicadores');
    assert.match(txt, /Consulta com pediatra6 · 86%/); assert.match(txt, /Amil2 · 29%/); assert.match(txt, /MARIA SOUZA2 · 100%/); assert.match(txt, /Aguardando a equipe/);
  });
  await t('sem pedidos no período: mensagem em vez de números', async () => {
    const c = await cenario([]); await clicar(c, '.vaba', 'Indicadores'); assert.match(c.txt('#indicadores'), /Nenhum pedido neste período/);
  });
  await t('falha de rede ao carregar: avisa e deixa tentar de novo', async () => {
    const c = await cenario(LINHAS, true); await clicar(c, '.vaba', 'Indicadores'); await espera(60);
    assert.match(c.txt('#indicadores'), /Não foi possível carregar os indicadores/);
  });
  await t('voltar para Pedidos mantém a lista e os filtros de sempre', async () => {
    const c = await cenario(); await clicar(c, '.vaba', 'Indicadores'); await clicar(c, '.vaba', 'Pedidos');
    assert.equal(c.doc.getElementById('paginaPedidos').hidden, false); assert.ok(c.doc.querySelectorAll('#lista .item').length > 0);
  });
  console.log(`\n${n} testes dos indicadores passaram`);
  process.exit(process.exitCode || 0);
})();
