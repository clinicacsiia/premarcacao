const assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm');
const SRC = fs.readFileSync(__dirname + '/../integracao-simulada.js', 'utf8');
function montar(modoServidor, respostaKlingo) {
  const mem = {}, chamadas = [];
  const win = { addEventListener() {}, dispatchEvent() {} };
  const ctx = vm.createContext({ window: win, document: { dispatchEvent() {}, addEventListener() {} }, CustomEvent: class { constructor(n, o) { this.n = n; this.detail = o && o.detail; } },
    localStorage: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } },
    setTimeout: (f, ms) => (ms === 700 ? setTimeout(f, 1) : 0), clearTimeout() {}, AbortController, console, Date, JSON, Math, Promise, Set, Map, Error, URLSearchParams, crypto: require('node:crypto').webcrypto,
    fetch: async (url, init) => {
      const corpo = init && init.body ? JSON.parse(init.body) : null; chamadas.push([url.split('/').pop(), corpo]);
      const j = (d, ok = true) => ({ ok, json: async () => d });
      if (url.includes('pre_marcacao_modo')) return j(modoServidor);
      if (url.includes('pre_marcacao_registrar')) return j('x');
      if (url.includes('pre-marcacao-klingo')) { const r = typeof respostaKlingo === 'function' ? respostaKlingo(corpo) : respostaKlingo; if (r === 'REDE') throw new Error('rede'); return j(r); }
      return j({});
    } });
  ctx.self = ctx; vm.runInContext(SRC, ctx);
  return { S: win.CSI_SIM, mem, chamadas };
}
const dados = () => ({ paciente: { tipo: 'filho', nome: 'Maria', nomeCrianca: 'Ana', telefone: '(71) 99999-0000', email: 'a@b.c' }, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'particular', convenio: '', convId: '', plano: '', planoId: '', carteirinha: false, fotoCart: '', slot: { data: '2030-02-01', hora: '10:00', unidade: 'Desenvoar', profissional: 'Maria Souza', local: '', profId: '63' }, pendencias: [], estado: null });
const MODO_REAL = { teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 };
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.message); process.exitCode = 1; } };
const login = (mem) => { mem['teste_csi_acesso_v2'] = JSON.stringify({ dev: 'aparelho-secreto-123' }); };
const OK = { ok: true, voucher: '9001', data: '2030-02-01', hora: '10:00', profissional: 'MARIA SOUZA', unidade: 'DESENVOAR' };

