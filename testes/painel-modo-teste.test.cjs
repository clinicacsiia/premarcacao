const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js[^"]*"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
const amanha = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), agora = new Date().toISOString();
const base = { origem: 'teste', fila: 'novo', tipo_ident: 'proprio', responsavel: '', email: '', pagamento: 'particular', convenio: '', plano: '', horario_local: '', periodo: '', dias: [], pendencias: [], motivo: '', carteirinha: false, obs: '', atendido_em: null, agendado_em: null, historico: [], criado_em: agora, atualizado_em: agora, proc_id: 'c-1132', pagador: 'Particular', telefone: '71999990000' };
const LINHAS = [
  { ...base, id: 'a1', protocolo: 'CSI-REAL-1', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', nome_paciente: 'Ana Souza', consulta: 'Consulta com pediatra', medico: 'MARIA SOUZA', horario_data: amanha, horario_hora: '10:00', vence_em: null, klingo: { voucher: '9001', estado: 'marcado', remarcacoes: 0 } },
  { ...base, id: 'b2', protocolo: 'CSI-PRE-2', tipo: 'pre_marcacao', situacao: 'aguardando_equipe', nome_paciente: 'João Lima', consulta: 'Consulta com pediatra', medico: '', horario_data: null, horario_hora: '', vence_em: new Date(Date.now() + 20 * 3600e3).toISOString(), klingo: null },
];
async function cenario(papel) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
  const w = dom.window, log = { definir: [], klingo: [] }; let modo = { teste: true, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 };
  w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt-da-equipe', refresh: 'r', exp: Date.now() + 3600e3, email: 'eq@x.com' }));
  w.fetch = async (url, init) => {
    const u = String(url), corpo = init && init.body ? JSON.parse(init.body) : null, j = (d, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(d), json: async () => d });
    if (/rpc\/pre_marcacao_modo_definir/.test(u)) { log.definir.push(corpo); if (papel !== 'admin') return j({ code: '42501', message: 'Apenas administradores.' }, false, 403); modo = { ...modo, teste: corpo.p_teste }; return j(modo); }
    if (/rpc\/pre_marcacao_modo/.test(u)) return j(modo);
    if (/rpc\/papel_atual/.test(u)) return j(papel);
    if (/rpc\/pre_marcacao_listar/.test(u)) return j(LINHAS);
    if (/functions\/v1\/pre-marcacao-klingo/.test(u)) { log.klingo.push([corpo, init.headers.Authorization]); return j({ ok: true, cancelado: '9001' }); }
    return j({});
  };
  w.eval(JS); await new Promise((r) => setTimeout(r, 120));
  return { w, log, doc: w.document, txt: (s) => w.document.querySelector(s).textContent.replace(/\s+/g, ' '), modal: () => w.document.getElementById('modalC').textContent.replace(/\s+/g, ' ') };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const aba = async (c, nome) => { [...c.doc.querySelectorAll('.aba')].find((b) => b.textContent.startsWith(nome)).click(); await espera(30); };
