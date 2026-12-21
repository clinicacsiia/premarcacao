// Tela "Suas solicitações" com a marcação feita pelo robô do WhatsApp: aparece, tem Cancelar e Remarcar (menos nas de 2 horários) e cada botão funciona.
// Rodar: cd testes && npm i --no-save jsdom@24 && node zap-marcacao-telas.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const IDENT = { tipo: 'filho', nome: 'Alisson', nomeCrianca: 'Irmão filho alisson', telefone: '(71) 99264-1845', email: 'a@x.com', irmaos: [], acesso: { pessoa: '5ec8833c-20bd-4adb-99af-609c0af8b5c8' } };
const MODO_REAL = { teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24, whatsapp: '5571988887777', whatsapp_aviso_horas: 6 };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const diaFuturo = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const ITEM = (extra = {}) => ({ protocolo: 'ZAP-8KW8S3D69K', chave: 'zap-7DSN7SKWK4DU8YJYUHM3ZA4EFRCPU44L', pessoa: '5ec8833c-20bd-4adb-99af-609c0af8b5c8', nome: 'Irmão filho alisson', consulta: 1132, pagador: 'AMIL',
  data: diaFuturo(8), hora: '11:40', profissional: 'MARIA CELESTE CUNHA', unidade: 'DESENVOAR', remarcacoes: 0, dupla: false, ...extra });

async function cenario(item, klingo = () => ({ ok: true })) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste"></div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window, chamadas = [], alertas = [];
  w.localStorage.setItem('teste_csi_acesso_v2', JSON.stringify({ dev: 'aparelho-secreto-123' }));
  w.alert = (m) => alertas.push(String(m)); w.confirm = () => true;
  w.fetch = async (url, init) => {
    const corpo = init && init.body ? JSON.parse(init.body) : null; chamadas.push([url.split('/').pop(), corpo]);
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j(MODO_REAL);
    if (/pre_marcacao_zap_minhas/.test(url)) return j({ ok: true, itens: item ? [item] : [] });
    if (/pre_marcacao_consultar/.test(url)) return j([]);
    if (/pre-marcacao-klingo/.test(url)) return j(klingo(corpo));
    if (/consulta_medicos/.test(url)) return j([]);
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  w.CSI_MARCACAO.abrir(IDENT); await espera(100);
  w.CSI_MARCACAO.acompanhar(); await espera(400);   // abre a tela; a consulta ao servidor traz a marcação do WhatsApp e a tela se redesenha
  const doc = w.document;
  return { w, doc, chamadas, alertas, texto: () => doc.getElementById('marc').textContent.replace(/\s+/g, ' '), botao: (t) => [...doc.querySelectorAll('#marc button')].find((b) => b.textContent.trim() === t) };
}
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };

(async () => {
  await t('a marcação do WhatsApp aparece com o médico, o dia, a pessoa e os botões Remarcar e Cancelar', async () => {
    const c = await cenario(ITEM());
    const x = c.texto();
    assert.match(x, /Consulta com pediatra/); assert.match(x, /Marcado/); assert.match(x, /Protocolo ZAP-8KW8S3D69K/); assert.match(x, /11:40/);
    assert.match(x, /Marcada pelo WhatsApp, para Irmão Filho Alisson\. Aqui você pode remarcar ou cancelar, igual no WhatsApp\./);
    assert.ok(c.botao('Remarcar'), 'tem Remarcar'); assert.ok(c.botao('Cancelar'), 'tem Cancelar');
    assert.doesNotMatch(x, /Você ainda não tem solicitações/);
  });

  await t('consulta de 2 horários: só Cancelar, com o aviso de cancelar e marcar de novo', async () => {
    const c = await cenario(ITEM({ dupla: true }));
    assert.ok(!c.botao('Remarcar'), 'sem Remarcar'); assert.ok(c.botao('Cancelar'));
    assert.match(c.texto(), /ocupa 2 horários seguidos: para mudar, cancele e marque de novo/);
  });

  await t('já remarcada 2 vezes: Remarcar fica desligado ("Limite de remarcações") e Cancelar continua', async () => {
    const c = await cenario(ITEM({ remarcacoes: 2 }));
    const b = c.botao('Limite de remarcações'); assert.ok(b && b.disabled); assert.ok(c.botao('Cancelar'));
  });

  await t('sem marcação do WhatsApp: tela vazia como antes', async () => {
    const c = await cenario(null);
    assert.match(c.texto(), /Você ainda não tem solicitações/); assert.ok(!c.botao('Cancelar'));
  });

  await t('Cancelar: pede ao servidor com protocolo, chave e pessoa; o cartão vira "Cancelado" e nada vai ao painel', async () => {
    const c = await cenario(ITEM(), (b) => (b.acao === 'cancelar' ? { ok: true, cancelado: '36178' } : { ok: true }));
    c.botao('Cancelar').click(); await espera(300);
    const req = c.chamadas.find((x) => x[0] === 'pre-marcacao-klingo' && x[1].acao === 'cancelar');
    assert.ok(req, 'chamou o cancelamento'); assert.deepEqual(req[1], { acao: 'cancelar', token: 'aparelho-secreto-123', pessoa: '5ec8833c-20bd-4adb-99af-609c0af8b5c8', protocolo: 'ZAP-8KW8S3D69K', chave: 'zap-7DSN7SKWK4DU8YJYUHM3ZA4EFRCPU44L' });
    assert.match(c.texto(), /Cancelado/); assert.ok(!c.botao('Remarcar'), 'cancelada não remarca');
    assert.deepEqual(c.alertas, []); assert.ok(!c.chamadas.some((x) => x[0] === 'pre_marcacao_registrar'));
  });

  await t('Cancelar recusado (prazo): avisa a pessoa e a marcação continua', async () => {
    const c = await cenario(ITEM(), (b) => (b.acao === 'cancelar' ? { ok: false, motivo: 'prazo_cancelamento', mensagem: 'Faltam menos horas do que o prazo para cancelar ou remarcar pelo site. Ligue para a clínica.' } : { ok: true }));
    c.botao('Cancelar').click(); await espera(300);
    assert.equal(c.alertas.length, 1); assert.match(c.alertas[0], /prazo|Ligue para a clínica/i);
    assert.match(c.texto(), /Marcado/); assert.ok(c.botao('Cancelar'), 'o botão volta');
  });

  await t('Remarcar: abre a escolha de novo horário (sem pedir dados que a marcação do WhatsApp não tem)', async () => {
    const c = await cenario(ITEM());
    c.botao('Remarcar').click(); await espera(400);
    assert.deepEqual(c.alertas, [], 'nenhum alerta de "faltam dados do convênio"');
    assert.doesNotMatch(c.texto(), /Suas marcações e pré-marcações neste aparelho/); assert.match(c.texto(), /hor[áa]rio/i);
  });

  console.log(`\n${n} testes passaram`); process.exit(process.exitCode || 0);   // os temporizadores da tela mantêm o processo vivo
})();
