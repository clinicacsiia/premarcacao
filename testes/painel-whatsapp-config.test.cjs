const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js[^"]*"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
async function cenario(papel, erro) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
  const w = dom.window, log = { definir: [] }; let modo = { teste: true, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24, whatsapp: '5571999803806', whatsapp_aviso_horas: 6 };
  w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt', refresh: 'r', exp: Date.now() + 3600e3, email: 'eq@x.com' }));
  w.fetch = async (url, init) => {
    const u = String(url), corpo = init && init.body ? JSON.parse(init.body) : null, j = (d, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(d), json: async () => d });
    if (/rpc\/pre_marcacao_whatsapp_definir/.test(u)) { log.definir.push(corpo); if (papel !== 'admin') return j({ code: '42501', message: 'Apenas administradores.' }, false, 403); if (erro) return j({ code: '22023', message: 'numero_invalido' }, false, 400); modo = { ...modo, whatsapp: '55' + corpo.p_numero.replace(/^55/, ''), prazo_pre_horas: corpo.p_prazo_horas, whatsapp_aviso_horas: corpo.p_aviso_horas }; return j(modo); }
    if (/rpc\/pre_marcacao_modo/.test(u)) return j(modo);
    if (/rpc\/papel_atual/.test(u)) return j(papel);
    if (/rpc\/pre_marcacao_listar/.test(u)) return j([]);
    return j({});
  };
  w.eval(JS); await new Promise((r) => setTimeout(r, 120));
  w.document.getElementById('btConfig').click(); await new Promise((r) => setTimeout(r, 100));
  return { w, log, doc: w.document, v: (id) => w.document.getElementById(id) };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('mostra o número atual formatado e os prazos', async () => {
    const c = await cenario('admin'); assert.equal(c.v('cfgZapNum').value, '(71) 99980-3806'); assert.equal(c.v('cfgZapPrazo').value, '24'); assert.equal(c.v('cfgZapAviso').value, '6');
  });
  await t('admin troca o número e os prazos: chama a função só com dígitos', async () => {
    const c = await cenario('admin'); c.v('cfgZapNum').value = '(71) 98888-7777'; c.v('cfgZapPrazo').value = '48'; c.v('cfgZapAviso').value = '12'; c.v('cfgZapSalvar').click(); await espera(80);
    assert.deepEqual(c.log.definir, [{ p_numero: '71988887777', p_prazo_horas: 48, p_aviso_horas: 12 }]); assert.match(c.v('cfgZapMsg').textContent, /Salvo/);
  });
  await t('número inválido, prazo fora da faixa e aviso maior que o prazo não chamam o servidor', async () => {
    const c = await cenario('admin');
    c.v('cfgZapNum').value = '123'; c.v('cfgZapSalvar').click(); await espera(20); assert.match(c.v('cfgZapMsg').textContent, /Número inválido/);
    c.v('cfgZapNum').value = '71999990000'; c.v('cfgZapPrazo').value = '500'; c.v('cfgZapSalvar').click(); await espera(20); assert.match(c.v('cfgZapMsg').textContent, /entre 1 e 168/);
    c.v('cfgZapPrazo').value = '10'; c.v('cfgZapAviso').value = '10'; c.v('cfgZapSalvar').click(); await espera(20); assert.match(c.v('cfgZapMsg').textContent, /menor que o prazo/);
    assert.equal(c.log.definir.length, 0);
  });
  await t('atendente vê os valores mas não edita', async () => {
    const c = await cenario('atendente'); assert.equal(c.v('cfgZapNum').disabled, true); assert.equal(c.v('cfgZapSalvar'), null); assert.match(c.v('cfgWhatsapp').textContent, /Só administradores/);
  });
  await t('o servidor recusa: mensagem clara e o botão volta', async () => {
    const c = await cenario('admin', true); c.v('cfgZapSalvar').click(); await espera(80); assert.match(c.v('cfgZapMsg').textContent, /Confira o número/); assert.equal(c.v('cfgZapSalvar').disabled, false);
  });
  console.log(`\n${n} testes passaram`);
})();
