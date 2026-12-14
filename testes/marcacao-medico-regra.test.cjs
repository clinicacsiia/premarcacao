// Tela "Qual médico(a)?" não oferece quem não tem horário que sirva (regra de 1ª consulta = 2 horários seguidos / mês lotado),
// e a tela de horários explica o motivo certo e deixa escolher outra médica.
// Rodar: npm i --no-save jsdom@24 && node testes/marcacao-medico-regra.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const IDENT = { tipo: 'filho', nome: 'Maria Souza', telefone: '(71) 99999-0000', email: 'm@x.com', nomeCrianca: 'Ana Souza', irmaos: [], acesso: { pessoa: 'filho-uuid-1' } };
const ESTADO = (extra = {}) => ({ ident: IDENT, passo: 'medico', hist: ['pagto'], tipo: 'consulta', procId: 'c-1474', procNome: 'Consulta com neuropediatra', procTipo: 'consulta', procAtivo: true, medico: '', medicoNome: '', preco: null, preparo: '', pagto: 'particular', convId: '', convNome: '', plano: '', planoId: '', cart: { anexada: false, semAgora: false, foto: '' }, slot: null, semHorario: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null }, regras: false, retorno: false, remarcando: '', ...extra });
const diaFuturo = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const REAL = { teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 };
// Geanne (id 100): só horários soltos (sem `par`). Carla (id 101): horário com 2 blocos seguidos.
const AGENDA = () => ({ ok: true, estado: 'com_horarios', consultadoEm: new Date().toISOString(), horarios: [
  { data: diaFuturo(5), hora: '10:00', profissional: 'GEANNE PINHEIRO', profissionalId: 100, unidade: 'DESENVOAR', par: false },
  { data: diaFuturo(6), hora: '09:00', profissional: 'GEANNE PINHEIRO', profissionalId: 100, unidade: 'DESENVOAR', par: false },
  { data: diaFuturo(7), hora: '14:00', profissional: 'CARLA DIAS', profissionalId: 101, unidade: 'DESENVOAR', par: true }] });
const REGRA_1A = { ok: true, verificado: true, liberado: true, blocos: 2, lotados: [] };

async function cenario({ agenda = AGENDA, regra = () => REGRA_1A, estadoExtra } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window, chamadas = [];
  w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(ESTADO(estadoExtra)));
  w.localStorage.setItem('teste_csi_acesso_v2', JSON.stringify({ dev: 'aparelho-secreto-123' }));
  w.fetch = async (url, init) => {
    const corpo = init && init.body ? JSON.parse(init.body) : null, nome = String(url).split('/').pop(); chamadas.push([nome, corpo]);
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j(REAL);
    if (/teste-opcoes-klingo/.test(url)) return j({ ok: true, convenios: [], consultasNaApi: [1474] });
    if (/teste-agenda-klingo/.test(url)) return j(agenda(corpo));
    if (/consulta_medicos/.test(url)) return j(['GEANNE PINHEIRO', 'CARLA DIAS']);
    if (/pre-marcacao-klingo/.test(url)) return j(corpo.acao === 'checar_medico' ? regra(corpo) : {});
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  w.CSI_MARCACAO.abrir(IDENT);
  await espera(200);
  return { w, chamadas, texto: () => w.document.getElementById('marc').textContent.replace(/\s+/g, ' '), botao: (t) => [...w.document.querySelectorAll('#marc button')].find((b) => b.textContent.includes(t)) };
}
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };
// regra só para a Geanne (a Carla não tem regra de 2 blocos)
const SO_GEANNE = (c) => (/GEANNE/i.test(c.medico) ? REGRA_1A : { ok: true, verificado: true, liberado: true, blocos: 1 });

(async () => {
  await t('1ª consulta: médica sem 2 blocos seguidos aparece sem horário e desativada; quem tem, segue normal', async () => {
    const c = await cenario({ regra: SO_GEANNE });
    assert.match(c.texto(), /1 profissional com horário/); assert.match(c.texto(), /Sem horário para 1ª consulta agora/); assert.match(c.texto(), /1 horário disponível/);
    const g = [...c.w.document.querySelectorAll('#marc [role=radio], #marc button')].find((b) => /Geanne/.test(b.textContent));
    assert.ok(g && (g.disabled || g.getAttribute('aria-disabled') === 'true'), 'Geanne deve estar desativada');
  });
  await t('sem regra no servidor (retorno): a contagem simples continua', async () => {
    const c = await cenario({ regra: () => ({ ok: true, verificado: true, liberado: true, blocos: 1 }) });
    assert.match(c.texto(), /2 profissionais com horário/); assert.match(c.texto(), /2 horários disponíveis/);
  });
  await t('falha ao consultar a regra: mantém a contagem simples (não esconde ninguém)', async () => {
    const c = await cenario({ regra: () => ({ ok: false }) });
    assert.match(c.texto(), /2 profissionais com horário/);
  });
  await t('ninguém serve para 1ª consulta: tela "Sem horário pelo site" com o motivo real (não culpa as 24 h)', async () => {
    const c = await cenario({ agenda: () => ({ ok: true, estado: 'com_horarios', consultadoEm: new Date().toISOString(), horarios: [{ data: diaFuturo(5), hora: '10:00', profissional: 'GEANNE PINHEIRO', profissionalId: 100, unidade: 'DESENVOAR', par: false }] }) });
    assert.match(c.texto(), /Sem horário pelo site/); assert.match(c.texto(), /2 horários seguidos/); assert.doesNotMatch(c.texto(), /a menos de 24 horas/);
  });
  await t('tela de horários vazia pela regra: explica o motivo, não culpa as 24 h e oferece "Escolher outra médica"', async () => {
    // a 1ª consulta da regra falha (a lista mostra a contagem simples); ao tocar na médica a regra chega e o calendário fica vazio
    let k = 0; const c = await cenario({ regra: () => (k++ < 2 ? { ok: false } : REGRA_1A) });
    assert.match(c.texto(), /2 profissionais com horário/);
    c.botao('Geanne Pinheiro').click(); await espera(150);
    c.botao('Continuar').click(); await espera(250);
    assert.match(c.texto(), /Sem horários pelo site/); assert.match(c.texto(), /2 horários seguidos livres/);
    assert.doesNotMatch(c.texto(), /antecedência mínima/); assert.doesNotMatch(c.texto(), /só marcamos com pelo menos 24 horas/);
    assert.ok(c.botao('Escolher outra médica'), 'botão Escolher outra médica');
    c.botao('Escolher outra médica').click(); await espera(200);
    assert.match(c.texto(), /Qual médico/);
  });
  console.log(`\n${n} testes de regra por médica passaram`); process.exit(process.exitCode || 0);
})();
