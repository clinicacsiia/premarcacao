// Tela "Médico(a)" da marcação / pré-marcação: sempre mostra quem atende a consulta (ao vivo), mesmo sem horário livre.
// Rodar: npm i --no-save jsdom@24 && node testes/marcacao-medico.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const IDENT = { tipo: 'adulto', nome: 'Alisson Cruz', telefone: '(71) 99264-1845', email: 'a@x.com', irmaos: [], acesso: null };
const ESTADO = (extra = {}) => ({ ident: IDENT, passo: 'medico', hist: ['proc'], tipo: 'consulta', procId: 'c-1474', procNome: 'Consulta com ortopediatra', procTipo: 'consulta', procAtivo: true, medico: '', medicoNome: '', preco: null, preparo: '', pagto: 'particular', convId: '', convNome: '', plano: '', planoId: '', cart: { anexada: false, semAgora: false, foto: '' }, slot: null, semHorario: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null }, regras: false, retorno: false, remarcando: '', ...extra });
const diaFuturo = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

// `mundo`: { naApi: [ids], agenda: (corpo) => resposta, cadastro: [nomes] | 'erro' }
async function cenario(mundo, estadoExtra) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window, chamadas = [];
  w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(ESTADO(estadoExtra)));
  w.fetch = async (url, init) => {
    const corpo = init && init.body ? JSON.parse(init.body) : null, nome = String(url).split('/').pop(); chamadas.push([nome, corpo]);
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j({ teste: true });
    if (/teste-opcoes-klingo/.test(url)) return j({ ok: true, convenios: ['AMIL'], consultasNaApi: mundo.naApi });
    if (/teste-agenda-klingo/.test(url)) return j(mundo.agenda(corpo));
    if (/consulta_medicos/.test(url)) return mundo.cadastro === 'erro' ? { ok: false, status: 500, json: async () => ({}) } : j(mundo.cadastro || []);
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  w.CSI_MARCACAO.abrir(IDENT);
  await espera(120);
  return { w, chamadas, texto: () => w.document.getElementById('marc').textContent.replace(/\s+/g, ' '), botao: (t) => [...w.document.querySelectorAll('#marc button')].find((b) => b.textContent.includes(t)) };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };

const SEM_HORARIO = () => ({ ok: true, estado: 'sem_horarios', horarios: [], consultadoEm: new Date().toISOString() });
const COM_HORARIO = (...profs) => () => ({ ok: true, estado: 'com_horarios', consultadoEm: new Date().toISOString(), horarios: profs.map((p, i) => ({ data: diaFuturo(5 + i), hora: '10:00', profissional: p.toUpperCase(), profissionalId: 100 + i, unidade: 'DESENVOAR' })) });

