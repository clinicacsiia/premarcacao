// Painel: "Marcar este horário no Klingo" (em PRODUÇÃO) marca de verdade pela função pre-marcacao-klingo e AVISA quando não marca.
// Sem internet e sem Klingo: respostas inventadas. Rodar: node painel-agendar-klingo.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js[^"]*"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
const dia = (n) => new Date(Date.now() + n * 864e5 - 3 * 3600e3).toISOString().slice(0, 10);
const agora = new Date().toISOString();
const base = { origem: 'teste', fila: 'novo', tipo_ident: 'proprio', responsavel: '', email: '', pagamento: 'particular', convenio: '', plano: '', horario_local: '', periodo: '', dias: [], pendencias: [], motivo: '', carteirinha: false, obs: '', atendido_em: null, agendado_em: null, historico: [], criado_em: agora, atualizado_em: agora, proc_id: 'c-1132', pagador: 'Particular', telefone: '71999990000' };
const LINHAS = [{ ...base, id: 'b2', protocolo: 'CSI-PRE-2', tipo: 'pre_marcacao', situacao: 'aguardando_equipe', nome_paciente: 'João Lima', consulta: 'Consulta com pediatra', medico: '', horario_data: null, horario_hora: '', vence_em: new Date(Date.now() + 20 * 3600e3).toISOString(), klingo: null }];
const HORARIOS = [{ data: dia(5), hora: '14:20', profissional: 'MARIA CELESTE CUNHA', profissionalId: 63, unidade: 'Desenvoar' }, { data: dia(5), hora: '15:40', profissional: 'MARIA CELESTE CUNHA', profissionalId: 63, unidade: 'Desenvoar' }];

async function cenario({ teste = false, respostaKlingo = { ok: true, voucher: '9001' }, falhaRede = false, linhas = LINHAS } = {}) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
  const w = dom.window, log = { klingo: [], agendarRpc: [], agenda: 0 };
  const modo = { teste, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 };
  w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt-da-equipe', refresh: 'r', exp: Date.now() + 3600e3, email: 'eq@x.com' }));
  w.fetch = async (url, init) => {
    const u = String(url), corpo = init && init.body ? JSON.parse(init.body) : null, j = (d, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(d), json: async () => d });
    if (/rpc\/pre_marcacao_modo/.test(u)) return j(modo);
    if (/rpc\/papel_atual/.test(u)) return j('atendente');
    if (/rpc\/pre_marcacao_listar/.test(u)) return j(linhas);
    if (/rpc\/pre_marcacao_agendar/.test(u)) { log.agendarRpc.push(corpo); return j({ ok: true }); }
    if (/functions\/v1\/teste-opcoes-klingo/.test(u)) return j({ ok: true, convenios: [], consultasNaApi: [1132] });
    if (/functions\/v1\/teste-agenda-klingo/.test(u)) { log.agenda++; return j({ ok: true, estado: 'com_horarios', horarios: HORARIOS }); }
    if (/functions\/v1\/pre-marcacao-klingo/.test(u)) { log.klingo.push([corpo, init.headers.Authorization]); if (falhaRede) throw new Error('offline'); return j(respostaKlingo, respostaKlingo.ok === true, respostaKlingo.ok === true ? 200 : 502); }
    return j({});
  };
  w.eval(JS); await new Promise((r) => setTimeout(r, 120));
  return { w, log, doc: w.document, txt: (s) => w.document.querySelector(s).textContent.replace(/\s+/g, ' '), modal: () => w.document.getElementById('modalC').textContent.replace(/\s+/g, ' ') };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const botao = (c, t) => [...c.doc.querySelectorAll('button')].find((b) => b.textContent.trim() === t);
async function ateModal(c, rotuloBotao) {
  c.doc.querySelector('[data-id="b2"]').click(); await espera(150);
  const hora = [...c.doc.querySelectorAll('#blocoAgenda .hora')].find((b) => b.textContent.startsWith('14:20')); assert.ok(hora, 'horário 14:20 na lista'); hora.click(); await espera(20);
  botao(c, rotuloBotao).click(); await espera(40);
}
const confirmar = async (c, rotulo) => { botao(c, rotulo).click(); await espera(200); };
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };

