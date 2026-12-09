// Fase 2: a pré-marcação só se conclui com a mensagem enviada à clínica pelo WhatsApp (botão, mensagem pronta, "Você enviou?", pendência de envio).
// Rodar: npm i --no-save jsdom@24 && node testes/pre-marcacao-whatsapp-envio.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const IDENT = { tipo: 'adulto', nome: 'Alisson Cruz', telefone: '(71) 99264-1845', email: 'a@x.com', irmaos: [], acesso: null };
const CIENCIA = { em: 'x', emTexto: 'x', fuso: '', aparelho: 'x' };
const ESTADO = (extra = {}) => ({ ident: IDENT, passo: 'pagto', hist: [], tipo: 'consulta', procId: 'c-1132', procNome: 'Consulta com pediatra', procTipo: 'consulta', procAtivo: true, medico: 'qualquer', medicoNome: 'Tanto faz', preco: null, preparo: '', pagto: '', convId: '', convNome: '', plano: '', planoId: '', cart: { anexada: false, semAgora: false, foto: '' }, slot: null, semHorario: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null }, regras: false, retorno: false, remarcando: '', ...extra });
const diaFuturo = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const HORARIOS = [2, 3, 5, 9].flatMap((n) => [['08:00', 'ANA LIMA', 1], ['14:00', 'BRUNO REIS', 2]].map(([hora, p, id]) => ({ data: diaFuturo(n), hora, profissional: p, profissionalId: id, unidade: 'DESENVOAR' })));
const PRE_CONV = { pagto: 'convenio', convId: 'AMIL', convNome: 'Amil', plano: 'nao_sei' };
// pedido pendente (falta o produto): venceEm = daqui a `horas` horas (negativo = já venceu)
const SOLICITACAO = (horas, extra = {}) => ({ protocolo: 'TESTE-1', criadoEm: new Date().toISOString(), status: 'aguardando_equipe', tipo: 'pre_marcacao', motivo: 'Falta informar o produto do plano.', remarcacoes: 0, venceEm: new Date(Date.now() + horas * 3600e3).toISOString(),
  dados: { paciente: IDENT, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'convenio', convenio: 'Amil', convId: 'AMIL', plano: 'nao_sei', planoId: '', pendencias: ['Produto do plano', 'Médico(a) e horário'], pendIds: ['plano', 'medico_horario'],
    estado: ESTADO({ passo: 'resumo', ...PRE_CONV, pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA }, regras: true }) }, ...extra });

