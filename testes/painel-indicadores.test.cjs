// Aba "Indicadores" do painel: números, filtros e carregamento (respostas inventadas; sem rede).
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js[^"]*"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
const hojeBA = new Date().toLocaleString('sv-SE', { timeZone: 'America/Bahia' }).slice(0, 10), somaDias = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const iso = (diasAtras, h = 15) => `${somaDias(hojeBA, -diasAtras)}T${String(h).padStart(2, '0')}:00:00.000Z`;   // 15 h UTC = 12 h na Bahia, no mesmo dia
const base = { origem: 'piloto', fila: 'novo', tipo_ident: 'proprio', responsavel: '', email: '', pagamento: 'particular', convenio: '', plano: '', horario_local: '', periodo: '', dias: [], pendencias: [], motivo: '', carteirinha: false, obs: '', atendido_em: null, agendado_em: null, historico: [], proc_id: 'c-1132', pagador: 'Particular', telefone: '71999990000', horario_data: null, horario_hora: '', medico: '', klingo: null, vence_em: null };
const L = (o) => ({ ...base, criado_em: iso(0), atualizado_em: iso(0), nome_paciente: 'Fulano', consulta: 'Consulta com pediatra', ...o });
const LINHAS = [
  L({ id: '1', protocolo: 'P1', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', medico: 'MARIA SOUZA', criado_em: iso(0), horario_data: somaDias(hojeBA, 1), horario_hora: '10:00' }),
  L({ id: '2', protocolo: 'P2', tipo: 'pre_marcacao', situacao: 'marcado', fila: 'resolvido', agendado_em: iso(1), criado_em: iso(2), atendido_em: new Date(Date.parse(iso(2)) + 3600e3).toISOString(), pagador: 'Amil', medico: 'MARIA SOUZA' }),
  L({ id: '3', protocolo: 'P3', tipo: 'pre_marcacao', situacao: 'aguardando_equipe', fila: 'novo', criado_em: iso(1), vence_em: new Date(Date.now() + 5 * 3600e3).toISOString(), pagador: 'Amil' }),
  L({ id: '4', protocolo: 'P4', tipo: 'pre_marcacao', situacao: 'vencido', fila: 'descartado', criado_em: iso(3), consulta: 'Consulta com neuropediatra' }),
  L({ id: '5', protocolo: 'P5', tipo: 'marcacao', situacao: 'cancelado', fila: 'descartado', criado_em: iso(5) }),
  L({ id: '6', protocolo: 'P6', tipo: 'contato_whatsapp', situacao: 'aviso_equipe', fila: 'resolvido', criado_em: iso(4), atendido_em: new Date(Date.parse(iso(4)) + 3 * 3600e3).toISOString() }),
  L({ id: '7', protocolo: 'P7', tipo: 'pre_marcacao', situacao: 'cancelado', fila: 'novo', origem: 'teste', criado_em: iso(1) }),
  L({ id: '8', protocolo: 'P8', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', criado_em: iso(40) }),   // fora dos 30 dias, dentro dos 30 anteriores
];
async function cenario(linhas = LINHAS, falha) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
  const w = dom.window, log = { listar: [] };
  w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt', refresh: 'r', exp: Date.now() + 3600e3, email: 'eq@x.com' }));
  w.fetch = async (url, init) => {
    const u = String(url), corpo = init && init.body ? JSON.parse(init.body) : null, j = (d, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(d), json: async () => d });
    if (/rpc\/pre_marcacao_modo/.test(u)) return j({ teste: true, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 });
    if (/rpc\/pre_marcacao_listar/.test(u)) { log.listar.push(corpo.p.dias); if (falha && log.listar.length > 1) return j({ message: 'x' }, false, 500); return j(linhas.filter((r) => Date.parse(r.criado_em) > Date.now() - corpo.p.dias * 864e5 || r.fila === 'novo')); }
    return j({});
  };
  w.scrollTo = () => {}; w.eval(JS); await new Promise((r) => setTimeout(r, 100));
  return { w, log, doc: w.document, txt: (s) => w.document.querySelector(s).textContent.replace(/\s+/g, ' ') };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const clicar = async (c, sel, t) => { [...c.doc.querySelectorAll(sel)].find((b) => b.textContent.trim() === t).click(); await espera(60); };
const abrirInd = async (c) => { c.doc.getElementById('btIndic').click(); await espera(60); }, abrirPed = abrirInd;   // o mesmo botão do topo alterna as duas telas
const kpi = (c, rot) => { const k = [...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === rot); return k && k.querySelector('b').textContent; };
// "Escolher datas": preenche início e fim (os campos são refeitos a cada mudança, por isso a leitura de novo)
const datas = async (c, de, ate) => { await clicar(c, '.chip', 'Escolher datas'); for (const [id, v] of [['indDe', de], ['indAte', ate]]) { const i = c.doc.getElementById(id); i.value = v; i.dispatchEvent(new c.w.Event('change', { bubbles: true })); await espera(60); } };
const ult30 = (c) => datas(c, somaDias(hojeBA, -29), hojeBA);
const dowBA = new Date(hojeBA + 'T12:00:00Z').getUTCDay(), sabado = somaDias(hojeBA, -((dowBA + 1) % 7)), domingoFds = somaDias(sabado, 1) > hojeBA ? hojeBA : somaDias(sabado, 1);
const reaisEntre = (a, b) => LINHAS.filter((r) => r.origem !== 'teste' && r.criado_em.slice(0, 10) >= a && r.criado_em.slice(0, 10) <= b).length;
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('painel abre em Pedidos; Indicadores só aparece ao clicar na aba', async () => {
    const c = await cenario(); assert.equal(c.doc.getElementById('indicadores').hidden, true); assert.equal(c.doc.getElementById('paginaPedidos').hidden, false);
    assert.equal(c.doc.getElementById('visoes'), null, 'sem a faixa de abas: só o botão do topo'); assert.equal(c.doc.querySelector('.vaba'), null);
    await abrirInd(c); assert.equal(c.doc.getElementById('indicadores').hidden, false); assert.equal(c.doc.getElementById('paginaPedidos').hidden, true);
  });
  await t('botão "Indicadores" no topo abre o painel e vira "Pedidos" para voltar', async () => {
    const c = await cenario(); const b = c.doc.getElementById('btIndic'); assert.match(b.textContent, /Indicadores/); assert.equal(b.closest('header').className, 'topo');
    b.click(); await espera(60); assert.equal(c.doc.getElementById('indicadores').hidden, false); assert.match(b.textContent, /Pedidos/); assert.ok(c.doc.querySelector('.kpis'));
    b.click(); await espera(30); assert.equal(c.doc.getElementById('paginaPedidos').hidden, false); assert.match(b.textContent, /Indicadores/);
  });
  await t('datas dos últimos 30 dias: conta pedidos reais, marcações, conversão, cancelados e vencidos', async () => {
    const c = await cenario(); await abrirInd(c); await ult30(c);
    assert.equal(kpi(c, 'Pedidos recebidos'), '6');            // P8 (40 dias atrás) e o pedido de teste (P7) ficam de fora
    assert.equal(kpi(c, 'Marcadas pelo paciente'), '1');
    assert.equal(kpi(c, 'Agendadas pela equipe'), '1');
    assert.equal(kpi(c, 'Pré-marcações que viraram horário'), '33%');   // 1 de 3 pré-marcações reais
  });
  await t('compara com o período anterior (setas e valor anterior)', async () => {
    const c = await cenario(); await abrirInd(c); await ult30(c);
    const d = (rot) => [...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === rot).querySelector('.delta').textContent;
    assert.match(d('Pedidos recebidos'), /▲ 500% · período anterior: 1/);   // 6 contra 1 (P8)
    assert.ok(c.log.listar.includes(61), 'pede também o período anterior ao banco');
  });
  await t('Ontem e Hoje: filtros de um dia, com comparação parcial para hoje', async () => {
    const c = await cenario(); await abrirInd(c);
    assert.equal(c.doc.querySelector('.chip[aria-pressed="true"]').textContent, 'Hoje', 'abre em Hoje');
    await clicar(c, '.chip', 'Ontem'); assert.equal(kpi(c, 'Pedidos recebidos'), '1'); assert.equal(c.doc.querySelector('.chip[aria-pressed="true"]').textContent, 'Ontem');   // o pedido de teste de ontem não conta
    await clicar(c, '.chip', 'Hoje'); assert.equal(kpi(c, 'Pedidos recebidos'), '1');
    const dl = [...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === 'Pedidos recebidos').querySelector('.delta').textContent;
    assert.equal(dl, 'ontem: 1');   // hoje ainda não acabou: só mostra o número de ontem, sem seta
    assert.match(c.doc.querySelector('.dash .bloco h3').textContent, /Pedidos por dia · 14 dias/);
  });
  await t('o bloco "Agora" (sem atendimento, em contato, vencendo, consultas hoje/amanhã) não existe mais', async () => {
    const c = await cenario(); await abrirInd(c);
    assert.doesNotMatch(c.txt('#indicadores'), /Agora|Sem atendimento|Em contato|Vencendo em 3 h|Consultas hoje|Consultas amanhã/);
    assert.ok([...c.doc.querySelectorAll('#indicadores h3')].some((x) => x.textContent.startsWith('Consultas marcadas')), 'o gráfico dos próximos 7 dias continua');
  });
  await t('médicos escritos de formas diferentes (MAIÚSCULAS, minúsculas, acento) aparecem uma vez só', async () => {
    const m = (id, medico) => L({ id, protocolo: 'M' + id, tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', medico, criado_em: iso(0) });
    const c = await cenario([m('a', 'Alexandre Magno Teixeira Medeiros'), m('b', 'ALEXANDRE MAGNO TEIXEIRA MEDEIROS'), m('c', 'THARIK MORENO BRANDÃO'), m('d', 'Tharik  Moreno Brandao'), m('e', 'MAIANA MARIA LESSA PINTO PITTA')]); await abrirInd(c);
    const bloco = [...c.doc.querySelectorAll('#indicadores h3')].find((x) => x.textContent.startsWith('Médicas')).parentElement.textContent.replace(/\s+/g, ' ');
    assert.match(bloco, /Alexandre Magno Teixeira Medeiros2 · 40%/); assert.doesNotMatch(bloco, /ALEXANDRE/); assert.match(bloco, /Tharik Moreno Brandão2 · 40%/); assert.match(bloco, /Maiana Maria Lessa Pinto Pitta1 · 20%/);
  });
  await t('sem filtro de origem: a tela só tem Período e olha sempre os pedidos reais', async () => {
    const c = await cenario(); await abrirInd(c);
    assert.deepEqual([...c.doc.querySelectorAll('.indic-barra .chip')].map((b) => b.textContent), ['Hoje', 'Ontem', 'Fim de semana', 'Escolher datas']);
    assert.doesNotMatch(c.txt('.indic-barra'), /Pedidos|Reais|Teste|Todos/); assert.equal(c.doc.getElementById('indDe'), null, 'datas só aparecem em "Escolher datas"');
    await ult30(c); assert.equal(kpi(c, 'Pedidos recebidos'), '6');
  });
  await t('Fim de semana: sábado e domingo mais recentes (até hoje), comparados com o anterior', async () => {
    const c = await cenario(); await abrirInd(c); await clicar(c, '.chip', 'Fim de semana');
    assert.equal(c.doc.querySelector('.chip[aria-pressed="true"]').textContent, 'Fim de semana');
    assert.equal(kpi(c, 'Pedidos recebidos'), String(reaisEntre(sabado, domingoFds)));
    assert.match(c.txt('#indicadores'), /sáb, \d\d\/\d\d\/\d{4}/); assert.match(c.txt('#indicadores'), /fim de semana anterior/);
    assert.match(c.doc.querySelector('.dash .bloco h3').textContent, /Pedidos por dia · 14 dias/);
  });
  await t('Escolher datas: início e fim livres; início depois do fim arrasta o fim; mais de 30 dias busca 180 e agrupa por semana', async () => {
    const c = await cenario(); await abrirInd(c); await clicar(c, '.chip', 'Escolher datas');
    const de = () => c.doc.getElementById('indDe'), ate = () => c.doc.getElementById('indAte');
    assert.equal(de().value, somaDias(hojeBA, -6)); assert.equal(ate().value, hojeBA); assert.equal(ate().max, hojeBA); assert.equal(de().min, somaDias(hojeBA, -179));
    assert.equal(kpi(c, 'Pedidos recebidos'), '6'); assert.match(c.doc.querySelector('.dash .bloco h3').textContent, /Pedidos por dia · 7 dias/);   // últimos 7 dias: P1 a P6
    await datas(c, somaDias(hojeBA, -2), somaDias(hojeBA, -1)); assert.equal(kpi(c, 'Pedidos recebidos'), '2');   // antes de ontem (P2) e ontem (P3)
    de().value = hojeBA; de().dispatchEvent(new c.w.Event('change', { bubbles: true })); await espera(60);
    assert.equal(ate().value, hojeBA, 'o fim acompanha o início'); assert.equal(kpi(c, 'Pedidos recebidos'), '1');
    de().value = somaDias(hojeBA, -100); de().dispatchEvent(new c.w.Event('change', { bubbles: true })); await espera(60);
    assert.ok(c.log.listar.includes(180)); assert.equal(kpi(c, 'Pedidos recebidos'), '7');   // agora traz P8
    assert.match(c.doc.querySelector('.dash .bloco h3').textContent, /por semana/); assert.match(c.txt('#indicadores'), /indisponível: passa de 180 dias/);
  });
  await t('painel único: gráficos e rankings na mesma página, com tabela alternativa', async () => {
    const c = await cenario(); await abrirInd(c); await ult30(c);
    const tit = [...c.doc.querySelectorAll('#indicadores h3')].map((x) => x.textContent);
    for (const e of ['Pedidos por dia', 'Consultas marcadas', 'Que horas os pedidos chegam', 'Pedidos por dia da semana', 'Situação dos pedidos', 'Tipos de consulta', 'Convênio', 'Médicas', 'Atendimentos por pessoa', 'Quem será atendido', 'Pendências']) assert.ok(tit.some((x) => x.startsWith(e)), 'falta: ' + e);
    assert.ok(c.doc.querySelectorAll('#indicadores details.tab-det').length >= 4); assert.ok(c.doc.querySelectorAll('#indicadores [data-dica]').length > 20);
    const txt = c.txt('#indicadores');
    assert.match(txt, /Consulta com pediatra5 · 83%/); assert.match(txt, /Amil2 · 33%/); assert.match(txt, /Maria Souza2 · 100%/); assert.match(txt, /Aguardando a equipe/);
  });
  await t('sem pedidos no período: mensagem em vez de números', async () => {
    const c = await cenario([]); await abrirInd(c); assert.match(c.txt('#indicadores'), /Nenhum pedido neste período/);
  });
  await t('falha de rede ao carregar: avisa e deixa tentar de novo', async () => {
    const c = await cenario(LINHAS, true); await abrirInd(c); await espera(60);
    assert.match(c.txt('#indicadores'), /Não foi possível carregar os indicadores/);
  });
  await t('voltar para Pedidos mantém a lista e os filtros de sempre', async () => {
    const c = await cenario(); await abrirInd(c); await abrirPed(c);
    assert.equal(c.doc.getElementById('paginaPedidos').hidden, false); assert.ok(c.doc.querySelectorAll('#lista .item').length > 0);
  });
  await t('1ª consulta com médica de 2 blocos gera 2 vouchers: o indicador soma os vouchers (como o relatório) e a ficha mostra os dois; banco antigo não inventa número', async () => {
    const M = (id, klingo) => L({ id, protocolo: 'V' + id, tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', horario_data: somaDias(hojeBA, 20), horario_hora: '14:30', klingo });
    const novo = [M('a', { voucher: '33412', estado: 'marcado', remarcacoes: 0, voucher2: '33413', hora2: '15:00:00' }), M('b', { voucher: '33420', estado: 'marcado', remarcacoes: 0, voucher2: null, hora2: null })];
    const c = await cenario(novo); await abrirInd(c);
    assert.equal(kpi(c, 'Marcadas pelo paciente'), '2'); assert.match(c.txt('#indicadores'), /3 horários/);
    const antigo = [M('a', { voucher: '33412', estado: 'marcado', remarcacoes: 0 }), M('b', { voucher: '33420', estado: 'marcado', remarcacoes: 0 })];
    const c2 = await cenario(antigo); await abrirInd(c2);
    assert.equal(kpi(c2, 'Marcadas pelo paciente'), '2'); assert.doesNotMatch(c2.txt('#indicadores'), /Direto pelo site · \d+ horários/);
    const c3 = await cenario(novo); [...c3.doc.querySelectorAll('#abas .aba')].find((x) => /^Todas/.test(x.textContent)).click(); await espera(40); c3.doc.querySelector('#lista .item').click(); await espera(60);
    assert.match(c3.txt('#ficha'), /Vouchers 33412 e 33413 \(2 horários seguidos: o 2º às 15:00\)/);
  });
  await t('conexão pendurada: a chamada tem prazo e os indicadores voltam a atualizar sozinhos (antes ficavam congelados)', async () => {
    const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
    const w = dom.window, log = { listar: 0, comSinal: 0 }; let pendurar = true;
    w.setTimeout = (f, ms, ...a) => setTimeout(f, ms >= 25e3 ? 40 : ms, ...a);   // o prazo real é de 25 s: aqui encolhe para 40 ms
    w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt', refresh: 'r', exp: Date.now() + 3600e3, email: 'eq@x.com' }));
    w.fetch = (url, init) => {
      const u = String(url), j = (d) => Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(d), json: async () => d });
      if (/rpc\/pre_marcacao_listar/.test(u)) {
        log.listar++; if (init && init.signal) log.comSinal++;
        if (pendurar) return new Promise((_, rej) => { if (init && init.signal) init.signal.addEventListener('abort', () => rej(new Error('abortado'))); });   // nunca responde, até o prazo estourar
        return j(LINHAS.filter((r) => Date.parse(r.criado_em) > Date.now() - 180 * 864e5));
      }
      return j(/rpc\/pre_marcacao_modo/.test(u) ? { teste: true, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24 } : {});
    };
    w.scrollTo = () => {}; w.eval(JS); await espera(200);   // a 1ª carga pendura e o prazo a derruba
    assert.ok(log.comSinal >= 1, 'a chamada leva um sinal de cancelamento (prazo)');
    pendurar = false;
    w.document.getElementById('btIndic').click(); await espera(150);
    assert.ok(w.document.querySelector('.kpi'), 'os indicadores carregam depois que a chamada pendurada é derrubada');
  });
  await t('"Por que a pré-marcação não virou horário": causa de cada pedido, quem resolve, e como terminaram', async () => {
    const MP = 'Por ser a primeira consulta com esta médica, o seu pedido segue como pré-marcação: com ela, o primeiro agendamento é feito pela equipe, pelo WhatsApp.';
    const P = (id, o) => L({ id, protocolo: 'C' + id, tipo: 'pre_marcacao', fila: 'novo', ...o });
    const linhas = [
      P('c1', { situacao: 'marcado', fila: 'resolvido', agendado_em: iso(0), motivo: MP }), P('c2', { situacao: 'vencido', fila: 'descartado', motivo: MP }), P('c3', { situacao: 'cancelado', motivo: MP }),
      P('c4', { situacao: 'vencido', fila: 'descartado', motivo: 'Falta enviar a foto da carteirinha.', pendencias: ['Foto da carteirinha'] }), P('c5', { situacao: 'aguardando_equipe', motivo: 'Falta enviar a foto da carteirinha.' }),
      P('c6', { situacao: 'marcado', fila: 'resolvido', agendado_em: iso(0), motivo: 'Falta enviar a foto da carteirinha.', pendencias: [] }),
      P('c7', { situacao: 'vencido', fila: 'descartado', motivo: 'Esta consulta só a equipe agenda.', pendencias: ['Médico(a) e horário'] }),
      P('c8', { situacao: 'aguardando_equipe', motivo: 'Falta o CPF no seu cadastro.' }), P('c9', { situacao: 'aguardando_equipe', motivo: 'Os dados do cadastro (CPF e data de nascimento) não batem com o cadastro da clínica.' }),
      P('c10', { situacao: 'aguardando_equipe', motivo: 'Falta informar o produto do plano.' }),
      P('c11', { situacao: 'aguardando_equipe', motivo: 'Você já foi atendido nesta especialidade há pouco tempo, então o seu pedido segue como pré-marcação.' }),
      P('c12', { situacao: 'cancelado', motivo: 'Não há horários livres dentro da regra de antecedência.' }),
      P('c13', { situacao: 'marcado', fila: 'resolvido', agendado_em: iso(0), motivo: 'Não há horário livre nos próximos 45 dias para Particular.' }),
      P('c14', { situacao: 'aguardando_equipe', motivo: '', pendencias: ['Foto da carteirinha'] }),   // sem motivo: lê a pendência
      P('c15', { situacao: 'aguardando_equipe', motivo: '' }),                                         // nada reconhecível
      P('c16', { situacao: 'cancelado', origem: 'teste', motivo: MP }),                                // teste: fora
      L({ id: 'd1', protocolo: 'D1', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', motivo: '' })   // marcação direta não é pré-marcação
    ];
    const c = await cenario(linhas); await abrirInd(c);
    const bloco = [...c.doc.querySelectorAll('.bloco')].find((x) => /Por que a pré-marcação não virou horário/.test(x.querySelector('h3').textContent));
    assert.ok(bloco, 'o bloco aparece nos indicadores');
    const linha = (rot) => [...bloco.querySelectorAll('tbody tr')].find((tr) => tr.children[0].textContent.startsWith(rot));
    const cel = (rot) => [...linha(rot).children].map((td) => td.textContent);
    assert.deepEqual(cel('Primeira consulta'), ['Primeira consulta com médica da lista: a equipe agenda', 'Equipe', '3', '1 (33%)', '2', '1 vencido · 1 cancelado']);
    assert.deepEqual(cel('Falta a foto'), ['Falta a foto da carteirinha', 'Paciente', '4', '1 (25%)', '3', '1 vencido · 2 abertos']);   // c14 entra pela pendência
    assert.deepEqual(cel('Consulta que só a equipe'), ['Consulta que só a equipe agenda', 'Equipe', '1', '0 (0%)', '1', '1 vencido']);
    assert.deepEqual(cel('Problema de CPF'), ['Problema de CPF ou nascimento no cadastro', 'Paciente', '2', '0 (0%)', '2', '2 abertos']);
    assert.deepEqual(cel('Falta o produto'), ['Falta o produto do plano', 'Paciente', '1', '0 (0%)', '1', '1 aberto']);
    assert.deepEqual(cel('Retorno recente'), ['Retorno recente (já atendido há pouco tempo)', 'Equipe', '1', '0 (0%)', '1', '1 aberto']);
    assert.deepEqual(cel('Sem horário livre'), ['Sem horário livre (antecedência ou próximos 45 dias)', 'Equipe', '2', '1 (50%)', '1', '1 cancelado']);
    assert.deepEqual(cel('Outro motivo'), ['Outro motivo ou sem motivo informado', '—', '1', '0 (0%)', '1', '1 aberto']);
    assert.equal(bloco.querySelectorAll('tbody tr').length, 8);
    const soma = [...bloco.querySelectorAll('tbody tr')].reduce((n, tr) => n + Number(tr.children[2].textContent), 0);
    assert.equal(soma, 15, 'só pré-marcações reais: sem o teste (c16) e sem a marcação direta (d1)');
    assert.equal(kpi(c, 'Pré-marcações que viraram horário'), '20%', 'bate com o cartão de cima (3 de 15)');
    assert.match(bloco.querySelector('.resumo-causas').textContent, /De 15 pré-marcações, 3 viraram horário \(20%\) e 12 ainda não\. Dos que não viraram: 6 dependiam do paciente completar o que falta e 5 dependiam da equipe; 1 sem motivo claro\./);
    assert.ok(linha('Primeira consulta') === bloco.querySelector('tbody tr') || cel('Primeira consulta')[4] === '2', 'ordenado pelos que mais deixaram de marcar');
  });
  await t('"Por que a pré-marcação não virou horário": sem pré-marcação no período, avisa em vez de tabela vazia', async () => {
    const c = await cenario([L({ id: 'z1', protocolo: 'Z1', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido' })]); await abrirInd(c);
    const bloco = [...c.doc.querySelectorAll('.bloco')].find((x) => /Por que a pré-marcação não virou horário/.test(x.querySelector('h3').textContent));
    assert.ok(bloco); assert.equal(bloco.querySelector('table'), null); assert.match(bloco.textContent, /Nenhuma pré-marcação neste período/);
  });
  await t('"Pessoas com horário marcado": marcação direta que a equipe também registrou no painel conta uma pessoa só', async () => {
    const c = await cenario([
      L({ id: 'p1', protocolo: 'Q1', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido' }),                                  // direta
      L({ id: 'p2', protocolo: 'Q2', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', agendado_em: iso(0) }),             // direta que a equipe também registrou: era contada duas vezes
      L({ id: 'p3', protocolo: 'Q3', tipo: 'pre_marcacao', situacao: 'marcado', fila: 'resolvido', agendado_em: iso(0) }),         // pré-marcação fechada pela equipe
      L({ id: 'p4', protocolo: 'Q4', tipo: 'pre_marcacao', situacao: 'vencido', fila: 'descartado' })                              // sem horário
    ]); await abrirInd(c);
    assert.equal(kpi(c, 'Pessoas com horário marcado'), '3', 'três pessoas, não quatro');
    assert.match([...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === 'Pessoas com horário marcado').textContent, /3 horários ocupados/);
  });
  console.log(`\n${n} testes dos indicadores passaram`);
  process.exit(process.exitCode || 0);
})();
