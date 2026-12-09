// Painel: estado do WhatsApp do paciente (abriu? disse que enviou?): filtro "Sem envio", ficha, destaque quando falta pouco e indicador. Respostas inventadas; sem rede.
// Rodar: npm i --no-save jsdom@24 && node testes/painel-whatsapp-estado.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../painel/';
const HTML = fs.readFileSync(R + 'index.html', 'utf8').replace(/<script src="painel.js[^"]*"><\/script>/, ''), JS = fs.readFileSync(R + 'painel.js', 'utf8');
const agora = Date.now(), emH = (h) => new Date(agora + h * 3600e3).toISOString(), antes = (min) => new Date(agora - min * 60e3).toISOString();
const base = { origem: 'piloto', fila: 'novo', tipo_ident: 'proprio', responsavel: '', email: '', pagamento: 'particular', convenio: '', plano: '', horario_local: '', periodo: '', dias: [], pendencias: [], motivo: '', carteirinha: false, obs: '', atendido_em: null, agendado_em: null, historico: [], proc_id: 'c-1132', pagador: 'Particular', telefone: '71999990000', horario_data: null, horario_hora: '', medico: '', klingo: null, nascimento: null, atendido_por_nome: null, medico_id: null, plano_id: null };
const PRE = (o) => ({ ...base, tipo: 'pre_marcacao', situacao: 'aguardando_equipe', criado_em: antes(30), atualizado_em: antes(30), consulta: 'Consulta com pediatra', ...o });
const ZAP = (abertoEm, enviadoEm) => ({ abertoEm: abertoEm || null, enviadoEm: enviadoEm || null });
const LINHAS = [
  PRE({ id: 'a', protocolo: 'A-SEM-ENVIO-PERTO', nome_paciente: 'Ana Sem Envio', vence_em: emH(2), whatsapp: ZAP() }),
  PRE({ id: 'b', protocolo: 'B-ABRIU', nome_paciente: 'Bia Abriu', vence_em: emH(20), whatsapp: ZAP(antes(20)) }),
  PRE({ id: 'c', protocolo: 'C-INFORMOU', nome_paciente: 'Caio Informou', vence_em: emH(3), whatsapp: ZAP(antes(25), antes(24)) }),
  { ...base, id: 'd', protocolo: 'D-DIRETA', tipo: 'marcacao', situacao: 'marcado', fila: 'resolvido', nome_paciente: 'Davi Direta', criado_em: antes(30), atualizado_em: antes(30), consulta: 'Consulta com pediatra', whatsapp: ZAP() },
  PRE({ id: 'e', protocolo: 'E-VENCIDO', nome_paciente: 'Eva Vencida', situacao: 'vencido', fila: 'descartado', vence_em: emH(-1), whatsapp: ZAP() }),
  PRE({ id: 'f', protocolo: 'F-TESTE', nome_paciente: 'Fabio Teste', origem: 'teste', vence_em: emH(20), whatsapp: ZAP() })
];
const SEM_CAMPO = LINHAS.map(({ whatsapp, ...r }) => r);   // banco antigo: ainda não devolve o campo
async function cenario(linhas, modo = {}) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/painel/', pretendToBeVisual: true });
  const w = dom.window;
  w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'jwt', refresh: 'r', exp: Date.now() + 3600e3, email: 'eq@x.com' }));
  w.fetch = async (url, init) => {
    const u = String(url), corpo = init && init.body ? JSON.parse(init.body) : null, j = (d, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(d), json: async () => d });
    if (/rpc\/pre_marcacao_modo/.test(u)) return j({ teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24, whatsapp: '5571999803806', whatsapp_aviso_horas: 6, ...modo });
    if (/rpc\/pre_marcacao_listar/.test(u)) return j(linhas.filter((r) => Date.parse(r.criado_em) > Date.now() - corpo.p.dias * 864e5 || r.fila === 'novo'));
    return j({});
  };
  w.scrollTo = () => {}; w.eval(JS); await new Promise((r) => setTimeout(r, 120));
  return { w, doc: w.document, txt: (s) => w.document.querySelector(s).textContent.replace(/\s+/g, ' ') };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const cartao = (c, rot) => [...c.doc.querySelectorAll('#resumo .num')].find((b) => b.querySelector('span').textContent === rot);