async function cenario({ estado, solicitacoes, abrir = true } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window;
  if (estado) w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(ESTADO(estado)));
  if (solicitacoes) w.localStorage.setItem('teste_marc_solicitacoes_v1', JSON.stringify(solicitacoes));
  w.fetch = async (url) => {
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j({ teste: true, whatsapp: '5571988887777', whatsapp_aviso_horas: 6 });
    if (/teste-opcoes-klingo/.test(url)) return j({ ok: true, convenios: ['AMIL'], consultasNaApi: [1132] });
    if (/teste-agenda-klingo/.test(url)) return j({ ok: true, estado: 'com_horarios', consultadoEm: new Date().toISOString(), horarios: HORARIOS });
    if (/teste-planos-klingo/.test(url)) return j({ ok: true, total: 2, itens: [{ valor: 'AMIL#1', rotulo: 'Amil 400' }, { valor: 'AMIL#2', rotulo: 'Amil 500' }] });
    if (/consulta_medicos/.test(url)) return j([]);
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  if (abrir) { w.CSI_MARCACAO.abrir(IDENT); await espera(150); }
  const doc = w.document;
  return { w, doc, texto: () => doc.getElementById('marc').textContent.replace(/\s+/g, ' '), aviso: () => { const e = doc.getElementById('marcAvisoPrazo'); return e.hidden ? '' : e.textContent.replace(/\s+/g, ' '); },
    pop: () => { const e = doc.getElementById('marcRetorno'); return e ? e.textContent.replace(/\s+/g, ' ') : ''; },
    botao: (t) => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes(t)), estado: () => JSON.parse(w.localStorage.getItem('teste_marc_estado_v1')) };
}
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };
const sol = (horas, extra = {}, dados = {}) => { const s = SOLICITACAO(horas, extra); s.dados = { ...s.dados, ...dados }; return s; };
const salva = (c) => JSON.parse(c.w.localStorage.getItem('teste_marc_solicitacoes_v1'))[0];
const msgDoLink = (c) => decodeURIComponent(c.doc.getElementById('marcZapBt').href.split('?text=')[1]);
(async () => {
  await t('Suas solicitações: pré-marcação sem envio mostra "falta enviar", o botão do WhatsApp com o número das configurações e o prazo', async () => {
    const c = await cenario({ solicitacoes: [sol(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.match(c.texto(), /Falta um passo: envie a mensagem para a clínica no WhatsApp/); assert.match(c.texto(), /Envie até/);
    const a = c.doc.getElementById('marcZapBt'); assert.ok(a.href.startsWith('https://wa.me/5571988887777?text=')); assert.equal(a.target, '_blank');
    assert.equal(c.doc.getElementById('marcZapPergunta').hidden, true, 'a pergunta só aparece depois de tocar no botão');
  });
  await t('a mensagem já vai pronta: protocolo, paciente, consulta, convênio e plano, pendências e motivo', async () => {
    const c = await cenario({ solicitacoes: [sol(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    const m = msgDoLink(c); assert.match(m, /PRÉ-MARCAÇÃO/); assert.match(m, /Protocolo: TESTE-1/); assert.match(m, /Paciente: Alisson Cruz/); assert.match(m, /Telefone: \(71\) 99264-1845/);
    assert.match(m, /Consulta: Consulta com pediatra/); assert.match(m, /Convênio Amil/); assert.match(m, /Ainda falta informar: Produto do plano; Médico\(a\) e horário/); assert.match(m, /Motivo da pré-marcação: Falta informar o produto do plano\./);
  });
  await t('tocar no botão mostra "Você enviou a mensagem?"; "Não enviei ainda" mantém a pendência', async () => {
    const c = await cenario({ solicitacoes: [sol(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    c.doc.getElementById('marcZapBt').click(); await espera(30); assert.equal(c.doc.getElementById('marcZapPergunta').hidden, false); assert.ok(salva(c).dados.whatsapp.abertoEm);
    c.doc.getElementById('marcZapNaoBt').click(); await espera(20); assert.equal(c.doc.getElementById('marcZapNao').hidden, false); assert.match(c.doc.getElementById('marcZapNao').textContent, /continua pendente/);
    assert.ok(!salva(c).dados.whatsapp.enviadoEm);
  });
  await t('"Sim, enviei" registra o envio, tira a pendência do envio e o pedido segue com a equipe', async () => {
    const c = await cenario({ solicitacoes: [sol(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    c.doc.getElementById('marcZapBt').click(); await espera(20); c.doc.getElementById('marcZapSim').click(); await espera(120);
    assert.ok(salva(c).dados.whatsapp.enviadoEm); assert.equal(c.doc.getElementById('marcZapBt'), null);
    assert.match(c.texto(), /Mensagem enviada/); assert.doesNotMatch(c.texto(), /Falta um passo: envie a mensagem/);
  });
  await t('pedido já enviado ou fora do prazo não pede a mensagem', async () => {
    const enviado = sol(5, {}, { pendencias: [], pendIds: [], whatsapp: { enviadoEm: new Date().toISOString() } }), vencido = sol(-1, { protocolo: 'TESTE-2' });
    const c = await cenario({ solicitacoes: [enviado, vencido] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.equal(c.doc.getElementById('marcZapBt'), null); assert.match(c.texto(), /Mensagem enviada · a equipe vai verificar a disponibilidade/);
  });
  await t('ao voltar ao link: o pop-up de pendência traz o botão do WhatsApp quando só falta enviar', async () => {
    const c = await cenario({ solicitacoes: [sol(5, {}, { pendencias: [], pendIds: [], estado: null })], abrir: false }); c.w.CSI_MARCACAO.avisarRetorno(); await espera(80);
    assert.match(c.pop(), /Você tem uma pré-marcação pendente/); assert.match(c.pop(), /enviar a mensagem no WhatsApp/); assert.ok(c.doc.querySelector('#marcRetorno #marcZapBt'));
  });
  await t('completar uma pré-marcação já enviada não perde o registro do envio', async () => {
    const c = await cenario({ solicitacoes: [sol(5, {}, { whatsapp: { enviadoEm: '2026-12-08T12:00:00.000Z' } })], abrir: false });
    c.w.CSI_SIM.solicitacaoAtualizar('TESTE-1', (x) => { const w0 = x.dados.whatsapp; x.dados = { ...x.dados, plano: 'AMIL#1' }; x.dados.whatsapp = w0; });
    assert.equal(salva(c).dados.whatsapp.enviadoEm, '2026-12-08T12:00:00.000Z');
  });
  await t('resumo: um botão só confirma a pré-marcação e abre o WhatsApp com a mensagem pronta', async () => {
    const c = await cenario({ estado: { passo: 'resumo', ...PRE_CONV, pre: { aceita: 'sim', periodo: 'manha', dias: [], ciencia: CIENCIA }, regras: true } });
    const aba = { location: { href: '' }, document: { body: {} }, fechada: false, close() { this.fechada = true; } }; c.w.open = () => aba;
    const b = c.doc.getElementById('marcConfirmar'); assert.match(b.textContent, /Confirmar e enviar no WhatsApp/);
    b.click(); await espera(2000);
    assert.match(aba.location.href, /^https:\/\/wa\.me\/5571988887777\?text=/); assert.equal(aba.fechada, false);
    assert.ok(salva(c).dados.whatsapp.abertoEm); assert.equal(c.doc.getElementById('marcZapPergunta').hidden, false);
  });
  await t('com foto da carteirinha: a mensagem avisa e a tela pede para anexar no WhatsApp; sem foto, nada disso', async () => {
    const com = await cenario({ solicitacoes: [sol(5, {}, { carteirinha: true })] }); com.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.match(msgDoLink(com), /Foto da carteirinha: vou enviar aqui/); assert.match(com.doc.getElementById('marcZapFoto').textContent, /clipe/);
    const sem = await cenario({ solicitacoes: [sol(5)] }); sem.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.doesNotMatch(msgDoLink(sem), /carteirinha: vou/); assert.equal(sem.doc.getElementById('marcZapFoto'), null);
  });
  console.log(`\n${n} testes ok`);
  process.exit(process.exitCode || 0);
})();
