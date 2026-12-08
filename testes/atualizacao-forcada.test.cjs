// Atualização forçada: página com versão antiga detecta a versão nova do servidor, avisa e recarrega (uma vez só).
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
for (const arq of ['index.html', 'painel/index.html']) {
  const html = fs.readFileSync(__dirname + '/../' + arq, 'utf8'), meta = /<meta name="csi-versao" content="([^"]+)">/.exec(html), script = /<script>\n\/\* Atualização forçada[\s\S]*?<\/script>/.exec(html);
  const rodar = async (versaoServidor, sessao = {}) => {
    const dom = new JSDOM('<!doctype html><head>' + meta[0] + '</head><body></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' + arq.replace('index.html', ''), pretendToBeVisual: true }), w = dom.window; let buscas = 0, recarregou = 0;
    Object.entries(sessao).forEach(([k, v]) => w.sessionStorage.setItem(k, v));
    w.fetch = async () => { buscas++; return { ok: true, text: async () => `<meta name="csi-versao" content="${versaoServidor}">` }; };
    w.eval(script[0].replace(/^<script>|<\/script>$/g, '').replace('location.reload()', 'window.__recarga = (window.__recarga || 0) + 1'));
    await espera(1700); await espera(2200); return { w, buscas, recargas: w.__recarga || 0 };
  };
  await t(arq + ': versão igual no servidor não faz nada', async () => { const r = await rodar(meta[1]); assert.equal(r.recargas, 0); assert.equal(r.w.document.getElementById('csiAtualizando'), null); });
  await t(arq + ': versão nova no servidor avisa e recarrega', async () => { const r = await rodar('29991231z'); assert.equal(r.recargas, 1); assert.match(r.w.document.getElementById('csiAtualizando').textContent, /Atualizando/); });
  await t(arq + ': já recarregou para essa versão: não entra em ciclo', async () => { const r = await rodar('29991231z', { csi_versao_recarregada: '29991231z' }); assert.equal(r.recargas, 0); });
}
console.log(`\n${n} testes ok`); process.exit(process.exitCode || 0);
})();
