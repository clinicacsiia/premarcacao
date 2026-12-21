// Marcações feitas pelo robô do WhatsApp (ZAP-…) aparecem em "Suas solicitações" e podem ser canceladas e remarcadas pelo site.
// Nada toca a internet nem o Klingo: respostas inventadas.
const assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm');
const SRC = fs.readFileSync(__dirname + '/../integracao-simulada.js', 'utf8');
const MODO_REAL = { teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 };
const ITEM = { protocolo: 'ZAP-8KW8S3D69K', chave: 'zap-7DSN7SKWK4DU8YJYUHM3ZA4EFRCPU44L', pessoa: '5ec8833c-20bd-4adb-99af-609c0af8b5c8', nome: 'Irmão filho alisson', consulta: 1132, pagador: 'AMIL', data: '2030-12-29', hora: '11:40', profissional: 'MARIA CELESTE CUNHA', unidade: 'DESENVOAR', remarcacoes: 0, dupla: false };

function montar({ zap, klingo = () => ({ ok: true }), token = 'aparelho-secreto-123', modo = MODO_REAL } = {}) {
  const mem = {}, chamadas = [];
  if (token) mem['teste_csi_acesso_v2'] = JSON.stringify({ dev: token });
  const win = { addEventListener() {}, dispatchEvent() {} };
  const ctx = vm.createContext({ window: win, document: { dispatchEvent() {}, addEventListener() {} }, CustomEvent: class { constructor(n, o) { this.n = n; this.detail = o && o.detail; } },
    localStorage: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } },
    setTimeout: (f, ms) => (ms === 700 ? setTimeout(f, 1) : 0), clearTimeout() {}, AbortController, console, Date, JSON, Math, Promise, Set, Map, Error, URLSearchParams, crypto: require('node:crypto').webcrypto,
    fetch: async (url, init) => {
      const corpo = init && init.body ? JSON.parse(init.body) : null; chamadas.push([url.split('/').pop(), corpo]);
      const j = (d, ok = true) => ({ ok, json: async () => d });
      if (url.includes('pre_marcacao_modo')) return j(modo);
      if (url.includes('pre_marcacao_zap_minhas')) { const r = typeof zap === 'function' ? zap(corpo) : zap; if (r === 'REDE') throw new Error('rede'); if (r === 'HTTP500') return j({}, false); return j(r); }
      if (url.includes('pre_marcacao_consultar')) return j([]);
      if (url.includes('pre_marcacao_registrar')) return j('x');
      if (url.includes('pre-marcacao-klingo')) return j(klingo(corpo));
      return j({});
    } });
  ctx.self = ctx; vm.runInContext(SRC, ctx);
  return { S: win.CSI_SIM, mem, chamadas };
}
const nada = () => new Promise((r) => setImmediate(r));
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.message); process.exitCode = 1; } };
const zapOk = (...itens) => ({ ok: true, itens });

