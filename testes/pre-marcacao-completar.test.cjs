// Completar uma pré-marcação: vai direto ao que falta, confere o horário de novo e, se ele segue livre, pula para o resumo (sem repetir horário e condições).
// A foto da carteirinha NÃO é mais enviada pelo site: é pedida pelo WhatsApp depois da marcação e nunca trava a marcação.
// Rodar: npm i --no-save jsdom@24 && node testes/pre-marcacao-completar.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const IDENT = { tipo: 'adulto', nome: 'Alisson Cruz', telefone: '(71) 99264-1845', email: 'a@x.com', irmaos: [], acesso: null };
const CIENCIA = { em: 'x', emTexto: 'x', fuso: '', aparelho: 'x' };
const diaFuturo = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const HORARIOS = [2, 3, 5].flatMap((n) => [['08:00', 'ANA LIMA', 1], ['14:00', 'BRUNO REIS', 2]].map(([hora, p, id]) => ({ data: diaFuturo(n), hora, profissional: p, profissionalId: id, unidade: 'DESENVOAR' })));
const ESTADO = (extra = {}) => ({ ident: IDENT, passo: 'resumo', hist: [], tipo: 'consulta', procId: 'c-1132', procNome: 'Consulta com pediatra', procTipo: 'consulta', procAtivo: true, medico: 'qualquer', medicoNome: 'Tanto faz', preco: null, preparo: '', pagto: 'convenio', convId: 'AMIL', convNome: 'Amil', plano: 'Amil 400', planoId: 'AMIL#1', slot: null, semHorario: '', pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA }, regras: true, retorno: false, remarcando: '', ...extra });

async function cenario({ estado, solicitacoes, abrir = true, horarios = HORARIOS } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window;
  if (estado) w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(estado));
  if (solicitacoes) w.localStorage.setItem('teste_marc_solicitacoes_v1', JSON.stringify(solicitacoes));
  w.fetch = async (url) => {
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j({ teste: true });
    if (/teste-opcoes-klingo/.test(url)) return j({ ok: true, convenios: ['AMIL'], consultasNaApi: [1132] });
    if (/teste-agenda-klingo/.test(url)) return j({ ok: true, estado: 'com_horarios', consultadoEm: new Date().toISOString(), horarios });
    if (/teste-planos-klingo/.test(url)) return j({ ok: true, total: 2, itens: [{ valor: 'AMIL#1', rotulo: 'Amil 400' }, { valor: 'AMIL#2', rotulo: 'Amil 500' }] });
    if (/consulta_medicos/.test(url)) return j([]);
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  if (abrir) { w.CSI_MARCACAO.abrir(IDENT); await espera(150); }
  const doc = w.document;
  return { w, doc, texto: () => doc.getElementById('marc').textContent.replace(/\s+/g, ' '), botao: (t) => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes(t)), estado: () => JSON.parse(w.localStorage.getItem('teste_marc_estado_v1')) };
}
// o horário "como o site o enxerga" (mesma forma que a tela grava)
async function slotReal() {
  const c = await cenario({ abrir: false }); const r = await c.w.CSI_SIM.disponibilidade({ procId: 'c-1132', medico: 'qualquer', pagador: 'AMIL#1' });
  const d = r.dias[0], h = d.horarios[0]; return { data: d.data, hora: h.hora, unidade: h.unidade, profissional: h.profissional, local: h.local, profId: h.profId };
}
// pré-marcação pendente: falta só o produto do plano (o horário já tinha sido escolhido)
const SOL = (slot, ids = ['plano'], extra = {}) => ({ protocolo: 'TESTE-1', criadoEm: new Date().toISOString(), status: 'aguardando_equipe', tipo: 'pre_marcacao', motivo: 'x', remarcacoes: 0, venceEm: new Date(Date.now() + 5 * 3600e3).toISOString(),
  dados: { paciente: IDENT, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'convenio', convenio: 'Amil', convId: 'AMIL', plano: 'nao_sei', planoId: '', carteirinha: true, pendencias: ids.map((x) => ({ plano: 'Produto do plano', carteirinha: 'Foto da carteirinha' }[x])), pendIds: ids,
    estado: ESTADO({ plano: ids.includes('plano') ? 'nao_sei' : 'Amil 400', planoId: ids.includes('plano') ? '' : 'AMIL#1', slot, ...extra }) } });
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };

