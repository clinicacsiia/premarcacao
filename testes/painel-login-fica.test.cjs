// Login do painel fica salvo: não fecha por inatividade, renova sozinho e só sai se o servidor recusar o login guardado.
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js[^"]*"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function cenario({ exp, renovacao }) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
  const w = dom.window, log = { renov: 0, listar: 0 };
  w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt-velho', refresh: 'r1', exp, email: 'eq@x.com' }));
  w.fetch = async (url, init) => {
    const u = String(url), j = (d, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(d), json: async () => d });
    if (/grant_type=refresh_token/.test(u)) { log.renov++; return renovacao(j); }
    if (/rpc\/pre_marcacao_listar/.test(u)) { log.listar++; return j([]); }
    if (/rpc\/papel_atual/.test(u)) return j('atendente');
    return j({});
  };
  w.eval(JS); await espera(150);
  return { w, log, doc: w.document, sessao: () => JSON.parse(w.localStorage.getItem('painel_sessao_v1')) };
}
const ok200 = (j) => j({ access_token: 'jwt-novo', refresh_token: 'r2', expires_in: 3600 });
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('o texto de 60 minutos sem uso saiu do código e da tela', () => { assert.ok(!/INATIVO_MS|60 minutos sem uso/.test(JS)); assert.ok(!/60 minutos/.test(HTML)); });
  await t('abre já logado com a sessão salva e não mostra a tela de login', async () => {
    const c = await cenario({ exp: Date.now() + 3600e3, renovacao: ok200 });
    assert.equal(c.doc.getElementById('telaLogin').hidden, true); assert.equal(c.doc.getElementById('app').hidden, false); assert.ok(c.log.listar >= 1);
  });
  await t('login vencido de ontem: renova sozinho e continua logado', async () => {
    const c = await cenario({ exp: Date.now() - 20 * 3600e3, renovacao: ok200 });
    assert.equal(c.log.renov, 1); assert.equal(c.doc.getElementById('app').hidden, false); assert.equal(c.sessao().refresh, 'r2');
  });
  await t('servidor fora do ar (500) na renovação: NÃO desconecta', async () => {
    const c = await cenario({ exp: Date.now() - 1000, renovacao: (j) => j({}, false, 500) });
    assert.equal(c.doc.getElementById('app').hidden, false); assert.ok(c.sessao() && c.sessao().refresh === 'r1');
  });
  await t('sem internet na renovação: NÃO desconecta', async () => {
    const c = await cenario({ exp: Date.now() - 1000, renovacao: () => { throw new Error('rede'); } });
    assert.equal(c.doc.getElementById('app').hidden, false); assert.ok(c.sessao());
  });
  await t('servidor recusa o login guardado (400): volta para a tela de entrada', async () => {
    const c = await cenario({ exp: Date.now() - 1000, renovacao: (j) => j({ error: 'invalid_grant' }, false, 400) });
    assert.equal(c.doc.getElementById('telaLogin').hidden, false); assert.equal(c.w.localStorage.getItem('painel_sessao_v1'), null);
  });
  console.log(`${n} testes ok`); process.exit(process.exitCode || 0);
})();
