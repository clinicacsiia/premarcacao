// Pré-marcação: quem completa é o PACIENTE (volta ao link em até 24 h); plano de saúde → produto; aviso fixo; pop-up ao voltar; dia e horário sem duplicação.
// Rodar: npm i --no-save jsdom@24 && node testes/pre-marcacao-prazo.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const IDENT = { tipo: 'adulto', nome: 'Alisson Cruz', telefone: '(71) 99264-1845', email: 'a@x.com', irmaos: [], acesso: null };
const CIENCIA = { em: 'x', emTexto: 'x', fuso: '', aparelho: 'x' };
const ESTADO = (extra = {}) => ({ ident: IDENT, passo: 'pagto', hist: [], tipo: 'consulta', procId: 'c-1132', procNome: 'Consulta com pediatra', procTipo: 'consulta', procAtivo: true, medico: 'qualquer', medicoNome: 'Tanto faz', preco: null, preparo: '', pagto: '', convId: '', convNome: '', plano: '', planoId: '', cart: { anexada: false, semAgora: false, foto: '' }, slot: null, semHorario: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null }, regras: false, retorno: false, remarcando: '', ...extra });
const diaFuturo = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const HORARIOS = [2, 3, 5, 9].flatMap((n) => [['08:00', 'ANA LIMA', 1], ['14:00', 'BRUNO REIS', 2]].map(([hora, p, id]) => ({ data: diaFuturo(n), hora, profissional: p, profissionalId: id, unidade: 'DESENVOAR' })));
const PRE_CONV = { pagto: 'convenio', convId: 'AMIL', convNome: 'Amil', plano: 'nao_sei' };
// pedido pendente (falta o produto): venceEm = daqui a `horas` horas (negativo = já venceu)
const SOLICITACAO = (horas, extra = {}) => ({ protocolo: 'TESTE-1', criadoEm: new Date().toISOString(), status: 'aguardando_equipe', tipo: 'pre_marcacao', motivo: 'Falta informar o produto do plano.', remarcacoes: 0, venceEm: new Date(Date.now() + horas * 3600e3).toISOString(),
  dados: { paciente: IDENT, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'convenio', convenio: 'Amil', convId: 'AMIL', plano: 'nao_sei', planoId: '', pendencias: ['Produto do plano', 'Médico(a) e horário'], pendIds: ['plano', 'medico_horario'],
    estado: ESTADO({ passo: 'resumo', ...PRE_CONV, pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA }, regras: true }) }, ...extra });

async function cenario({ estado, solicitacoes, abrir = true } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window;
  if (estado) w.localStorage.setItem('teste_marc_estado_v1', JSON.stringify(ESTADO(estado)));
  if (solicitacoes) w.localStorage.setItem('teste_marc_solicitacoes_v1', JSON.stringify(solicitacoes));
  w.fetch = async (url) => {
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_modo/.test(url)) return j({ teste: true });
    if (/teste-opcoes-klingo/.test(url)) return j({ ok: true, convenios: ['AMIL'], consultasNaApi: [1132] });
    if (/teste-agenda-klingo/.test(url)) return j({ ok: true, estado: 'com_horarios', consultadoEm: new Date().toISOString(), horarios: HORARIOS });
    if (/teste-planos-klingo/.test(url)) return j({ ok: true, total: 2, itens: [{ valor: 'AMIL#1', rotulo: 'Amil 400' }, { valor: 'AMIL#2', rotulo: 'Amil 500' }] });
    if (/consulta_medicos/.test(url)) return j([]);
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  if (abrir) { w.CSI_MARCACAO.abrir(IDENT); await espera(150); }
  const doc = w.document;
  return { w, doc, texto: () => doc.getElementById('marc').textContent.replace(/\s+/g, ' '), aviso: () => { const e = doc.getElementById('marcAvisoPrazo'); return e.hidden ? '' : e.textContent.replace(/\s+/g, ' '); },
    pop: () => { const e = doc.getElementById('marcRetorno'); return e ? e.textContent.replace(/\s+/g, ' ') : ''; },
    botao: (t) => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes(t)), estado: () => JSON.parse(w.localStorage.getItem('teste_marc_estado_v1')) };
}
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };

(async () => {
  await t('no início (pagamento) o aviso de 24 horas NÃO aparece', async () => {
    const c = await cenario({ estado: {} });
    assert.equal(c.aviso(), '');
  });
  await t('nas etapas de convênio/produto/carteirinha/consulta o aviso também não aparece', async () => {
    for (const passo of ['conv', 'plano', 'cart', 'proc']) { const c = await cenario({ estado: { passo, pagto: 'convenio' } }); assert.equal(c.aviso(), '', passo); }
  });
  await t('escolheu convênio e ainda está escolhendo o plano (carteirinha ainda não enviada): o aviso NÃO aparece', async () => {
    const c = await cenario({ estado: { passo: 'conv', pagto: 'convenio' } });
    assert.equal(c.aviso(), '');
  });
  await t('numa venda completa (horário), o aviso de pendência não aparece', async () => {
    const c = await cenario({ estado: { passo: 'horario', pagto: 'particular' } }); await espera(250);
    assert.equal(c.aviso(), '');
  });
  await t('pré-marcação: aviso fixo + "não garante o horário" + a lista é do que FALTA O PACIENTE informar (nada de "a equipe vai confirmar")', async () => {
    const c = await cenario({ estado: { passo: 'pre', ...PRE_CONV } });
    assert.match(c.aviso(), /Você tem 24 horas para resolver o que falta/); assert.match(c.aviso(), /resolver sozinho.*a consulta é marcada.*envie a mensagem pelo WhatsApp para a equipe poder ajudar/); assert.match(c.texto(), /não garante o horário/);
    assert.match(c.texto(), /O que falta você informar:\s*Produto do plano/); assert.doesNotMatch(c.texto(), /A equipe (precisa|vai) confirmar/);
  });
  await t('pop-up de ciência: "não garante" primeiro, 24 horas, voltar ao link, prazo => cancelada; sem "a equipe vai confirmar"', async () => {
    const c = await cenario({ estado: { passo: 'pre', ...PRE_CONV } });
    c.botao('Sim, quero a pré-marcação').click(); await espera(80);
    const p = c.doc.getElementById('marcPopTitulo').parentNode.textContent.replace(/\s+/g, ' ');
    assert.ok(p.indexOf('não garante o horário') < p.indexOf('24 horas'), 'o aviso de que não garante vem antes');
    assert.match(p, /pré-marcação/); assert.match(p, /até 24 horas/); assert.match(p, /cancelada/); assert.match(p, /resolva o que falta: se resolver sozinho, a consulta é marcada/); assert.match(p, /Abrir WhatsApp para enviar/); assert.match(p, /para a equipe poder ajudar/); assert.match(p, /Produto do plano/);
    assert.doesNotMatch(p, /equipe vai confirmar/);
  });

  await t('nomes: 1º "plano de saúde" (Amil…), depois "produto" (o que está na carteirinha); a palavra "plano" não nomeia mais a 2ª escolha', async () => {
    const a = await cenario({ estado: { passo: 'conv', pagto: 'convenio' } }); await espera(100);
    assert.match(a.texto(), /Qual é o seu plano de saúde\?/); assert.match(a.texto(), /Amil/);
    a.botao('Amil').click(); await espera(60); a.botao('Continuar').click(); await espera(200);
    assert.match(a.texto(), /Qual é o seu produto\?/); assert.match(a.texto(), /Plano: Amil/); assert.match(a.texto(), /Amil 400/); assert.match(a.texto(), /O produto está escrito na carteirinha/);
    assert.doesNotMatch(a.texto(), /Qual é o seu plano\?/); assert.match(a.texto(), /Etapa \d+ de \d+ · Produto/);
    a.botao('Amil 400').click(); await espera(60); a.botao('Continuar').click(); await espera(150);   // na tela seguinte, a escolha aparece no topo
    assert.ok([...a.doc.querySelectorAll('.marc-chip')].some((b) => b.textContent === 'Produto Amil 400'), 'a escolha no topo vira "Produto …"');
  });
  await t('"Não sei" no produto: a pendência se chama "Produto do plano" e o resumo diz plano/produto', async () => {
    const c = await cenario({ estado: { passo: 'resumo', ...PRE_CONV, semHorario: 'x', pre: { aceita: 'sim', periodo: 'tarde', dias: ['sab'], ciencia: CIENCIA }, regras: true } });
    assert.match(c.texto(), /Convênio · plano: Amil · produto: não sei/); assert.match(c.texto(), /Falta você informar: Produto do plano; Médico\(a\) e horário/);
    assert.doesNotMatch(c.texto(), /A equipe vai confirmar/);
  });

  await t('ao voltar ao link com pedido pendente: pop-up com as horas que restam e botão que leva direto ao que falta', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(5.3)], abrir: false });
    c.w.CSI_MARCACAO.avisarRetorno(); await espera(60);
    assert.match(c.pop(), /Você tem uma pré-marcação pendente/); assert.match(c.pop(), /Faltam 5 h \d+ min/); assert.match(c.pop(), /Produto do plano/); assert.match(c.pop(), /Consulta com pediatra/);
    c.doc.getElementById('marcRetornoCompletar').click(); await espera(250);
    assert.equal(c.pop(), ''); assert.match(c.texto(), /Qual é o seu produto\?/); assert.match(c.aviso(), /Você ainda tem 5 h \d+ min para confirmar o que falta/);
  });
  await t('"Agora não" fecha e não insiste de novo na mesma visita', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(5)], abrir: false });
    c.w.CSI_MARCACAO.avisarRetorno(); await espera(40); c.doc.getElementById('marcRetornoDepois').click(); await espera(400);
    assert.equal(c.pop(), '');
  });
  await t('o botão da tela inicial mostra quanto falta para completar', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(5)], abrir: false });
    const b = c.doc.getElementById('marcAcompEntrada');   // o botão agora mostra a bola de pendência; o tempo que falta fica na dica (title)
    assert.match(b.title, /Pré-marcação pendente: faltam 4 h|Pré-marcação pendente: faltam 5 h/); assert.equal(b.querySelector('.marc-bola').textContent, '1');
  });
  await t('prazo vencido: avisa UMA vez que o pedido expirou/foi cancelado e que é preciso fazer uma nova', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(-1)], abrir: false });
    c.w.CSI_MARCACAO.avisarRetorno(); await espera(60);
    assert.match(c.pop(), /Sua pré-marcação expirou/); assert.match(c.pop(), /foi cancelado/); assert.match(c.pop(), /nova pré-marcação/); assert.ok(!c.doc.getElementById('marcRetornoCompletar'), 'não oferece completar um pedido vencido');
    c.doc.getElementById('marcRetornoNova').click(); await espera(400);
    assert.equal(c.pop(), ''); c.w.CSI_MARCACAO.avisarRetorno(); await espera(60); assert.equal(c.pop(), '', 'só avisa uma vez');
  });
  await t('Suas solicitações: vencida aparece como cancelada, sem "Completar agora", com "Fazer uma nova pré-marcação" e "Apagar da lista"', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(-1)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.match(c.texto(), /Cancelada · prazo encerrado/); assert.match(c.texto(), /esta pré-marcação foi cancelada\. Para marcar, faça uma nova/);
    assert.ok(!c.botao('Completar agora')); assert.ok(c.botao('Fazer uma nova pré-marcação')); assert.ok(c.botao('Apagar da lista')); assert.ok(!c.botao('Cancelar'));
  });
  await t('Suas solicitações: pendente mostra "Você tem até … para completar" e "Falta você informar"', async () => {
    const c = await cenario({ solicitacoes: [SOLICITACAO(5)] }); c.w.CSI_MARCACAO.acompanhar(); await espera(120);
    assert.match(c.texto(), /Pendente · você precisa completar/); assert.match(c.texto(), /Você tem até .* para completar \(faltam/); assert.match(c.texto(), /Falta você informar: Produto do plano/); assert.ok(c.botao('Completar agora'));
  });
  await t('política de cancelamento: a frase da pré-marcação diz que é preciso voltar ao link e que, vencido o prazo, é cancelada (e acompanha o prazo)', async () => {
    const c = await cenario({ estado: {} });
    assert.match(c.w.CSI_SIM.config().politica.join(' '), /até 24 horas para resolver o que falta.*resolver sozinho.*a consulta é marcada.*Abrir WhatsApp para enviar.*equipe poder ajudar.*cancelada/);
    c.w.CSI_SIM.configSalvar({ prazo_pre_horas: 12 }); assert.match(c.w.CSI_SIM.config().politica.join(' '), /até 12 horas/);
  });

  await t('condições: marcação direta não vê a regra da pré-marcação; pré-marcação com pendência vê "volte ao link"; sem pendência vê "envie a mensagem no WhatsApp"', async () => {
    const slot = { data: diaFuturo(3), hora: '08:00', profissional: 'ANA LIMA', unidade: 'DESENVOAR', profId: 1 };
    let c = await cenario({ estado: { passo: 'regras', pagto: 'particular', slot } });
    assert.match(c.texto(), /Cancelamento e remarcação/); assert.match(c.texto(), /sem custo até 24 horas antes/); assert.match(c.texto(), /remarcada até 2 vezes/);
    assert.doesNotMatch(c.texto(), /pré-marcação não garante/, 'quem marcou direto não vê a regra da pré-marcação');
    c = await cenario({ estado: { passo: 'regras', ...PRE_CONV, pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA } } });
    assert.match(c.texto(), /A pré-marcação não garante o horário\. Você tem até 24 horas para resolver o que falta/);
    c = await cenario({ estado: { passo: 'regras', procAtivo: false, pagto: 'particular', pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA } } });
    assert.match(c.texto(), /Para a equipe poder ajudar, envie a mensagem no WhatsApp em até 24 horas/); assert.doesNotMatch(c.texto(), /resolver o que falta/);
  });
  await t('textos da pré-marcação seguem o fluxo do WhatsApp: pop-up cita o botão do resumo; sem "a equipe chama você"', async () => {
    const c = await cenario({ estado: { passo: 'pre', ...PRE_CONV, plano: 'nao_sei', pre: { aceita: '', periodo: '', dias: [], ciencia: null } } });
    assert.doesNotMatch(c.texto(), /chama você|falar com você/);
    const r = await cenario({ estado: { passo: 'resumo', procAtivo: false, pagto: 'particular', pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA } } });
    assert.match(r.texto(), /Abrir WhatsApp para enviar/); assert.doesNotMatch(r.texto(), /chama você|falar com você/);
    assert.match(r.aviso(), /Envie a mensagem pelo WhatsApp em até 24 horas para a equipe poder ajudar/);
  });

  await t('dia e horário: sem botão "dia mais próximo"; passos "1. Escolha o dia" e "2. Escolha o horário"; filtros com rótulo', async () => {
    const c = await cenario({ estado: { passo: 'horario', pagto: 'particular' } }); await espera(250);
    assert.doesNotMatch(c.texto(), /dia mais próximo/); assert.match(c.texto(), /1\. Escolha o dia/); assert.match(c.texto(), /2\. Escolha o horário/);
    assert.match(c.texto(), /Período\s*Manhã\s*Tarde\s*Dia da semana/);
    assert.equal(c.doc.querySelectorAll('#marcDiaSel').length, 1, 'o dia aparece uma vez só, como título dos horários');
    c.doc.querySelector('.marc-hora').click(); await espera(30);
    assert.match(c.doc.querySelector('.marc-hora[aria-checked="true"]').textContent, /^✓ \d\d:\d\d/);
  });
  await t('preferência: período e dias são os filtros do calendário (um só lugar, sem o bloco repetido embaixo) e ficam guardados', async () => {
    const c = await cenario({ estado: { passo: 'prefer', ...PRE_CONV, plano: 'Amil 400', planoId: 'AMIL#1', pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA } } }); await espera(350);
    assert.doesNotMatch(c.texto(), /Dias da semana \(opcional\)/); assert.doesNotMatch(c.texto(), /Ou, se preferir, diga só o melhor período/);
    assert.equal((c.texto().match(/Dia da semana/g) || []).length, 1); assert.match(c.texto(), /Tanto faz/);
    c.botao('Tarde').click(); await espera(30);
    assert.equal(c.estado().pre.periodo, 'tarde'); assert.ok(c.doc.querySelectorAll('.marc-hora').length > 0 && [...c.doc.querySelectorAll('.marc-hora')].every((b) => /^1[2-9]:/.test(b.textContent)), 'o filtro também vale para o calendário');
    c.botao('Continuar').click(); await espera(100);
    assert.doesNotMatch(c.doc.getElementById('marcErro').textContent, /Escolha/, 'só o período já basta para seguir');
  });
  await t('preferência sem o produto do plano: nenhum horário (nem o do Particular), só período e dias', async () => {
    const c = await cenario({ estado: { passo: 'prefer', ...PRE_CONV, slot: { data: diaFuturo(3), hora: '08:00', unidade: 'Desenvoar', profissional: 'Ana Lima', local: '', profId: '1' }, pre: { aceita: 'sim', periodo: '', dias: [], ciencia: CIENCIA } } }); await espera(350);
    assert.equal(c.doc.querySelectorAll('.marc-hora').length, 0); assert.match(c.texto(), /Os horários aparecem quando você informar o plano de saúde e o produto/);
    assert.match(c.texto(), /Melhor período/); assert.equal(c.estado().slot, null);
  });
  await t('dia e hora escritos do mesmo jeito: "… às 08:00"', async () => {
    const dia = diaFuturo(2);
    const c = await cenario({ estado: { passo: 'resumo', pagto: 'particular', slot: { data: dia, hora: '08:00', unidade: 'Desenvoar', profissional: 'Ana Lima', local: '', profId: '1' }, regras: true } });
    assert.match(c.texto(), / às 08:00/); assert.doesNotMatch(c.texto(), /, 08:00/);
  });
  console.log(`\n${n} testes ok`);
  process.exit(process.exitCode || 0);
})();
