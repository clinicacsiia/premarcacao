// Pedido que parou por causa do CPF (falta, repetido, não bate): o responsável é AVISADO do que fazer e do prazo, o pedido vira "pendente", e o painel mostra o motivo certo.
// Rodar: npm i --no-save jsdom@24 && node testes/pre-marcacao-cpf.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8'), PAINEL = fs.readFileSync(R + 'painel/painel.js', 'utf8');
const dia = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
const IDENT = { tipo: 'filho', nome: 'Maria Souza', telefone: '(71) 99999-0000', email: 'm@x.com', nomeCrianca: 'Ana Souza', irmaos: [], acesso: { pessoa: 'filho-uuid-1' } };
const CIENCIA = { em: 'x', emTexto: 'x', fuso: '', aparelho: 'x' };
const SLOT = { data: dia, hora: '10:00', unidade: 'Desenvoar', profissional: 'Maria Souza', local: '', profId: '63' };
const ESTADO = (extra = {}) => ({ ident: IDENT, passo: 'resumo', hist: ['pagto'], tipo: 'consulta', procId: 'c-1132', procNome: 'Consulta com pediatra', procTipo: 'consulta', procAtivo: true, medico: '63', medicoNome: 'Maria Souza', preco: null, preparo: '', pagto: 'particular', convId: '', convNome: '', plano: '', planoId: '', cart: { anexada: false, semAgora: false, foto: '' }, slot: SLOT, semHorario: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null }, regras: true, retorno: false, remarcando: '', ...extra });
const REAL = { teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 };
const OK = { ok: true, voucher: '9001', data: dia, hora: '10:00', profissional: 'MARIA SOUZA', unidade: 'DESENVOAR' };
const SEM_CPF = { ok: false, motivo: 'sem_cpf', mensagem: 'Falta o CPF no seu cadastro.' };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function cenario({ resposta = SEM_CPF, estado = {}, solicitacoes, abrir = true } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window, chamadas = [], navegou = [];
  w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(ESTADO(estado)));
  w.localStorage.setItem('teste_csi_acesso_v2', JSON.stringify({ dev: 'aparelho-secreto-123' }));
  if (solicitacoes) w.localStorage.setItem('teste_marc_solicitacoes_v1', JSON.stringify(solicitacoes));
  w.fetch = async (url, init) => {
    const corpo = init && init.body ? JSON.parse(init.body) : null; chamadas.push([String(url).split('/').pop(), corpo]);
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j(REAL);
    if (/pre-marcacao-klingo/.test(url)) return j(typeof w.RESPOSTA === 'function' ? w.RESPOSTA(corpo) : w.RESPOSTA);
    if (/pre_marcacao_registrar/.test(url)) return j('x');
    if (/pre_marcacao_consultar/.test(url)) return j([]);
    if (/teste-agenda-klingo|agenda/.test(url)) return j({ ok: true, estado: 'com_horarios', consultadoEm: new Date().toISOString(), horarios: [{ data: dia, hora: '10:00', profissional: 'MARIA SOUZA', profissionalId: '63', unidade: 'DESENVOAR' }] });
    return j({});
  };
  w.RESPOSTA = resposta; w.AbortController = AbortController; w.CSI_NAV = (u) => navegou.push(u);
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  if (abrir) { w.CSI_MARCACAO.abrir(IDENT); await espera(100); }
  const doc = w.document;
  return { w, doc, chamadas, navegou, texto: () => doc.getElementById('marc').textContent.replace(/\s+/g, ' '), pop: () => { const e = doc.getElementById('marcRetorno'); return e ? e.textContent.replace(/\s+/g, ' ') : ''; },
    botao: (t) => [...doc.querySelectorAll('#marc button')].find((b) => b.textContent.includes(t)), estado: () => JSON.parse(w.localStorage.getItem('teste_marc_estado_v1')), sols: () => JSON.parse(w.localStorage.getItem('teste_marc_solicitacoes_v1') || '[]') };
}
// Pedido guardado como ficou depois de "Seguir como pré-marcação" (com a pendência de CPF).
const SOLICITACAO = (horas, extra = {}) => ({ protocolo: 'CSI-1', criadoEm: new Date().toISOString(), status: 'aguardando_equipe', tipo: 'pre_marcacao', motivo: 'Falta o CPF no seu cadastro.', remarcacoes: 0, venceEm: new Date(Date.now() + horas * 3600e3).toISOString(), sinc: true, chave: 'c'.repeat(20),
  dados: { paciente: IDENT, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'particular', slot: SLOT, pendencias: ['CPF de Ana Souza no cadastro'], pendIds: ['cpf'],
    estado: ESTADO({ semHorario: 'Falta o CPF no seu cadastro.', cpfPend: { motivo: 'sem_cpf', com: '', rotulo: 'CPF de Ana Souza no cadastro' }, pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA } }) }, ...extra });