(async () => {
  const slot = await slotReal();
  await t('o site não pede mais foto da carteirinha: convênio + plano segue direto, sem tela de foto e sem virar pré-marcação', async () => {
    const c = await cenario({ estado: ESTADO({ passo: 'plano', plano: '', planoId: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null } }) }); await espera(200);
    c.botao('Amil 400').click(); await espera(60); c.botao('Continuar').click(); await espera(250);
    assert.doesNotMatch(c.texto(), /Foto da carteirinha|Tirar foto|Escolher da galeria/); assert.equal(c.doc.getElementById('marcFoto'), null);
    assert.doesNotMatch(c.texto(), /Quer deixar uma pré-marcação/); assert.match(c.texto(), /Etapa \d+ de \d+/);
  });
  await t('completar com o horário ainda livre: confere a agenda e vai DIRETO ao resumo (sem repetir horário nem condições)', async () => {
    const c = await cenario({ solicitacoes: [SOL(slot)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(100);
    c.botao('Completar agora').click(); await espera(250);
    assert.match(c.texto(), /Qual é o seu produto\?/);
    c.botao('Amil 400').click(); await espera(60); c.botao('Continuar').click(); await espera(300);
    assert.match(c.texto(), /Qual médico\(a\)\?/, 'trocar o plano muda a lista de médicos: pede o médico de novo');
    c.botao('Tanto faz').click(); await espera(60); c.botao('Continuar').click(); await espera(600);
    assert.match(c.texto(), /Confira os dados/); assert.match(c.texto(), /MARCAÇÃO/); assert.doesNotMatch(c.texto(), /PRÉ-MARCAÇÃO/);
    assert.match(c.doc.getElementById('marcResumoHorarioOk').textContent, /continua disponível/);
    assert.ok(c.botao('Confirmar marcação'));
    assert.match(c.doc.getElementById('marcResumoFoto').textContent, /foto da carteirinha pelo WhatsApp/);
  });
  await t('completar: confirmar vira marcação com o MESMO protocolo e a tela final manda a foto da carteirinha pelo WhatsApp', async () => {
    const c = await cenario({ solicitacoes: [SOL(slot, ['carteirinha'])] }); c.w.CSI_MARCACAO.acompanhar(); await espera(100);
    c.botao('Completar agora').click(); await espera(700);
    c.botao('Confirmar marcação').click(); await espera(900);
    assert.match(c.texto(), /Completado!/); assert.match(c.texto(), /TESTE-1/);
    const a = c.doc.getElementById('marcFotoZapBt'); assert.ok(a, 'botão do WhatsApp da foto');
    assert.match(a.href, /^https:\/\/wa\.me\//); const msg = decodeURIComponent(a.href.split('?text=')[1]);
    assert.match(msg, /foto da carteirinha/); assert.match(msg, /Protocolo: TESTE-1/); assert.match(msg, /Consulta com pediatra/);
    const s = c.w.CSI_SIM.solicitacoes().find((x) => x.protocolo === 'TESTE-1'); assert.equal(s.status, 'marcado'); assert.equal(s.tipo, 'marcacao');
  });
  await t('completar com o horário ocupado: volta à escolha do horário e avisa (não pula)', async () => {
    const c = await cenario({ solicitacoes: [SOL({ ...slot, data: diaFuturo(40) }, ['carteirinha'])] }); c.w.CSI_MARCACAO.acompanhar(); await espera(100);
    c.botao('Completar agora').click(); await espera(700);
    assert.match(c.texto(), /Escolha o dia e o horário/); assert.match(c.texto(), /não está mais disponível/);
  });
  await t('pedido antigo que só faltava a foto da carteirinha: "Completar agora" já confere o horário e vai ao resumo (não pede foto)', async () => {
    const c = await cenario({ solicitacoes: [SOL(slot, ['carteirinha'])] }); c.w.CSI_MARCACAO.acompanhar(); await espera(100);
    c.botao('Completar agora').click(); await espera(600);
    assert.doesNotMatch(c.texto(), /Foto da carteirinha\s*Envie/); assert.match(c.texto(), /Confira os dados/); assert.match(c.texto(), /MARCAÇÃO/);
    assert.ok(c.botao('Confirmar marcação'));
  });
  await t('pré-marcação com convênio: a mensagem do WhatsApp avisa que a foto vai na conversa e o resumo orienta o clipe', async () => {
    const c = await cenario({ estado: ESTADO({ passo: 'resumo', semHorario: 'x', plano: 'nao_sei', planoId: '' }) });
    assert.match(c.texto(), /toque no clipe/);
  });
  await t('particular: nenhuma menção à foto da carteirinha', async () => {
    const c = await cenario({ estado: ESTADO({ passo: 'resumo', pagto: 'particular', convId: '', convNome: '', plano: '', planoId: '', slot }) });
    assert.doesNotMatch(c.texto(), /carteirinha/); assert.equal(c.doc.getElementById('marcResumoFoto'), null);
  });
  console.log(`\n${n} testes ok`); process.exit();
})();