(async () => {
  await t('a marcação do WhatsApp entra na lista como marcação real, com o que o cancelar e o remarcar precisam', async () => {
    const { S, chamadas } = montar({ zap: zapOk(ITEM) }); await S.modo(true);
    const r = await S.atualizarStatus();
    assert.equal(r.ok, true); assert.equal(r.mudou, 1, 'avisa a tela que mudou');
    const l = S.solicitacoes(); assert.equal(l.length, 1);
    const s = l[0];
    assert.equal(s.protocolo, 'ZAP-8KW8S3D69K'); assert.equal(s.chave, ITEM.chave); assert.equal(s.status, 'marcado'); assert.equal(s.tipo, 'marcacao'); assert.equal(s.zap, true);
    assert.equal(s.real.pessoa, ITEM.pessoa); assert.equal(s.zapNome, 'Irmão Filho Alisson'); assert.equal(s.novo, true);
    assert.equal(s.dados.procId, 'c-1132'); assert.equal(s.dados.pagto, 'convenio'); assert.equal(s.dados.convId, 'AMIL'); assert.equal(s.dados.pagadorServidor, 'AMIL');
    assert.deepEqual(s.dados.slot, { data: '2030-12-29', hora: '11:40', profissional: 'Maria Celeste Cunha', unidade: 'Desenvoar' });
    const z = chamadas.find((c) => c[0] === 'pre_marcacao_zap_minhas'); assert.deepEqual(z[1], { p_token: 'aparelho-secreto-123' });
    await nada(); await nada();
    assert.ok(!chamadas.some((c) => c[0] === 'pre_marcacao_registrar'), 'nunca reenvia ao painel como pedido novo');
  });

  await t('a mesma marcação não se repete (nem consulta de novo antes de 15 s)', async () => {
    const { S, chamadas } = montar({ zap: zapOk(ITEM) }); await S.modo(true);
    await S.atualizarStatus(); await S.atualizarStatus();
    assert.equal(S.solicitacoes().length, 1);
    assert.equal(chamadas.filter((c) => c[0] === 'pre_marcacao_zap_minhas').length, 1, 'no máximo 1 consulta a cada 15 s');
  });

  await t('sem acesso (sem código do aparelho) ou com o teste ligado: nem pergunta ao servidor', async () => {
    const a = montar({ zap: zapOk(ITEM), token: '' }); await a.S.modo(true); await a.S.atualizarStatus();
    assert.ok(!a.chamadas.some((c) => c[0] === 'pre_marcacao_zap_minhas')); assert.equal(a.S.solicitacoes().length, 0);
    const b = montar({ zap: zapOk(ITEM), modo: { teste: true } }); await b.S.modo(true); await b.S.atualizarStatus();
    assert.ok(!b.chamadas.some((c) => c[0] === 'pre_marcacao_zap_minhas')); assert.equal(b.S.solicitacoes().length, 0);
  });

  await t('falha de rede, erro do servidor ou resposta recusada: não quebra e não inventa marcação', async () => {
    for (const zap of ['REDE', 'HTTP500', { ok: false, erro: 'bloqueado' }, { ok: false, erro: 'sessao' }, null, { ok: true, itens: 'x' }]) {
      const { S } = montar({ zap }); await S.modo(true);
      const r = await S.atualizarStatus(); assert.equal(r.ok, true); assert.equal(S.solicitacoes().length, 0);
    }
  });

  await t('item malformado é ignorado (protocolo que não é do WhatsApp, chave curta, sem pessoa, data ou hora inválida)', async () => {
    const ruins = [{ ...ITEM, protocolo: 'CSI-261207-8979' }, { ...ITEM, chave: 'curta' }, { ...ITEM, pessoa: '' }, { ...ITEM, data: 'amanhã' }, { ...ITEM, hora: 'cedo' }];
    const { S } = montar({ zap: zapOk(...ruins) }); await S.modo(true);
    await S.atualizarStatus(); assert.equal(S.solicitacoes().length, 0);
  });

  await t('consulta fora do catálogo do site aparece (para cancelar) mas sem procId (sem Remarcar); particular vira Particular', async () => {
    const { S } = montar({ zap: zapOk({ ...ITEM, consulta: 416, pagador: 'Particular' }) }); await S.modo(true);
    await S.atualizarStatus(); const s = S.solicitacoes()[0];
    assert.equal(s.dados.procId, ''); assert.equal(s.dados.procNome, 'Consulta'); assert.equal(s.dados.pagto, 'particular'); assert.equal(s.dados.pagadorServidor, 'Particular');
  });

  await t('consulta de 2 horários vem marcada como dupla (a tela só deixa cancelar)', async () => {
    const { S } = montar({ zap: zapOk({ ...ITEM, dupla: true }) }); await S.modo(true);
    await S.atualizarStatus(); assert.equal(S.solicitacoes()[0].zapDupla, true);
  });

  await t('CANCELAR: manda protocolo, chave e pessoa da marcação do WhatsApp ao servidor; fica cancelada e não volta ao painel', async () => {
    const { S, chamadas } = montar({ zap: zapOk(ITEM), klingo: (c) => (c.acao === 'cancelar' ? { ok: true, cancelado: '36178' } : { ok: true }) }); await S.modo(true);
    await S.atualizarStatus(); const s = S.solicitacoes()[0];
    const d = await S.cancelarReal(s); assert.equal(d.ok, true);
    const c = chamadas.find((x) => x[0] === 'pre-marcacao-klingo' && x[1].acao === 'cancelar')[1];
    assert.deepEqual(c, { acao: 'cancelar', token: 'aparelho-secreto-123', pessoa: ITEM.pessoa, protocolo: 'ZAP-8KW8S3D69K', chave: ITEM.chave });
    assert.equal(S.solicitacoes()[0].status, 'cancelado');
    await nada(); await nada();
    assert.ok(!chamadas.some((x) => x[0] === 'pre_marcacao_registrar'), 'cancelar não cria pedido no painel');
  });

  await t('CANCELAR recusado pelo servidor (prazo, Klingo fora): continua marcada e devolve o motivo', async () => {
    const { S } = montar({ zap: zapOk(ITEM), klingo: (c) => (c.acao === 'cancelar' ? { ok: false, motivo: 'prazo_cancelamento', mensagem: 'Faltam menos horas do que o prazo.' } : { ok: true }) }); await S.modo(true);
    await S.atualizarStatus(); const s = S.solicitacoes()[0];
    await assert.rejects(S.cancelarReal(s), (e) => e.real && e.real.motivo === 'prazo_cancelamento');
    assert.equal(S.solicitacoes()[0].status, 'marcado');
  });

  await t('REMARCAR: manda consulta, convênio de origem, pessoa e novo horário; mantém o mesmo protocolo e chave; não volta ao painel', async () => {
    const { S, chamadas } = montar({ zap: zapOk(ITEM), klingo: (c) => (c.acao === 'remarcar' ? { ok: true, voucher: '9002', data: '2030-12-30', hora: '09:20', profissional: 'MARIA CELESTE CUNHA', unidade: 'DESENVOAR', remarcacoes: 1 } : { ok: true }) }); await S.modo(true);
    await S.atualizarStatus();
    const novo = await S.remarcarReal('ZAP-8KW8S3D69K', { slot: { data: '2030-12-30', hora: '09:20', profId: '63', unidade: 'Desenvoar', profissional: 'Maria Celeste Cunha' } });
    const c = chamadas.find((x) => x[0] === 'pre-marcacao-klingo' && x[1].acao === 'remarcar')[1];
    assert.equal(c.token, 'aparelho-secreto-123'); assert.equal(c.pessoa, ITEM.pessoa); assert.equal(c.protocolo, 'ZAP-8KW8S3D69K'); assert.equal(c.chave, ITEM.chave);
    assert.equal(c.consulta, 1132); assert.equal(c.pagador, 'AMIL', 'usa o convênio exato do servidor, não o de um formulário que não existe');
    assert.deepEqual(c.slot, { data: '2030-12-30', hora: '09:20', profissionalId: '63', unidade: 'Desenvoar' });
    assert.equal(novo.status, 'marcado'); assert.equal(novo.remarcacoes, 1); assert.equal(novo.dados.slot.hora, '09:20'); assert.equal(novo.real.voucher, '9002');
    await nada(); await nada();
    assert.ok(!chamadas.some((x) => x[0] === 'pre_marcacao_registrar'), 'remarcar não cria pedido no painel');
    // e a lista seguinte do servidor (ainda com o horário velho em cache) não duplica nem desfaz
    assert.equal(S.solicitacoes().length, 1);
  });

  await t('marcação feita pelo site continua igual: pagador pelo formulário e reenvio ao painel ao mudar', async () => {
    const { S, chamadas } = montar({ zap: zapOk(), klingo: (c) => (c.acao === 'marcar' ? { ok: true, voucher: '9001', data: '2030-02-01', hora: '10:00', profissional: 'MARIA SOUZA', unidade: 'DESENVOAR' } : { ok: true }) }); await S.modo(true);
    const dados = { paciente: { tipo: 'filho', nome: 'Maria', nomeCrianca: 'Ana', telefone: '(71) 99999-0000', email: 'a@b.c' }, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'convenio', convenio: 'Amil', convId: 'AMIL', plano: 'X', planoId: '14', carteirinha: true, slot: { data: '2030-02-01', hora: '10:00', profId: '63', unidade: 'Desenvoar', profissional: 'Maria Souza' } };
    const s = await S.marcar(dados, { acesso: { pessoa: 'eu' } });
    assert.equal(chamadas.find((x) => x[0] === 'pre-marcacao-klingo' && x[1].acao === 'marcar')[1].pagador, 'AMIL#14');
    assert.ok(!s.zap);
    S.solicitacaoAtualizar(s.protocolo, (x) => { x.status = 'cancelado'; });
    await nada(); await nada();
    assert.ok(chamadas.filter((x) => x[0] === 'pre_marcacao_registrar').length >= 2, 'o pedido do site segue indo ao painel');
  });

  console.log(`\n${n} testes passaram`);
})();