(async () => {
  await t('teste ligado: marcação simulada, nada vai à função de marcação real', async () => {
    const { S, chamadas } = montar({ teste: true }, OK);
    const s = await S.marcar(dados(), { acesso: { pessoa: 'eu' } });
    assert.match(s.protocolo, /^TESTE-/); assert.equal(s.status, 'marcado'); assert.ok(!s.real);
    assert.ok(!chamadas.some((c) => c[0] === 'pre-marcacao-klingo'));
  });
  await t('servidor sem resposta: vale o TESTE (nunca marca de verdade na dúvida)', async () => {
    const { S, chamadas } = montar(null, OK);
    const s = await S.marcar(dados(), { acesso: { pessoa: 'eu' } });
    assert.match(s.protocolo, /^TESTE-/); assert.ok(!chamadas.some((c) => c[0] === 'pre-marcacao-klingo'));
  });
  await t('real: manda só quem é a pessoa e o horário; token no corpo da função, nunca no registro do painel', async () => {
    const { S, mem, chamadas } = montar(MODO_REAL, OK); login(mem);
    const s = await S.marcar(dados(), { acesso: { pessoa: 'filho-uuid-1' } });
    const c = chamadas.find((x) => x[0] === 'pre-marcacao-klingo')[1];
    assert.equal(c.acao, 'marcar'); assert.equal(c.pessoa, 'filho-uuid-1'); assert.equal(c.consulta, 1132); assert.equal(c.pagador, 'Particular');
    assert.deepEqual(c.slot, { data: '2030-02-01', hora: '10:00', profissionalId: '63', unidade: 'Desenvoar' });
    assert.match(c.protocolo, /^CSI-\d{6}-\d{4}$/); assert.ok(c.chave.length >= 16); assert.equal(c.token, 'aparelho-secreto-123');
    assert.equal(s.status, 'marcado'); assert.equal(s.tipo, 'marcacao'); assert.equal(s.real.voucher, '9001'); assert.equal(s.dados.slot.profissional, 'Maria Souza'); assert.equal(s.dados.slot.unidade, 'Desenvoar');
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    const reg = chamadas.find((x) => x[0] === 'pre_marcacao_registrar');
    assert.ok(reg, 'envia ao painel'); assert.equal(reg[1].p.origem, 'piloto'); assert.equal(reg[1].p.status, 'marcado');
    const txt = JSON.stringify(reg[1]); assert.ok(!txt.includes('aparelho-secreto-123') && !/cpf/i.test(txt), 'sem token nem CPF no que vai ao painel');
  });
  await t('real sem acesso (não entrou com celular e PIN): não chama a função, pede a pré-marcação', async () => {
    const { S, chamadas } = montar(MODO_REAL, OK);
    await assert.rejects(S.marcar(dados(), { acesso: null }), (e) => e.real && e.real.motivo === 'sem_acesso');
    assert.ok(!chamadas.some((c) => c[0] === 'pre-marcacao-klingo')); assert.equal(S.solicitacoes().length, 0);
  });
  await t('real: regra da clínica recusa: nada é guardado como marcação', async () => {
    const { S, mem } = montar(MODO_REAL, { ok: false, motivo: 'regra_clinica', mensagem: 'Pela regra da clínica...', regra: 'primeira_consulta' }); login(mem);
    await assert.rejects(S.marcar(dados(), { acesso: { pessoa: 'eu' } }), (e) => e.real.motivo === 'regra_clinica' && /^CSI-/.test(e.real.protocolo));
    assert.equal(S.solicitacoes().length, 0);
  });
  await t('real: resposta perdida na marcação vira "incerto" (a equipe confere), nunca "falhou"', async () => {
    const { S, mem } = montar(MODO_REAL, 'REDE'); login(mem);
    await assert.rejects(S.marcar(dados(), { acesso: { pessoa: 'eu' } }), (e) => e.real.motivo === 'incerto' && !!e.real.protocolo);
  });
  await t('real: pré-marcação continua sendo pré-marcação (não chama a marcação real)', async () => {
    const { S, mem, chamadas } = montar(MODO_REAL, OK); login(mem);
    const s = await S.marcar(dados(), { preMarcacao: true, motivo: 'sem plano', acesso: { pessoa: 'eu' } });
    assert.equal(s.status, 'aguardando_equipe'); assert.match(s.protocolo, /^CSI-/); assert.ok(!chamadas.some((c) => c[0] === 'pre-marcacao-klingo'));
  });
  await t('real: antecedência e prazo vêm do servidor, não do ajuste local', async () => {
    const { S, mem } = montar({ ...MODO_REAL, antecedencia_horas: 48, prazo_pre_horas: 12 }, OK); login(mem);
    S.configSalvar({ antecedencia_horas: 0, exames_inativos: ['c-1132'], prazo_pre_horas: 72 }); await S.modo(true);
    const c = S.config(); assert.equal(c.antecedencia_horas, 48); assert.equal(c.prazo_pre_horas, 12); assert.equal(c.exames_inativos.length, 0);
  });
  await t('cancelar real: cancela no servidor e só então muda o status', async () => {
    const { S, mem, chamadas } = montar(MODO_REAL, (c) => (c.acao === 'marcar' ? OK : { ok: true, cancelado: '9001' })); login(mem);
    const s = await S.marcar(dados(), { acesso: { pessoa: 'eu' } });
    await S.cancelarReal(s);
    const c = chamadas.filter((x) => x[0] === 'pre-marcacao-klingo').pop()[1]; assert.equal(c.acao, 'cancelar'); assert.equal(c.protocolo, s.protocolo); assert.equal(c.chave, s.chave); assert.ok(!('voucher' in c), 'o voucher nunca vai do navegador');
    assert.equal(S.solicitacoes()[0].status, 'cancelado');
  });
  await t('cancelar real recusado (menos de 24 h): o status NÃO muda', async () => {
    const { S, mem } = montar(MODO_REAL, (c) => (c.acao === 'marcar' ? OK : { ok: false, motivo: 'prazo_cancelamento', mensagem: 'Ligue para a clínica.' })); login(mem);
    const s = await S.marcar(dados(), { acesso: { pessoa: 'eu' } });
    await assert.rejects(S.cancelarReal(s), (e) => e.real.motivo === 'prazo_cancelamento');
    assert.equal(S.solicitacoes()[0].status, 'marcado');
  });
  await t('remarcar real: troca o horário e soma a remarcação', async () => {
    const { S, mem, chamadas } = montar(MODO_REAL, (c) => (c.acao === 'marcar' ? OK : { ok: true, voucher: '9002', data: '2030-02-05', hora: '09:00', profissional: 'JOANA LIMA', unidade: 'DESENVOAR', remarcacoes: 1 })); login(mem);
    const s = await S.marcar(dados(), { acesso: { pessoa: 'eu' } });
    const novo = await S.remarcarReal(s.protocolo, { slot: { data: '2030-02-05', hora: '09:00', profId: '70', unidade: 'Desenvoar', profissional: 'Joana Lima' } });
    const c = chamadas.filter((x) => x[0] === 'pre-marcacao-klingo').pop()[1]; assert.equal(c.acao, 'remarcar'); assert.equal(c.slot.profissionalId, '70'); assert.equal(c.pessoa, 'eu');
    assert.equal(novo.remarcacoes, 1); assert.equal(novo.dados.slot.hora, '09:00'); assert.equal(novo.dados.slot.profissional, 'Joana Lima'); assert.equal(novo.real.voucher, '9002');
  });
  await t('remarcar real de uma marcação de teste (sem registro real): recusa sem chamar o servidor', async () => {
    const { S, mem, chamadas } = montar({ teste: true }, OK); login(mem);
    const s = await S.marcar(dados(), {}); await S.modo(true);
    const { S: S2 } = { S };
    await assert.rejects(S.remarcarReal(s.protocolo, { slot: dados().slot }), (e) => e.real.motivo === 'sem_registro'); assert.ok(!chamadas.some((c) => c[0] === 'pre-marcacao-klingo'));
  });
  await t('completar pré-marcação em produção: o MESMO protocolo vira a marcação', async () => {
    const A = montar(MODO_REAL, OK); login(A.mem);
    const pre = await A.S.marcar({ ...dados(), slot: null }, { preMarcacao: true, motivo: 'sem plano', acesso: { pessoa: 'eu' } });
    const fim = await A.S.marcar(dados(), { acesso: { pessoa: 'eu' }, completando: pre.protocolo });
    assert.equal(fim.protocolo, pre.protocolo); assert.equal(fim.status, 'marcado'); assert.equal(fim.tipo, 'marcacao'); assert.equal(fim.venceEm, null); assert.equal(A.S.solicitacoes().length, 1);
    const c = A.chamadas.filter((x) => x[0] === 'pre-marcacao-klingo').pop()[1]; assert.equal(c.protocolo, pre.protocolo); assert.equal(c.chave, A.S.solicitacoes()[0].chave); assert.ok(c.chave.length >= 16);
  });
  await t('salvar sexo e mãe: vai só ao servidor, com o aparelho e a pessoa; sem aparelho recusa', async () => {
    const { S, mem, chamadas } = montar(MODO_REAL, { ok: true }); login(mem);
    await S.salvarDadosCadastro('filho-uuid-1', { sexo: 'F', mae: 'Maria Souza' });
    assert.deepEqual({ ...chamadas.find((x) => x[0] === 'pre-marcacao-klingo')[1] }, { acao: 'salvar_dados', token: 'aparelho-secreto-123', pessoa: 'filho-uuid-1', sexo: 'F', mae: 'Maria Souza' });
    const B = montar(MODO_REAL, { ok: true });
    await assert.rejects(B.S.salvarDadosCadastro('eu', { sexo: 'M' }), (e) => e.real.motivo === 'sem_acesso'); assert.ok(!B.chamadas.some((x) => x[0] === 'pre-marcacao-klingo'));
  });
  await t('primeira vez: a marcação guarda o aviso (real.primeiraVez) e o pedido segue como marcação', async () => {
    const { S, mem } = montar(MODO_REAL, { ...OK, primeira_vez: true }); login(mem);
    const s = await S.marcar(dados(), { acesso: { pessoa: 'filho-uuid-1' } }); assert.equal(s.real.primeiraVez, true); assert.equal(s.status, 'marcado');
  });
  await t('checar médico: manda o convênio escolhido; devolve o aviso do retorno e "2 blocos sem ser primeira vez"', async () => {
    const { S, mem, chamadas } = montar(MODO_REAL, (c) => (c.acao === 'checar_medico' ? { ok: true, verificado: true, liberado: true, primeira: false, blocos: 2, aviso: 'Retorno de 16 a 30 dias: cobrança de R$ 100,00, feita na recepção.', lotados: [] } : OK)); login(mem);
    await S.modo();   // carrega o modo real (o servidor diz que o teste está desligado)
    const r = await S.checarMedico('c-1472', 'Ludmila', { pessoa: 'eu' }, 'BRADESCO SAUDE#457');
    const c = chamadas.find((x) => x[0] === 'pre-marcacao-klingo')[1];
    assert.equal(c.acao, 'checar_medico'); assert.equal(c.pagador, 'BRADESCO SAUDE#457');
    assert.equal(r.liberado, true); assert.equal(r.blocos, 2); assert.equal(r.primeira, false); assert.match(r.aviso, /R\$ 100,00/);
    const { S: S2, mem: mem2 } = montar(MODO_REAL, { ok: true, verificado: true, liberado: false, mensagem: 'Pela regra da clínica, esta médica atende somente particular.' }); login(mem2); await S2.modo();
    const r2 = await S2.checarMedico('c-1132', 'Bianca', { pessoa: 'eu' }, 'CASSI#1');
    assert.equal(r2.liberado, false); assert.match(r2.mensagem, /somente particular/);
  });
  await t('real: marcação de 2 blocos sem ser primeira vez e com aviso do retorno guarda os dois para a tela de confirmação', async () => {
    const { S, mem } = montar(MODO_REAL, { ...OK, hora2: '10:30', voucher2: '9002', primeira_consulta: false, aviso_retorno: 'Retorno de 16 a 30 dias: cobrança de R$ 100,00, feita na recepção.' }); login(mem);
    const s = await S.marcar(dados(), { acesso: { pessoa: 'eu' } });
    assert.equal(s.real.hora2, '10:30'); assert.equal(s.real.primeira, false); assert.match(s.real.avisoRetorno, /R\$ 100,00/);
  });
  console.log(`\n${n} testes passaram`);
})();
