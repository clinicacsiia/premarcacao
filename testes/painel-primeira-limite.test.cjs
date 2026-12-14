// Painel > Primeira consulta: limite de primeiras consultas por dia ou por turno, por médica (vazio = sem limite).
// Rodar: npm i --no-save jsdom@24 && node testes/painel-primeira-limite.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js[^"]*"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
async function cenario(papel, cfg) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
  const w = dom.window, log = { config: [], limites: [] };
  w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt', refresh: 'r', exp: Date.now() + 3600e3, email: 'eq@x.com' }));
  w.fetch = async (url, init) => {
    const u = String(url), corpo = init && init.body ? JSON.parse(init.body) : null, j = (d, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(d), json: async () => d });
    if (/rpc\/primeira_consulta_config_ler/.test(u)) return j(cfg);
    if (/rpc\/primeira_consulta_config_gravar/.test(u)) { log.config.push(corpo); return j(cfg); }
    if (/rpc\/primeira_consulta_limites_gravar/.test(u)) { log.limites.push(corpo); return j(cfg); }
    if (/rpc\/papel_atual/.test(u)) return j(papel);
    if (/rpc\/pre_marcacao_listar/.test(u)) return j([]);
    return j({});
  };
  w.eval(JS); await new Promise((r) => setTimeout(r, 120));
  w.document.getElementById('btPrimeira').click(); await new Promise((r) => setTimeout(r, 120));
  const entrada = (nome) => [...w.document.querySelectorAll('input[data-limite]')].find((i) => i.getAttribute('data-limite') === nome);
  const porDe = (nome) => [...w.document.querySelectorAll('select[data-por]')].find((i) => i.getAttribute('data-por') === nome);
  const salvar = () => [...w.document.querySelectorAll('button')].find((b) => b.textContent === 'Salvar');
  return { w, log, entrada, porDe, salvar, doc: w.document };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const CFG = { ligado: true, blocos: true, medicas: ['Geanne Christina', 'Livia Souza'], dias: 365, limites: { 'geanne christina': 2, 'livia souza': { max: 2, por: 'turno' } } };
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('mostra o limite de cada médica (vazio = sem limite)', async () => {
    const c = await cenario('admin', CFG);
    assert.equal(c.entrada('Geanne Christina').value, '2'); assert.equal(c.porDe('Geanne Christina').value, 'dia');
    assert.equal(c.entrada('Livia Souza').value, '2'); assert.equal(c.porDe('Livia Souza').value, 'turno');
  });
  await t('médica sem limite: campo vazio ("sem limite")', async () => {
    const c = await cenario('admin', { ...CFG, limites: {} });
    assert.equal(c.entrada('Livia Souza').value, ''); assert.equal(c.entrada('Livia Souza').placeholder, 'sem limite');
  });
  await t('admin muda o limite e salva: grava só as médicas da lista, com número', async () => {
    const c = await cenario('admin', CFG);
    c.entrada('Livia Souza').value = '3'; c.entrada('Livia Souza').dispatchEvent(new c.w.Event('input'));
    c.entrada('Geanne Christina').value = '1'; c.entrada('Geanne Christina').dispatchEvent(new c.w.Event('input'));
    c.salvar().click(); await espera(100);
    assert.equal(c.log.config.length, 1); assert.deepEqual(c.log.limites, [{ p_limites: { 'Geanne Christina': 1, 'Livia Souza': { max: 3, por: 'turno' } } }]);   // por dia = número; por turno = {max, por}
  });
  await t('trocar "por dia" / "por turno" grava o formato certo', async () => {
    const c = await cenario('admin', CFG);
    c.porDe('Geanne Christina').value = 'turno'; c.porDe('Geanne Christina').dispatchEvent(new c.w.Event('change'));
    c.porDe('Livia Souza').value = 'dia'; c.porDe('Livia Souza').dispatchEvent(new c.w.Event('change'));
    c.salvar().click(); await espera(100);
    assert.deepEqual(c.log.limites, [{ p_limites: { 'Geanne Christina': { max: 2, por: 'turno' }, 'Livia Souza': 2 } }]);
  });
  await t('apagar o número tira o limite; médica tirada da lista não deixa limite para trás', async () => {
    const c = await cenario('admin', CFG);
    for (const nome of ['Geanne Christina', 'Livia Souza']) { c.entrada(nome).value = ''; c.entrada(nome).dispatchEvent(new c.w.Event('input')); }
    c.salvar().click(); await espera(100);
    assert.deepEqual(c.log.limites, [{ p_limites: {} }]);
    const d = await cenario('admin', CFG);
    [...d.doc.querySelectorAll('button')].find((b) => b.textContent === 'Tirar').click();   // tira a Geanne (1ª da lista)
    d.salvar().click(); await espera(100);
    assert.deepEqual(d.log.config[0].p_medicas, ['Livia Souza']); assert.deepEqual(d.log.limites, [{ p_limites: { 'Livia Souza': { max: 2, por: 'turno' } } }]);
  });
  await t('atendente vê o limite mas não edita nem salva', async () => {
    const c = await cenario('atendente', CFG);
    assert.equal(c.entrada('Geanne Christina').value, '2'); assert.equal(c.entrada('Geanne Christina').disabled, true); assert.equal(c.salvar(), undefined);
  });
  await t('banco sem o SQL do limite (ler não devolve "limites"): painel igual ao de antes, sem campo e sem chamar a função nova', async () => {
    const { limites, ...velho } = CFG; const c = await cenario('admin', velho);
    assert.equal(c.doc.querySelectorAll('input[data-limite]').length, 0);
    c.salvar().click(); await espera(100); assert.equal(c.log.config.length, 1); assert.equal(c.log.limites.length, 0);
  });
  console.log(`\n${n} testes do limite de primeira consulta passaram`); process.exit(process.exitCode || 0);
})();
