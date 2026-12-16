const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const dia = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
const IDENT = { tipo: 'filho', nome: 'Maria Souza', telefone: '(71) 99999-0000', email: 'm@x.com', nomeCrianca: 'Ana Souza', irmaos: [], acesso: { pessoa: 'filho-uuid-1' } };
const ESTADO = (extra = {}) => ({ ident: IDENT, passo: 'resumo', hist: ['pagto'], tipo: 'consulta', procId: 'c-1132', procNome: 'Consulta com pediatra', procTipo: 'consulta', procAtivo: true, medico: '63', medicoNome: 'Maria Souza', preco: null, preparo: '', pagto: 'particular', convId: '', convNome: '', plano: '', planoId: '', cart: { anexada: false, semAgora: false, foto: '' }, slot: { data: dia, hora: '10:00', unidade: 'Desenvoar', profissional: 'Maria Souza', local: '', profId: '63' }, semHorario: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null }, regras: true, retorno: false, remarcando: '', ...extra });
async function cenario(modo, respostaKlingo, estadoExtra, sementes) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window, chamadas = [];
  w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(ESTADO(estadoExtra)));
  w.localStorage.setItem('teste_csi_acesso_v2', JSON.stringify({ dev: 'aparelho-secreto-123' }));
  for (const [k, v] of Object.entries(sementes || {})) w.localStorage.setItem(k, JSON.stringify(v));
  w.fetch = async (url, init) => {
    const corpo = init && init.body ? JSON.parse(init.body) : null; chamadas.push([String(url).split('/').pop(), corpo]);
    const j = (d) => ({ ok: true, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j(modo);
    if (/pre-marcacao-klingo/.test(url)) return j(typeof respostaKlingo === 'function' ? respostaKlingo(corpo) : respostaKlingo);
    if (/pre_marcacao_registrar/.test(url)) return j('x');
    if (/pre_marcacao_consultar/.test(url)) return j([]);
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  w.CSI_MARCACAO.abrir(IDENT);
  await new Promise((r) => setTimeout(r, 80));
  return { w, chamadas, texto: () => w.document.getElementById('marc').textContent.replace(/\s+/g, ' ') };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
const REAL = { teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 };
const OK = { ok: true, voucher: '9001', data: dia, hora: '10:00', profissional: 'MARIA SOUZA', unidade: 'DESENVOAR' };

(async () => {
  await t('produção: o resumo mostra MARCAÇÃO e a faixa laranja some', async () => {
    const c = await cenario(REAL, OK);
    assert.match(c.texto(), /Confira os dados/); assert.match(c.texto(), /MARCAÇÃO/); assert.equal(c.w.document.getElementById('faixaTeste').hidden, true);
  });
  await t('produção: confirmar marca de verdade e mostra "marcado na agenda da clínica"', async () => {
    const c = await cenario(REAL, OK);
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /MARCAÇÃO confirmada/); assert.match(c.texto(), /marcado na agenda da clínica/);
    const k = c.chamadas.find((x) => x[0] === 'pre-marcacao-klingo')[1]; assert.equal(k.pessoa, 'filho-uuid-1'); assert.equal(k.slot.profissionalId, '63');
    const reg = c.chamadas.filter((x) => x[0] === 'pre_marcacao_registrar').pop(); assert.ok(!reg || !JSON.stringify(reg[1]).includes('filho-uuid-1'), 'a pessoa do acesso não vai nos dados do pedido');
    assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_solicitacoes_v1'))[0].real.voucher, '9001');
  });
  await t('teste ligado: nada muda (marcação simulada, faixa visível)', async () => {
    const c = await cenario({ teste: true }, OK);
    assert.equal(c.w.document.getElementById('faixaTeste').hidden, false);
    c.w.document.getElementById('marcConfirmar').click(); await espera(1100);
    assert.match(c.texto(), /MARCAÇÃO confirmada/); assert.match(c.texto(), /Seu horário está reservado/); assert.ok(!c.chamadas.some((x) => x[0] === 'pre-marcacao-klingo'));
  });
  await t('produção: regra da clínica -> oferece pré-marcação com o horário como desejado', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'regra_clinica', mensagem: 'Pela regra da clínica, este agendamento precisa ser feito pela equipe.' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /Quer deixar uma pré-marcação\?/); assert.match(c.texto(), /Pela regra da clínica/);
    assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_solicitacoes_v1') || '[]').length, 0, 'nada gravado como marcação');
  });
  await t('produção: horário ocupado -> volta à escolha do horário com aviso', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'horario_ocupado', mensagem: 'Este horário acabou de ser ocupado. Escolha outro.' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(250);
    assert.match(c.texto(), /Escolha o dia e o horário|Consultando horários|Não conseguimos consultar/); assert.match(c.texto() + JSON.stringify(JSON.parse(c.w.localStorage.getItem('teste_marc_estado_v1'))), /acabou de ser ocupado/);
  });
  await t('produção: restrição da médica (convênio) -> pré-marcação com o aviso da regra, sem gravar marcação', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'regra_clinica', regra: 'convenio_nao_atendido', mensagem: 'Pela regra da clínica, esta médica não atende o convênio Cassi. O seu pedido segue como pré-marcação: preencha tudo certinho.' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /Quer deixar uma pré-marcação\?/); assert.match(c.texto(), /não atende o convênio Cassi/);
    assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_solicitacoes_v1') || '[]').length, 0, 'nada gravado como marcação');
  });
  await t('produção: limite de pacientes do convênio no dia -> volta à escolha do horário com o aviso (não vira pré-marcação)', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'convenio_lotado', mensagem: 'Para este dia, esta médica já atingiu o limite de pacientes deste convênio. Escolha outro dia.' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(250);
    assert.doesNotMatch(c.texto(), /Quer deixar uma pré-marcação\?/);
    assert.match(c.texto() + JSON.stringify(JSON.parse(c.w.localStorage.getItem('teste_marc_estado_v1'))), /limite de pacientes deste convênio/);
  });
  await t('produção: consulta de 2 horários que não é primeira vez e aviso do retorno aparecem na confirmação', async () => {
    const c = await cenario(REAL, { ...OK, hora2: '10:30', voucher2: '9002', primeira_consulta: false, aviso_retorno: 'Retorno de 16 a 30 dias da última consulta com esta médica: cobrança de R$ 100,00, feita na recepção.' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /MARCAÇÃO confirmada/); assert.match(c.texto(), /Esta consulta ocupa 2 horários seguidos: 10:00 e 10:30/); assert.doesNotMatch(c.texto(), /Esta primeira consulta ocupa/);
    assert.match(c.texto(), /Atenção: Retorno de 16 a 30 dias.*R\$ 100,00/);
    const c2 = await cenario(REAL, { ...OK, hora2: '10:20', voucher2: '9002', primeira_consulta: true });
    c2.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c2.texto(), /Esta primeira consulta ocupa 2 horários seguidos/); assert.doesNotMatch(c2.texto(), /Atenção: Retorno/);
  });
  await t('produção: PIN vencido -> mensagem com "Digitar o PIN" e botão volta a funcionar', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'bloqueado', mensagem: 'Digite o seu PIN de novo para continuar.' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /Digite o seu PIN de novo/); assert.match(c.texto(), /Digitar o PIN/); assert.equal(c.w.document.getElementById('marcConfirmar').disabled, false);
  });
  await t('produção: Klingo fora do ar -> "Tentar de novo" na mesma tela', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'indisponivel', mensagem: 'O sistema de agenda não respondeu agora.' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /não respondeu agora/); assert.match(c.texto(), /Confira os dados/); assert.equal(c.w.document.getElementById('marcConfirmar').textContent, 'Tentar de novo');
  });
  await t('produção: resposta perdida (incerto) -> pré-marcação para a equipe conferir, com o código', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'incerto', mensagem: 'Não conseguimos confirmar...' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /A equipe confere no Klingo se ele foi marcado \(código CSI-/);
  });
  await t('Acompanhar em produção: marcação real tem Cancelar e Remarcar; sem os botões [Teste]', async () => {
    const c = await cenario(REAL, (b) => (b.acao === 'cancelar' ? { ok: true, cancelado: '9001' } : OK));
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    c.w.CSI_MARCACAO.acompanhar(); await espera(80);
    assert.match(c.texto(), /Marcado/); assert.match(c.texto(), /Remarcar/); assert.match(c.texto(), /Cancelar/); assert.ok(!/\[Teste\]/.test(c.texto()));
    c.w.confirm = () => true;
    [...c.w.document.querySelectorAll('#marc button')].find((b) => b.textContent === 'Cancelar').click(); await espera(150);
    assert.ok(c.chamadas.some((x) => x[0] === 'pre-marcacao-klingo' && x[1].acao === 'cancelar')); assert.match(c.texto(), /Cancelado/);
  });
  await t('Acompanhar: cancelamento recusado (menos de 24 h) avisa e NÃO cancela', async () => {
    const c = await cenario(REAL, (b) => (b.acao === 'cancelar' ? { ok: false, motivo: 'prazo_cancelamento', mensagem: 'Faltam menos horas do que o prazo. Ligue para a clínica.' } : OK));
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    c.w.CSI_MARCACAO.acompanhar(); await espera(80); let aviso = ''; c.w.confirm = () => true; c.w.alert = (m) => { aviso = m; };
    [...c.w.document.querySelectorAll('#marc button')].find((b) => b.textContent === 'Cancelar').click(); await espera(150);
    assert.match(aviso, /Ligue para a clínica/); assert.equal(JSON.parse(c.w.localStorage.getItem('teste_marc_solicitacoes_v1'))[0].status, 'marcado');
  });

  await t('paciente novo: pergunta sexo e mãe UMA vez, salva e marca; mostra o aviso de primeira vez', async () => {
    let salvo = false;
    const c = await cenario(REAL, (b) => (b.acao === 'salvar_dados' ? (salvo = true, { ok: true }) : salvo ? { ...OK, primeira_vez: true } : { ok: false, motivo: 'precisa_dados_cadastro', mensagem: 'Para criar o cadastro...', faltam: ['sexo', 'mae'] }));
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /Primeira vez na clínica/); assert.match(c.texto(), /Sexo de Ana Souza/); assert.match(c.texto(), /Nome da mãe/);
    assert.equal(c.chamadas.filter((x) => x[0] === 'pre-marcacao-klingo').length, 1, 'só tentou marcar uma vez');
    c.w.document.getElementById('marcSalvarDados').click(); await espera(60); assert.match(c.texto(), /Escolha o sexo para continuar/);
    [...c.w.document.querySelectorAll('#marc button')].find((b) => b.textContent.includes('Feminino')).click(); await espera(30);
    c.w.document.getElementById('marcMae').value = 'Maria Souza Lima';
    c.w.document.getElementById('marcSalvarDados').click(); await espera(300);
    const sd = c.chamadas.find((x) => x[1] && x[1].acao === 'salvar_dados')[1];
    assert.deepEqual({ ...sd }, { acao: 'salvar_dados', token: 'aparelho-secreto-123', pessoa: 'filho-uuid-1', sexo: 'F', mae: 'Maria Souza Lima' });
    assert.equal(c.chamadas.filter((x) => x[1] && x[1].acao === 'marcar').length, 2, 'depois de salvar, marca de novo');
    assert.match(c.texto(), /MARCAÇÃO confirmada/); assert.match(c.texto(), /Primeira vez na clínica: criamos o seu pré-cadastro/); assert.match(c.texto(), /documento com foto/);
  });
  await t('paciente novo: nome da mãe recusado pelo servidor -> avisa na própria tela, sem marcar', async () => {
    const c = await cenario(REAL, (b) => (b.acao === 'salvar_dados' ? { ok: false, motivo: 'dados_invalidos', campo: 'mae', mensagem: 'Dados inválidos.' } : { ok: false, motivo: 'precisa_dados_cadastro', mensagem: 'x' }));
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    [...c.w.document.querySelectorAll('#marc button')].find((b) => b.textContent.includes('Masculino')).click(); await espera(30);
    c.w.document.getElementById('marcMae').value = '<b>'; c.w.document.getElementById('marcSalvarDados').click(); await espera(200);
    assert.match(c.texto(), /Confira o nome da mãe/); assert.equal(c.chamadas.filter((x) => x[1] && x[1].acao === 'marcar').length, 1);
  });
  await t('criança sem CPF próprio (usa o do responsável) -> pré-marcação com a explicação', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'sem_cpf_proprio', mensagem: 'A criança usa o CPF do responsável. A equipe faz o cadastro dela na clínica.' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /Atualize o cadastro para marcar direto/); assert.match(c.texto(), /usa o CPF do responsável/);   // primeiro pede para atualizar
    c.w.document.getElementById('marcSeguirPre').click(); await espera(60);
    assert.match(c.texto(), /Quer deixar uma pré-marcação\?/); assert.match(c.texto(), /O que falta você informar:\s*CPF próprio de Ana Souza/); assert.match(c.texto(), /Ana Souza usa o CPF do responsável/);   // e, se a pessoa preferir, segue como pré-marcação: com o que falta e a explicação
  });
  await t('quem já é cadastrado não vê o aviso de primeira vez', async () => {
    const c = await cenario(REAL, OK); c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /MARCAÇÃO confirmada/); assert.ok(!/Primeira vez na clínica/.test(c.texto()));
  });

  await t('CPF repetido: pede para atualizar o cadastro, avisa que sem isso vira pré-marcação e leva ao cadastro', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'cpf_repetido', mensagem: 'O CPF cadastrado aparece em mais de um cadastro.', com: 'Alisson' });
    let destino = ''; c.w.CSI_NAV = (u) => { destino = u; };
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    const x = c.texto(); assert.match(x, /Atualize o cadastro para marcar direto/); assert.match(x, /também está cadastrado para Alisson/); assert.match(x, /Cada pessoa precisa do próprio CPF/);
    assert.match(x, /Sem atualizar, o seu pedido vira pré-marcação/); assert.match(x, /não dá para marcar direto/);
    c.w.document.getElementById('marcAtualizar').click(); assert.equal(destino, 'acesso/?ir=dados');
    assert.ok(c.w.localStorage.getItem('teste_marc_estado_v1'), 'o pedido fica guardado para continuar depois de atualizar');
  });
  await t('CPF repetido: "Seguir como pré-marcação" mostra a pré-marcação com o motivo; "Voltar" volta ao resumo', async () => {
    const c = await cenario(REAL, { ok: false, motivo: 'cpf_repetido', mensagem: 'O CPF cadastrado aparece em mais de um cadastro.', com: 'Alisson' });
    c.w.document.getElementById('marcConfirmar').click(); await espera(150);
    [...c.w.document.querySelectorAll('#marc button')].find((b) => b.textContent === 'Voltar').click(); await espera(60); assert.match(c.texto(), /Confira os dados/);
    c.w.document.getElementById('marcConfirmar').click(); await espera(150); c.w.document.getElementById('marcSeguirPre').click(); await espera(60);
    assert.match(c.texto(), /Quer deixar uma pré-marcação\?/); assert.match(c.texto(), /O que falta você informar:\s*CPF próprio de Ana Souza \(o atual é repetido\)/); assert.match(c.texto(), /também está cadastrado para Alisson/);
  });
  await t('sem CPF / dados que não batem com a clínica: cada um com a sua explicação', async () => {
    for (const [motivo, re] of [['sem_cpf', /Falta o CPF de Ana Souza no cadastro/], ['nao_confere', /não batem com o cadastro da clínica/], ['sem_cpf_proprio', /Ana Souza usa o CPF do responsável/]]) {
      const c = await cenario(REAL, { ok: false, motivo, mensagem: 'x' }); c.w.document.getElementById('marcConfirmar').click(); await espera(150);
      assert.match(c.texto(), /Atualize o cadastro para marcar direto/); assert.match(c.texto(), re);
    }
  });
  console.log(`\n${n} testes de tela passaram`);
  process.exit(process.exitCode || 0);
})().catch((e) => { console.log('ERRO', e.stack); process.exit(1); });
