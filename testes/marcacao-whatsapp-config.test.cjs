// Site do paciente: o número do WhatsApp vem do servidor (pre_marcacao_modo), com padrão seguro e cópia do último válido.
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const JS = fs.readFileSync(__dirname + '/../integracao-simulada.js', 'utf8');
async function site(resp, antes) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' }), w = dom.window;
  if (antes) w.localStorage.setItem('csi_whatsapp_clinica_v1', antes);
  w.fetch = async (u) => { if (/pre_marcacao_modo/.test(String(u)) && resp) return { ok: true, json: async () => resp }; throw new Error('sem rede'); };
  w.eval(JS); const eventos = []; w.document.addEventListener('csi-whatsapp', (e) => eventos.push(e.detail)); await w.CSI_SIM.modo(true); return { S: w.CSI_SIM, w, eventos };
}
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('sem resposta do servidor: usa o número padrão', async () => { const { S } = await site(null); assert.equal(S.whatsapp(), '5571999803806'); assert.equal(S.whatsappBonito(), '(71) 99980-3806'); });
  await t('servidor devolve outro número: link, formato, aviso de prazo e evento', async () => {
    const { S, eventos, w } = await site({ teste: false, whatsapp: '5571988887777', whatsapp_aviso_horas: 12, prazo_pre_horas: 48 });
    assert.equal(S.whatsapp(), '5571988887777'); assert.equal(S.whatsappLink('Oi mãe'), 'https://wa.me/5571988887777?text=Oi%20m%C3%A3e'); assert.equal(S.whatsappBonito(), '(71) 98888-7777');
    assert.equal(S.avisoPrazoHoras(), 12); assert.deepEqual(eventos, ['5571988887777']); assert.equal(w.localStorage.getItem('csi_whatsapp_clinica_v1'), '5571988887777');
  });
  await t('número inválido vindo do servidor nunca vira link quebrado', async () => { const { S } = await site({ teste: true, whatsapp: 'abc' }); assert.equal(S.whatsapp(), '5571999803806'); });
  await t('sem rede: usa o último número válido guardado no aparelho', async () => { const { S } = await site(null, '5571977776666'); assert.equal(S.whatsapp(), '5571977776666'); });
  console.log(`\n${n} testes passaram`);
})();
