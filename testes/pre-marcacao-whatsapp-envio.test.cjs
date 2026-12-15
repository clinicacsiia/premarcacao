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
  w.registros = []; w.navegou = [];   // o que o site mandou ao painel e para onde saiu (o WhatsApp abre na mesma página: CSI_NAV no lugar de trocar o endereço)
  w.CSI_NAV = (u) => { w.navegou.push({ u, zapNoServidor: w.registros.map((r) => (r.dados || {}).whatsapp || null) }); };
  w.fetch = async (url, init) => {
    if (/pre_marcacao_registrar/.test(url)) { await espera(w.atrasoRegistrar || 0); w.registros.push(JSON.parse(init.body).p); return { ok: true, status: 200, json: async () => ({}) }; }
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
    assert.match(c.texto(), /Envio ainda não confirmado/); assert.match(c.texto(), /para a equipe poder ajudar/); assert.match(c.texto(), /Faça isso até .*senão a pré-marcação é cancelada/); assert.match(c.texto(), /Resolva o que falta sozinho \(a consulta é marcada\)/);
    const a = c.doc.getElementById('marcZapBt'); assert.ok(a.href.startsWith('https://wa.me/5571988887777?text=')); assert.ok(!a.target, 'abre na mesma página: aba nova podia ser bloqueada');
    assert.equal(c.doc.getElementById('marcZapPergunta').hidden, true, 'a pergunta só aparece depois de tocar no botão');
  });
  await t('a mensagem já vai pronta: protocolo, paciente, consulta, convênio e plano, pendências e motivo', async () => {
    const c = await cenario({ solicitacoes: [sol(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    const m = msgDoLink(c); assert.match(m, /PRÉ-MARCAÇÃO/); assert.match(m, /Protocolo: TESTE-1/); assert.match(m, /Paciente: Alisson Cruz/); assert.match(m, /Telefone: \(71\) 99264-1845/);
    assert.match(m, /Consulta: Consulta com pediatra/); assert.match(m, /Convênio Amil/); assert.match(m, /Ainda falta informar: Produto do plano; Médico\(a\) e horário/); assert.match(m, /Motivo da pré-marcação: Falta informar o produto do plano\./);
  });
  await t('a mensagem traz a data de nascimento (DD/MM/AAAA) do paciente; sem a data no cadastro, a linha não aparece', async () => {
    const com = await cenario({ solicitacoes: [sol(5, {}, { paciente: { ...IDENT, nascimento: '2019-03-07' } })] }); com.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.match(msgDoLink(com), /Paciente: Alisson Cruz\nData de nascimento: 07\/03\/2019\nTelefone: /);
    const sem = await cenario({ solicitacoes: [sol(5)] }); sem.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.doesNotMatch(msgDoLink(sem), /nascimento/);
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
    assert.match(c.texto(), /Você informou que enviou a mensagem/); assert.doesNotMatch(c.texto(), /Envio ainda não confirmado/);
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
  await t('resumo: um toque registra a pré-marcação, avisa o servidor que abriu o WhatsApp e SÓ ENTÃO sai da página (mesma página, sem aba nova)', async () => {
    const c = await cenario({ estado: { passo: 'resumo', ...PRE_CONV, pre: { aceita: 'sim', periodo: 'manha', dias: [], ciencia: CIENCIA }, regras: true } });
    let abriuAba = false; c.w.open = () => { abriuAba = true; return null; };
    const b = c.doc.getElementById('marcConfirmar'); assert.match(b.textContent, /Abrir WhatsApp para enviar/);
    b.click(); await espera(2000);
    assert.equal(abriuAba, false, 'não abre aba nova');
    assert.equal(c.w.navegou.length, 1); assert.match(c.w.navegou[0].u, /^https:\/\/wa\.me\/5571988887777\?text=/);
    assert.ok(c.w.navegou[0].zapNoServidor.some((z) => z && z.abertoEm), 'quando saiu da página, o servidor já sabia que o WhatsApp foi aberto');
    assert.ok(salva(c).dados.whatsapp.abertoEm); assert.equal(salva(c).sinc, true); assert.equal(c.doc.getElementById('marcZapPergunta').hidden, false);
  });
  await t('botão verde da tela de acompanhamento: também abre na mesma página, depois de o servidor receber a abertura', async () => {
    const c = await cenario({ solicitacoes: [sol(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    c.doc.getElementById('marcZapBt').click(); await espera(300);
    assert.equal(c.w.navegou.length, 1); assert.match(c.w.navegou[0].u, /^https:\/\/wa\.me\/5571988887777\?text=/);
    assert.ok(c.w.navegou[0].zapNoServidor.some((z) => z && z.abertoEm));
  });
  await t('sem rede: não trava (sai em até ~3 s) e o registro fica guardado para ser reenviado', async () => {
    const c = await cenario({ solicitacoes: [sol(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    c.w.atrasoRegistrar = 10000; const t0 = Date.now(); c.doc.getElementById('marcZapBt').click(); await espera(3400);
    assert.equal(c.w.navegou.length, 1); assert.ok(Date.now() - t0 < 4500); assert.ok(salva(c).dados.whatsapp.abertoEm); assert.equal(salva(c).sinc, false, 'ainda não chegou ao servidor: continua na fila');
  });
  await t('registrar e, logo depois, mudar o pedido (abriu o WhatsApp) não perde a mudança: o servidor recebe a versão nova', async () => {
    const c = await cenario({ abrir: false }); c.w.atrasoRegistrar = 150;
    const s0 = await c.w.CSI_SIM.marcar({ paciente: IDENT, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'particular', pendencias: [] }, { preMarcacao: true, motivo: 'Teste' });
    c.w.CSI_SIM.solicitacaoAtualizar(s0.protocolo, (y) => { y.dados.whatsapp = { abertoEm: '2026-12-09T10:00:00.000Z' }; });   // acontece com o primeiro envio ainda a caminho
    await c.w.CSI_SIM.sincronizarAgora(3000);
    const ultimo = c.w.registros[c.w.registros.length - 1]; assert.equal(ultimo.dados.whatsapp.abertoEm, '2026-12-09T10:00:00.000Z');
    assert.equal(salva(c).sinc, true);
  });
  await t('com foto da carteirinha: a mensagem avisa e a tela pede para anexar no WhatsApp; sem foto, nada disso', async () => {
    const com = await cenario({ solicitacoes: [sol(5, {}, { carteirinha: true })] }); com.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.match(msgDoLink(com), /Foto da carteirinha: vou enviar aqui/); assert.match(com.doc.getElementById('marcZapFoto').textContent, /clipe/);
    const sem = await cenario({ solicitacoes: [sol(5)] }); sem.w.CSI_MARCACAO.acompanhar(); await espera(120);
    const part = await cenario({ solicitacoes: [sol(5, {}, { pagto: 'particular' })] }); part.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.doesNotMatch(msgDoLink(sem), /carteirinha: vou/); assert.match(sem.doc.getElementById('marcZapFoto').textContent, /anexe os dados/);   // convênio sem foto: o aviso aparece, a mensagem não promete foto
    assert.equal(part.doc.getElementById('marcZapFoto'), null, 'particular: sem aviso');
  });
  console.log(`\n${n} testes ok`);
  process.exit(process.exitCode || 0);
})();