(async () => {
  await t('produção: o botão oferece marcar NO KLINGO e a janela diz que será marcado de verdade', async () => {
    const c = await cenario(); await ateModal(c, 'Marcar este horário no Klingo');
    assert.match(c.modal(), /MARCADO AGORA no Klingo, de verdade/); assert.match(c.modal(), /Consulta com pediatra \(Particular\)/); assert.ok(botao(c, 'Marcar no Klingo'));
    assert.equal(c.log.klingo.length, 0, 'nada é enviado antes de confirmar');
  });
  await t('produção: confirmar envia ao Klingo só o pedido e o horário (com o login da equipe) e NÃO grava só no painel', async () => {
    const c = await cenario(); await ateModal(c, 'Marcar este horário no Klingo'); await confirmar(c, 'Marcar no Klingo');
    assert.equal(c.log.klingo.length, 1); const [corpo, auth] = c.log.klingo[0];
    assert.deepEqual(corpo, { acao: 'agendar_equipe', protocolo: 'CSI-PRE-2', consulta: 1132, pagador: 'Particular', slot: { data: dia(5), hora: '14:20', profissionalId: '63', unidade: 'Desenvoar' } });
    assert.equal(auth, 'Bearer jwt-da-equipe'); assert.equal(c.log.agendarRpc.length, 0, 'não usa o registro só-no-painel');
    assert.match(c.doc.getElementById('toasts').textContent, /Marcado no Klingo! Voucher 9001/); assert.equal(c.doc.getElementById('modal').hidden, true);
    assert.ok(!JSON.stringify(corpo).match(/cpf|nascimento/i), 'CPF e nascimento nunca passam pelo navegador');
  });
  for (const [motivo, trecho, titulo] of [
    ['paciente_nao_identificado', /cadastro deste paciente no aplicativo/, /NÃO foi marcado no Klingo/],
    ['sem_cadastro_klingo', /não tem cadastro no Klingo/, /NÃO foi marcado no Klingo/],
    ['horario_ocupado', /acabou de ser ocupado/, /NÃO foi marcado no Klingo/],
    ['nao_confere', /não batem com o cadastro do Klingo/, /NÃO foi marcado no Klingo/],
    ['incerto', /Confira na agenda do Klingo ANTES de tentar de novo/, /NÃO SEI se marcou no Klingo/],
  ]) await t(`falha "${motivo}": avisa na janela E deixa o aviso fixo na ficha, sem registrar como agendado`, async () => {
    const c = await cenario({ respostaKlingo: { ok: false, motivo, mensagem: 'x' } }); await ateModal(c, 'Marcar este horário no Klingo'); await confirmar(c, 'Marcar no Klingo');
    assert.match(c.modal(), titulo); assert.match(c.modal(), trecho); assert.equal(c.doc.getElementById('modal').hidden, false, 'a janela de aviso fica aberta até a pessoa ler');
    assert.equal(c.log.agendarRpc.length, 0, 'não grava "agendado" no painel quando o Klingo não marcou');
    [...c.doc.getElementById('modalC').querySelectorAll('button')].find((b) => b.textContent.trim() === 'Entendi').click(); await espera(20); assert.equal(c.doc.getElementById('modal').hidden, true);
    assert.match(c.txt('#blocoAgenda'), titulo); assert.match(c.txt('#blocoAgenda'), trecho);   // o aviso continua na ficha
  });
  await t('horário ocupado: o painel busca a agenda de novo para tirar a vaga da lista', async () => {
    const c = await cenario({ respostaKlingo: { ok: false, motivo: 'horario_ocupado' } }); await ateModal(c, 'Marcar este horário no Klingo'); const antes = c.log.agenda; await confirmar(c, 'Marcar no Klingo'); await espera(100);
    assert.ok(c.log.agenda > antes, 'consultou a agenda de novo');
  });
  await t('conexão caiu na hora de marcar: avisa que NÃO SEI se marcou (não diz "tente de novo")', async () => {
    const c = await cenario({ falhaRede: true }); await ateModal(c, 'Marcar este horário no Klingo'); await confirmar(c, 'Marcar no Klingo');
    assert.match(c.modal(), /NÃO SEI se marcou no Klingo/); assert.match(c.modal(), /Confira na agenda do Klingo/); assert.equal(c.log.agendarRpc.length, 0);
  });
  await t('Klingo marcou mas o registro não gravou: aviso forte para NÃO marcar de novo', async () => {
    const c = await cenario({ respostaKlingo: { ok: true, voucher: '9002', aviso: 'registro_pendente' } }); await ateModal(c, 'Marcar este horário no Klingo'); await confirmar(c, 'Marcar no Klingo');
    assert.match(c.modal(), /Marcou no Klingo, mas o painel não registrou/); assert.match(c.modal(), /voucher 9002/); assert.match(c.modal(), /NÃO marque de novo/);
  });
  await t('ambiente de TESTE: continua só registrando no painel, sem tocar no Klingo', async () => {
    const c = await cenario({ teste: true }); await ateModal(c, 'Agendar este horário');
    assert.match(c.modal(), /A vaga no Klingo continua sendo lançada pela equipe/); await confirmar(c, 'Confirmar agendamento');
    assert.equal(c.log.klingo.length, 0); assert.equal(c.log.agendarRpc.length, 1);
  });
  await t('"Registrar à mão" em produção: só grava no painel e avisa que NÃO vai ao Klingo', async () => {
    const c = await cenario(); c.doc.querySelector('[data-id="b2"]').click(); await espera(150);
    const d = c.doc.querySelector('#blocoAgenda details'); d.open = true; const ins = d.querySelectorAll('input'); ins[0].value = dia(6); ins[0].dispatchEvent(new c.w.Event('input')); ins[1].value = '09:00'; ins[1].dispatchEvent(new c.w.Event('input'));
    botao(c, 'Registrar agendamento').click(); await espera(40);
    assert.match(c.modal(), /só grava no painel/); assert.match(c.modal(), /NÃO é lançada no Klingo/); await confirmar(c, 'Confirmar agendamento');
    assert.equal(c.log.klingo.length, 0); assert.equal(c.log.agendarRpc.length, 1);
  });
  await t('pedido já marcado pela equipe no Klingo: mostra "pela equipe" (e quem), não "pelo paciente"', async () => {
    const l = { ...LINHAS[0], situacao: 'marcado', fila: 'resolvido', tipo: 'marcacao', horario_data: dia(5), horario_hora: '14:20', medico: 'MARIA', klingo: { voucher: '9001', estado: 'marcado', remarcacoes: 0 }, historico: [{ acao: 'marcou_klingo', por: 'Ana', texto: 'x' }] };
    const c = await cenario({ linhas: [l] }); [...c.doc.querySelectorAll('.aba')].find((b) => b.textContent.startsWith('Agendadas')).click(); await espera(40); c.doc.querySelector('[data-id="b2"]').click(); await espera(100);
    assert.match(c.txt('#blocoAgenda'), /Marcado no Klingo pela equipe \(Ana\)/); assert.ok(!/pelo paciente:/.test(c.txt('#blocoAgenda')));
  });
  await t('produção: "Usar este horário" escolhe NA LISTA do Klingo e o botão marca de verdade (não preenche à mão)', async () => {
    const l = { ...LINHAS[0], horario_data: dia(5), horario_hora: '14:20', medico: 'Maria Celeste Cunha' };
    const c = await cenario({ linhas: [l] }); c.doc.querySelector('[data-id="b2"]').click(); await espera(150);
    botao(c, 'Usar este horário').click(); await espera(300);
    assert.ok(!c.doc.querySelector('#blocoAgenda details').open || !c.doc.querySelector('#blocoAgenda details input[type=date]').value, 'não preencheu o formulário à mão');
    assert.match(c.txt('#blocoAgenda'), /Horário escolhido: .*14:20/);
    botao(c, 'Marcar este horário no Klingo').click(); await espera(40); await confirmar(c, 'Marcar no Klingo');
    assert.equal(c.log.klingo.length, 1); assert.equal(c.log.klingo[0][0].acao, 'agendar_equipe'); assert.equal(c.log.agendarRpc.length, 0, 'não gravou só no painel');
  });
  await t('produção: "Usar este horário" com a vaga fora da agenda do Klingo avisa e NÃO cai no registro à mão', async () => {
    const l = { ...LINHAS[0], horario_data: dia(5), horario_hora: '07:00', medico: 'Maria Celeste Cunha' };
    const c = await cenario({ linhas: [l] }); c.doc.querySelector('[data-id="b2"]').click(); await espera(150);
    botao(c, 'Usar este horário').click(); await espera(300);
    assert.ok(!/Horário escolhido:/.test(c.txt('#blocoAgenda'))); assert.equal(c.doc.querySelector('#blocoAgenda details input[type=date]').value, '');
  });
  await t('ambiente de TESTE: "Usar este horário" continua preenchendo à mão', async () => {
    const l = { ...LINHAS[0], horario_data: dia(5), horario_hora: '14:20', medico: 'Maria Celeste Cunha' };
    const c = await cenario({ teste: true, linhas: [l] }); c.doc.querySelector('[data-id="b2"]').click(); await espera(150);
    botao(c, 'Usar este horário').click(); await espera(60);
    assert.equal(c.doc.querySelector('#blocoAgenda details input[type=date]').value, dia(5));
  });
  console.log(`\n${n} testes do painel (agendar no Klingo) passaram`); process.exit(process.exitCode || 0);
})().catch((e) => { console.log('ERRO', e.stack); process.exit(1); });