(async () => {
  await t('Particular, consulta fora da API: lista os médicos do cadastro para escolher', async () => {
    const c = await cenario({ naApi: [1132], agenda: SEM_HORARIO, cadastro: ['ANA LIMA', 'BRUNO REIS'] });
    assert.match(c.texto(), /Sem horário pelo site/); assert.match(c.texto(), /Ana Lima/); assert.match(c.texto(), /Bruno Reis/); assert.match(c.texto(), /Tanto faz/);
    assert.match(c.texto(), /Atualizado às/);
  });
  await t('a escolha do médico chega ao resumo (nunca em branco)', async () => {
    const c = await cenario({ naApi: [1132], agenda: SEM_HORARIO, cadastro: ['ANA LIMA', 'BRUNO REIS'] });
    c.botao('Bruno Reis').click(); await espera(80);
    c.botao('Fazer pré-marcação').click(); await espera(120);
    assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_estado_v1')).medicoNome, 'Bruno Reis');
  });
  await t('Fazer pré-marcação sem escolher: vira "Tanto faz" e o resumo não fica em branco', async () => {
    const c = await cenario({ naApi: [1132], agenda: SEM_HORARIO, cadastro: ['ANA LIMA'] });
    c.botao('Fazer pré-marcação').click(); await espera(120);
    const e = JSON.parse(c.w.localStorage.getItem('teste_marc_estado_v1')); assert.equal(e.medico, 'qualquer');
    // vai até o resumo: pre2 (aceita + ciência) → prefer → regras → resumo
    const ir = JSON.parse(c.w.localStorage.getItem('teste_marc_estado_v1')); ir.pre = { aceita: 'sim', periodo: 'tarde', dias: ['ter'], ciencia: { em: 'x', emTexto: 'x', fuso: '', aparelho: '' } }; ir.regras = true; ir.passo = 'resumo';
    c.w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(ir)); c.w.CSI_MARCACAO.abrir(IDENT); await espera(120);
    assert.match(c.texto(), /Médico\(a\) de interesse\s*Tanto faz(?! ·)/);
  });
  await t('médica que não faz 1ª consulta: fica marcada, a lista não recarrega e o fluxo pula o horário e vai à pré-marcação', async () => {
    const c = await cenario({ naApi: [1474], agenda: COM_HORARIO('Carla Dias', 'Daniel Rocha'), cadastro: ['CARLA DIAS', 'DANIEL ROCHA'] });
    c.w.CSI_SIM.checarMedico = async (proc, nome) => (/carla/i.test(nome) ? { verificado: true, liberado: false, mensagem: 'Carla Dias não faz primeira consulta pelo site.' } : { verificado: true, liberado: true, mensagem: '' });
    const lista = c.w.document.querySelector('.marc-lista');
    c.botao('Carla Dias').click(); await espera(60);
    assert.equal(c.w.document.querySelector('.marc-lista'), lista, 'a lista não pode ser redesenhada');
    assert.equal(c.botao('Carla Dias').getAttribute('aria-checked'), 'true');
    assert.match(c.texto(), /não faz primeira consulta pelo site/);
    c.botao('Continuar').click(); await espera(150);
    assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_estado_v1')).passo, 'pre2');
    assert.doesNotMatch(c.texto(), /Escolha o dia e o horário/);
  });
  await t('médica liberada: segue para a escolha de horário', async () => {
    const c = await cenario({ naApi: [1474], agenda: COM_HORARIO('Carla Dias', 'Daniel Rocha'), cadastro: ['CARLA DIAS', 'DANIEL ROCHA'] });
    c.w.CSI_SIM.checarMedico = async () => ({ verificado: true, liberado: true, mensagem: '' });
    c.botao('Daniel Rocha').click(); await espera(60);
    c.botao('Continuar').click(); await espera(150);
    assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_estado_v1')).passo, 'horario');
  });
  await t('com horários: mostra quem tem horário e também quem só está no cadastro (sem horário, desativado)', async () => {
    const c = await cenario({ naApi: [1474], agenda: COM_HORARIO('Carla Dias'), cadastro: ['CARLA DIAS', 'DANIEL ROCHA'] });
    assert.match(c.texto(), /Qual médico\(a\)\?/); assert.match(c.texto(), /Carla Dias/); assert.match(c.texto(), /1 horário disponível/);
    assert.match(c.texto(), /Daniel Rocha/); assert.match(c.texto(), /Sem horário livre agora/);
    const d = c.botao('Daniel Rocha'); assert.equal(d.disabled, true);
  });
  await t('o pagador escolhido vai para a agenda (Particular / convênio#plano)', async () => {
    const a = await cenario({ naApi: [1474], agenda: COM_HORARIO('Carla Dias'), cadastro: [] });
    assert.ok(a.chamadas.some((x) => x[0] === 'teste-agenda-klingo' && x[1].pagador === 'Particular' && x[1].consulta === 1474));
    const b = await cenario({ naApi: [1474], agenda: COM_HORARIO('Carla Dias'), cadastro: [] }, { pagto: 'convenio', convId: 'AMIL', convNome: 'Amil', plano: 'Amil 400', planoId: '77' });
    assert.ok(b.chamadas.some((x) => x[0] === 'teste-agenda-klingo' && x[1].pagador === 'AMIL#77'));
  });
  await t('o cadastro falhou e não há nomes: avisa e oferece "Tentar de novo" (não mostra lista vazia como se ninguém atendesse)', async () => {
    const c = await cenario({ naApi: [1132], agenda: SEM_HORARIO, cadastro: 'erro' });
    assert.match(c.texto(), /Não conseguimos consultar a agenda agora/); assert.ok(c.botao('Tentar de novo'));
  });
  await t('"Atualizar" busca de novo na agenda, sem o cache de 60 s', async () => {
    const c = await cenario({ naApi: [1474], agenda: SEM_HORARIO, cadastro: ['ANA LIMA'] });
    const antes = c.chamadas.filter((x) => x[0] === 'teste-agenda-klingo').length;
    c.botao('Atualizar').click(); await espera(150);
    assert.ok(c.chamadas.filter((x) => x[0] === 'teste-agenda-klingo').length > antes, 'refez a consulta à agenda');
  });
  await t('pré-marcação desde o início (convênio, plano "não sei"): lista os médicos pelo Particular como referência', async () => {
    const c = await cenario({ naApi: [1474], agenda: COM_HORARIO('Carla Dias', 'Eva Melo'), cadastro: [] }, { pagto: 'convenio', convId: 'AMIL', convNome: 'Amil', plano: 'nao_sei' });
    assert.match(c.texto(), /Tem preferência por médico\(a\)\?/); assert.match(c.texto(), /Carla Dias/); assert.match(c.texto(), /Eva Melo/);
  });
  console.log(`\n${n} testes ok`); process.exit(process.exitCode || 0);   // os temporizadores da tela mantêm o Node vivo
})();