// Pedido de ANTES da correção: parou pelo CPF, mas ficou sem pendência ("a equipe confere").
const ANTIGA = (extra = {}) => { const s = SOLICITACAO(10, extra); s.dados.pendencias = []; s.dados.pendIds = []; delete s.dados.estado.cpfPend; return s; };

let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };

(async () => {
  await t('"Seguir como pré-marcação" (sem CPF): a lista "O que falta você informar" diz o CPF e o prazo de 24 h está à vista', async () => {
    const c = await cenario(); c.doc.getElementById('marcConfirmar').click(); await espera(150);
    assert.match(c.texto(), /Atualize o cadastro para marcar direto/); c.doc.getElementById('marcSeguirPre').click(); await espera(100);
    assert.match(c.texto(), /O que falta você informar:\s*CPF de Ana Souza no cadastro/); assert.match(c.texto(), /Você tem 24 horas para resolver o que falta/);
    assert.equal(c.estado().cpfPend.motivo, 'sem_cpf');
  });
  await t('cada problema de CPF tem a sua pendência (falta, repetido, usa o do responsável, não confere)', async () => {
    for (const [motivo, re] of [['sem_cpf', /CPF de Ana Souza no cadastro/], ['cpf_repetido', /CPF próprio de Ana Souza \(o atual é repetido\)/], ['sem_cpf_proprio', /CPF próprio de Ana Souza \(hoje usa o do responsável\)/], ['nao_confere', /CPF e nascimento de Ana Souza \(não batem com a clínica\)/]]) {
      const c = await cenario({ resposta: { ok: false, motivo, mensagem: 'x', com: 'Alisson' } }); c.doc.getElementById('marcConfirmar').click(); await espera(150); c.doc.getElementById('marcSeguirPre').click(); await espera(100);
      assert.match(c.texto(), re, motivo); assert.ok(c.estado().cpfPend.rotulo.length <= 120);
    }
  });
  await t('depois de enviar: a tela final diz que falta o CPF, o prazo e leva a "Meus dados"; o pedido vai à equipe com a pendência', async () => {
    const c = await cenario({ estado: { semHorario: 'Falta o CPF no seu cadastro.', cpfPend: { motivo: 'sem_cpf', com: '', rotulo: 'CPF de Ana Souza no cadastro' }, pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA } } });
    c.doc.getElementById('marcConfirmar').click(); await espera(1200);
    const x = c.texto(); assert.match(x, /PRÉ-MARCAÇÃO registrada/); assert.match(x, /volte a este link e complete o que falta/); assert.match(x, /Pendente: falta você completar/);
    assert.match(x, /O que falta você informar:\s*CPF de Ana Souza no cadastro/); assert.match(x, /Você tem até .* para confirmar o que falta/); assert.match(x, /Para confirmar, acerte o CPF/); assert.doesNotMatch(x, /A equipe vai conferir o seu pedido e falar com você/);
    assert.match(c.navegou[0], /^https:\/\/wa\.me\//, 'o WhatsApp abriu na mesma página ao confirmar'); c.doc.getElementById('marcCpfFimBt').click(); assert.deepEqual(c.navegou.slice(1), ['acesso/?ir=dados']);
    const reg = c.chamadas.filter((k) => k[0] === 'pre_marcacao_registrar').pop()[1].p; assert.deepEqual(reg.dados.pendencias, ['CPF de Ana Souza no cadastro']); assert.deepEqual(reg.dados.pendIds, ['cpf']); assert.equal(reg.motivo, 'Falta o CPF no seu cadastro.'); assert.equal(reg.dados.estado, undefined);
  });
  await t('Suas solicitações: aparece "Pendente · você precisa completar", "Falta você informar: CPF…" e o botão Completar agora', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.match(c.texto(), /Pendente · você precisa completar/); assert.match(c.texto(), /Falta você informar: CPF de Ana Souza no cadastro/); assert.ok(c.botao('Completar agora'));
    assert.equal(c.doc.getElementById('marcAcompEntrada').querySelector('.marc-bola').textContent, '1');
  });
  await t('ao voltar ao link: pop-up com o CPF e as horas que restam; "Completar agora" leva a acertar o cadastro', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(5.3)], abrir: false }); c.w.CSI_MARCACAO.avisarRetorno(); await espera(60);
    assert.match(c.pop(), /Você tem uma pré-marcação pendente/); assert.match(c.pop(), /CPF de Ana Souza no cadastro/); assert.match(c.pop(), /Faltam 5 h \d+ min/);
    c.doc.getElementById('marcRetornoCompletar').click(); await espera(250);
    assert.match(c.texto(), /Acerte o CPF para confirmar/); assert.match(c.texto(), /Falta o CPF de Ana Souza no cadastro/); assert.match(c.texto(), /Meus dados/);
    c.doc.getElementById('marcAtualizar').click(); assert.deepEqual(c.navegou, ['acesso/?ir=dados']); assert.ok(c.estado().completando, 'guarda o pedido para continuar ao voltar');
  });
  await t('CPF acertado: "Já atualizei" reabre o pedido, confere o horário de novo e marca de verdade com o MESMO protocolo', async () => {
    const c = await cenario({ resposta: OK, solicitacoes: [SOLICITACAO(5)], abrir: false });
    c.w.CSI_MARCACAO.acompanhar(); await espera(100); c.botao('Completar agora').click(); await espera(200);
    c.doc.getElementById('marcCpfJaAtualizei').click(); await espera(300);
    assert.equal(c.estado().cpfPend, null, 'a pendência de CPF saiu'); assert.equal(c.estado().semHorario, '');
    assert.match(c.texto(), /Escolha o dia e o horário|continua disponível|10:00|Consultando/);
  });
  await t('"Agora não" na tela do CPF volta para Suas solicitações e o pedido continua pendente', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(5)], abrir: false });
    c.w.CSI_MARCACAO.acompanhar(); await espera(100); c.botao('Completar agora').click(); await espera(200); c.doc.getElementById('marcCpfAgoraNao').click(); await espera(150);
    assert.match(c.texto(), /Suas solicitações/); assert.match(c.texto(), /Pendente · você precisa completar/); assert.equal(c.sols()[0].dados.pendIds[0], 'cpf');
  });
  await t('se o CPF continua errado ao tentar marcar de novo (completando): volta à tela de atualizar e o pedido segue pendente', async () => {
    const c = await cenario({ resposta: SEM_CPF, estado: { completando: 'CSI-1', retorno: true, passo: 'resumo', regras: true }, solicitacoes: [SOLICITACAO(5)] });
    c.doc.getElementById('marcConfirmar').click(); await espera(200);
    assert.match(c.texto(), /Atualize o cadastro para marcar direto/); assert.match(c.texto(), /Falta o CPF de Ana Souza no cadastro/);
    assert.equal(c.sols()[0].status, 'aguardando_equipe');
  });
  await t('pedido ANTIGO (parou pelo CPF antes da correção): ao abrir o link ganha a pendência, avisa o responsável e reenvia à equipe', async () => {
    const c = await cenario({ solicitacoes: [ANTIGA()], abrir: false }); await espera(100);
    const s = c.sols()[0]; assert.deepEqual(s.dados.pendencias, ['CPF de Ana Souza no cadastro']); assert.deepEqual(s.dados.pendIds, ['cpf']); assert.equal(s.dados.estado.cpfPend.motivo, 'sem_cpf');
    c.w.CSI_MARCACAO.avisarRetorno(); await espera(60); assert.match(c.pop(), /CPF de Ana Souza no cadastro/);
    await espera(300); const reg = c.chamadas.filter((k) => k[0] === 'pre_marcacao_registrar').pop(); assert.ok(reg, 'reenviado à equipe'); assert.deepEqual(reg[1].p.dados.pendencias, ['CPF de Ana Souza no cadastro']);
  });
  await t('pedido antigo NÃO é mexido quando: a equipe já pegou, o prazo passou, não é de CPF ou já tem pendência', async () => {
    for (const s of [ANTIGA({ equipe: true }), ANTIGA({ venceEm: new Date(Date.now() - 3600e3).toISOString() }), ANTIGA({ motivo: 'Convênio: a equipe confere' }), SOLICITACAO(5)]) {
      const antes = JSON.stringify(s.dados.pendencias), c = await cenario({ solicitacoes: [s], abrir: false }); await espera(60);
      assert.equal(JSON.stringify(c.sols()[0].dados.pendencias), antes);
    }
  });

  /* ---------- painel da equipe: motivo específico e mensagem pronta ---------- */
  const painel = () => {   // só as funções puras do painel (sem montar a tela)
    const m = PAINEL.match(/const MOTIVOS_EQUIPE = \[[\s\S]*?const cpfDoMotivo = \(r\) => \{[\s\S]*?\n  \};/); assert.ok(m, 'trecho do painel encontrado');
    return new Function('primeiro', m[0] + '\nreturn { motivoEquipe, cpfDoMotivo };')((s) => String(s || '').trim().split(/\s+/)[0] || '');
  };
  await t('painel: o motivo mostra qual é o problema de CPF e o que fazer (não mais um rótulo só)', async () => {
    const { motivoEquipe } = painel(), f = { tipo_ident: 'filho' }, a = { tipo_ident: 'proprio' };
    assert.match(motivoEquipe('Falta o CPF no seu cadastro.', f), /Falta o CPF da criança no cadastro: pedir ao responsável/); assert.match(motivoEquipe('Falta o CPF no seu cadastro.', a), /Falta o CPF no cadastro: pedir ao paciente/);
    assert.match(motivoEquipe('O CPF cadastrado aparece em mais de um cadastro. Cada pessoa precisa do próprio CPF.', f), /CPF repetido no cadastro/);
    assert.match(motivoEquipe('A criança usa o CPF do responsável. A equipe faz o cadastro dela na clínica.', f), /A criança usa o CPF do responsável: pedir o CPF próprio/);
    assert.match(motivoEquipe('Os dados do cadastro (CPF e data de nascimento) não batem com o cadastro da clínica.', f), /CPF ou nascimento não batem/);
    assert.equal(motivoEquipe('Convênio ou plano indisponível', f), 'Convênio/plano: a equipe confere'); assert.equal(motivoEquipe('algum erro de CPF novo', f), 'Problema com o CPF no cadastro: a equipe confere');
  });
  await t('painel: mesmo em pedido antigo (sem pendências) o item de CPF sai do motivo', async () => {
    const { cpfDoMotivo } = painel();
    assert.equal(cpfDoMotivo({ motivo: 'Falta o CPF no seu cadastro.', tipo_ident: 'filho', nome_paciente: 'Joao Lucca Cavalcanti' }), 'CPF de Joao');
    assert.equal(cpfDoMotivo({ motivo: 'Falta o CPF no seu cadastro.', tipo_ident: 'proprio', nome_paciente: 'Ana' }), 'Seu CPF'); assert.equal(cpfDoMotivo({ motivo: 'Convênio: a equipe confere' }), '');
  });
  console.log(`\n${n} testes de CPF passaram`);
  process.exit(process.exitCode || 0);
})().catch((e) => { console.log('ERRO', e.stack); process.exit(1); });