const botao = (c, t) => [...c.doc.querySelectorAll('button')].find((b) => b.textContent.trim() === t);
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('começa em TESTE (título, subtítulo) e sem faixa de produção', async () => {
    const c = await cenario('admin'); assert.match(c.txt('#topoSub'), /TESTE/); assert.match(c.w.document.title, /\(TESTE\)/); assert.equal(c.doc.getElementById('faixaModo').hidden, true);
  });
  await t('administrador: Configurações -> só desliga depois de marcar "Entendi"', async () => {
    const c = await cenario('admin'); c.doc.getElementById('btConfig').click(); await espera(80);
    assert.match(c.modal(), /TESTE: o ambiente de teste está LIGADO/); botao(c, 'Desligar o ambiente de teste (marcar no Klingo)').click(); await espera(30);
    const bt = botao(c, 'Desligar o teste agora'); assert.equal(bt.disabled, true); assert.match(c.modal(), /marcar, cancelar e remarcar DE VERDADE/);
    c.doc.getElementById('chkEntendi').click(); assert.equal(bt.disabled, false); assert.equal(c.log.definir.length, 0, 'nada muda antes de confirmar');
    bt.click(); await espera(120);
    assert.deepEqual(c.log.definir.map((x) => x.p_teste), [false]); assert.equal(c.doc.getElementById('faixaModo').hidden, false); assert.match(c.txt('#faixaModo'), /PRODUÇÃO/);
    assert.match(c.txt('#topoSub'), /PRODUÇÃO/); assert.match(c.w.document.title, /\(PRODUÇÃO\)/); assert.equal(c.doc.getElementById('modal').hidden, true);
  });
  await t('administrador: em produção, "Ligar o teste" volta tudo ao normal', async () => {
    const c = await cenario('admin'); c.doc.getElementById('btConfig').click(); await espera(60); botao(c, 'Desligar o ambiente de teste (marcar no Klingo)').click(); await espera(20); c.doc.getElementById('chkEntendi').click(); botao(c, 'Desligar o teste agora').click(); await espera(100);
    c.doc.getElementById('btConfig').click(); await espera(80); assert.match(c.modal(), /PRODUÇÃO: o ambiente de teste está DESLIGADO/); botao(c, 'Ligar o ambiente de teste').click(); await espera(20); botao(c, 'Ligar o teste').click(); await espera(100);
    assert.deepEqual(c.log.definir.map((x) => x.p_teste), [false, true]); assert.equal(c.doc.getElementById('faixaModo').hidden, true); assert.match(c.txt('#topoSub'), /TESTE/);
  });
  await t('atendente: vê o estado mas não tem botão de desligar', async () => {
    const c = await cenario('atendente'); c.doc.getElementById('btConfig').click(); await espera(80);
    assert.match(c.modal(), /Só administradores podem ligar ou desligar/); assert.ok(!botao(c, 'Desligar o ambiente de teste (marcar no Klingo)'));
  });
  await t('marcação real na ficha: mostra o voucher e só oferece "Cancelar no Klingo" (sem agendar por cima)', async () => {
    const c = await cenario('admin'); await aba(c, 'Agendadas'); c.doc.querySelector('[data-id="a1"]').click(); await espera(80);
    const ag = c.txt('#blocoAgenda'); assert.match(ag, /Marcado no Klingo pelo paciente/); assert.match(ag, /Voucher 9001/); assert.ok(!/Agendar este horário/.test(ag)); assert.ok(!/Atualizar horários/.test(ag));
    assert.match(c.txt('#lista'), /Marcado no Klingo/);
  });
  await t('cancelar no Klingo: chama a função com o login da equipe, só pelo protocolo', async () => {
    const c = await cenario('admin'); await aba(c, 'Agendadas'); c.doc.querySelector('[data-id="a1"]').click(); await espera(60);
    botao(c, 'Cancelar no Klingo').click(); await espera(30); assert.match(c.modal(), /cancelada DE VERDADE no Klingo/);
    c.doc.getElementById('modalC').querySelector('.perigo').click(); await espera(120);
    assert.equal(c.log.klingo.length, 1); assert.deepEqual(c.log.klingo[0][0], { acao: 'cancelar_equipe', protocolo: 'CSI-REAL-1' }); assert.equal(c.log.klingo[0][1], 'Bearer jwt-da-equipe');
  });
  await t('pedido sem marcação real continua com o agendar de sempre; em produção avisa que NÃO lança no Klingo', async () => {
    const c = await cenario('admin'); c.doc.getElementById('btConfig').click(); await espera(60); botao(c, 'Desligar o ambiente de teste (marcar no Klingo)').click(); await espera(20); c.doc.getElementById('chkEntendi').click(); botao(c, 'Desligar o teste agora').click(); await espera(100);
    c.doc.querySelector('[data-id="b2"]').click(); await espera(60); assert.match(c.txt('#blocoAgenda'), /Registrar um horário à mão/);
  });
  console.log(`\n${n} testes do painel passaram`); process.exit(process.exitCode || 0);
})().catch((e) => { console.log('ERRO', e.stack); process.exit(1); });