const protocolosNaLista = (c) => [...c.doc.querySelectorAll('#lista .item .proto')].map((x) => x.textContent);
const kpi = (c, rot) => { const k = [...c.doc.querySelectorAll('.kpi')].find((x) => x.querySelector('span').textContent === rot); return k && { valor: k.querySelector('b').textContent, dica: (k.querySelector('small') || {}).textContent || '' }; };
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('filtro "Sem envio do paciente": só pré-marcação aberta em que o paciente NÃO disse que enviou (abrir o WhatsApp sem informar conta como sem envio)', async () => {
    const c = await cenario(LINHAS); const card = cartao(c, 'Sem envio do paciente'); assert.ok(card, 'o cartão do filtro aparece'); assert.equal(card.querySelector('b').textContent, '3');
    card.click(); await espera(40);
    assert.deepEqual(protocolosNaLista(c).sort(), ['A-SEM-ENVIO-PERTO', 'B-ABRIU', 'F-TESTE']);   // a lista do painel mostra também os pedidos de teste (só os Indicadores os escondem)
  });
  await t('destaque: só quem está sem envio E dentro do "Avisar quando faltar" (6 h) ganha o selo e o cartão urgente', async () => {
    const c = await cenario(LINHAS); const item = (p) => [...c.doc.querySelectorAll('#lista .item')].find((x) => x.querySelector('.proto').textContent === p);
    assert.match(item('A-SEM-ENVIO-PERTO').textContent, /Sem envio do paciente/); assert.ok(item('A-SEM-ENVIO-PERTO').classList.contains('urgente'));
    assert.doesNotMatch(item('B-ABRIU').textContent, /Sem envio do paciente/, 'faltam 20 h: ainda não é hora de alertar');
    assert.doesNotMatch(item('C-INFORMOU').textContent, /Sem envio do paciente/, 'já informou o envio');
  });
  await t('o tempo do alerta acompanha a configuração: com 24 h, quem falta 20 h também é destacado', async () => {
    const c = await cenario(LINHAS, { whatsapp_aviso_horas: 24 }); await espera(100);
    const item = (p) => [...c.doc.querySelectorAll('#lista .item')].find((x) => x.querySelector('.proto').textContent === p);
    assert.match(item('B-ABRIU').textContent, /Sem envio do paciente/);
  });
  await t('ficha: mostra o estado do WhatsApp com horários e deixa claro que "Sim, enviei" é só declaração', async () => {
    const c = await cenario(LINHAS); [...c.doc.querySelectorAll('#abas .aba')].find((b) => /^Todas/.test(b.textContent)).click(); await espera(40); const abrir = async (p) => { [...c.doc.querySelectorAll('#lista .item')].find((x) => x.querySelector('.proto').textContent === p).click(); await espera(60); return c.txt('#ficha'); };
    let f = await abrir('A-SEM-ENVIO-PERTO'); assert.match(f, /WhatsApp do pacienteNão abriu o WhatsApp pelo site e não informou envio/);
    f = await abrir('B-ABRIU'); assert.match(f, /Abriu o WhatsApp às \d\d\/\d\d \d\d:\d\d, mas não informou que enviou a mensagem/);
    f = await abrir('C-INFORMOU'); assert.match(f, /Paciente informou que enviou, às \d\d\/\d\d \d\d:\d\d \(abriu o WhatsApp às \d\d\/\d\d \d\d:\d\d\)\. É só a declaração dele: a conferência é feita depois pelo Klingo/);
    f = await abrir('D-DIRETA'); assert.doesNotMatch(f, /WhatsApp do paciente/, 'marcação direta não depende de envio');
  });
  await t('Indicadores: "Pré-marcações com envio informado" separa informou, só abriu e não abriu (só pedidos reais)', async () => {
    const c = await cenario(LINHAS); c.doc.getElementById('btIndic').click(); await espera(120);
    const k = kpi(c, 'Pré-marcações com envio informado'); assert.ok(k, 'o indicador existe');
    assert.equal(k.valor, '25%'); assert.match(k.dica, /1 disseram que enviaram · 1 abriram o WhatsApp sem informar · 2 não abriram/);   // A, B, C, E (E venceu sem envio); F é de teste e fica de fora
  });
  await t('banco antigo (sem o campo "whatsapp"): nada de cartão, selo ou linha na ficha; o indicador avisa que falta o dado em vez de contar errado', async () => {
    const c = await cenario(SEM_CAMPO); assert.equal(cartao(c, 'Sem envio do paciente'), undefined);
    assert.doesNotMatch(c.txt('#lista'), /Sem envio do paciente/);
    c.doc.querySelector('#lista .item').click(); await espera(60); assert.doesNotMatch(c.txt('#ficha'), /WhatsApp do paciente/);
    c.doc.getElementById('btIndic').click(); await espera(120); const k = kpi(c, 'Pré-marcações com envio informado'); assert.equal(k.valor, '—'); assert.match(k.dica, /Aguardando o banco/);
  });
  console.log(`\n${n} testes do estado do WhatsApp no painel passaram`);
  process.exit(process.exitCode || 0);
})();
