// Status real para o paciente (09/12/2026): enviar a mensagem NÃO é estar marcado; quando a equipe marca direto no Klingo,
// o servidor liga o pedido à marcação e a tela do paciente muda sozinha (Marcado, Confirmado, Atendido, Cancelado).
// Rodar: cd testes && npm i --no-save jsdom@24 && node status-klingo-paciente.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const SIM = fs.readFileSync(R + 'integracao-simulada.js', 'utf8'), MARC = fs.readFileSync(R + 'marcacao.js', 'utf8');
const IDENT = { tipo: 'filho', nome: 'Ana Lis', telefone: '(71) 99147-8526', email: 'a@x.com', irmaos: [], acesso: null };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const diaFuturo = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const SOL = (extra = {}) => ({ protocolo: 'CSI-T-1', chave: 'chave-de-teste-0123456789', sinc: true, criadoEm: new Date().toISOString(), status: 'aguardando_equipe', tipo: 'pre_marcacao', remarcacoes: 0,
  venceEm: new Date(Date.now() + 5 * 36e5).toISOString(),
  dados: { paciente: IDENT, procId: 'c-1132', procNome: 'Consulta com pediatra', pagto: 'convenio', convenio: 'Planserv', pendencias: [], pendIds: [], whatsapp: { enviadoEm: new Date().toISOString() },
    slot: { data: diaFuturo(3), hora: '10:40', profissional: 'Livia', local: '', unidade: 'Desenvoar' } }, ...extra });

// `servidor` = o que a função pre_marcacao_consultar devolveria para o pedido
async function cenario(solicitacao, servidor) {
  const dom = new JSDOM('<!doctype html><body><div id="faixaTeste">AMBIENTE DE TESTE</div><form id="formInicio"></form></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' });
  const w = dom.window;
  w.localStorage.setItem('teste_marc_solicitacoes_v1', JSON.stringify([solicitacao]));
  w.fetch = async (url) => {
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/pre_marcacao_consultar/.test(url)) return j(servidor ? [{ protocolo: solicitacao.protocolo, tipo: solicitacao.tipo, ...servidor }] : []);
    if (/pre_marcacao_modo/.test(url)) return j({ teste: true, whatsapp: '5571988887777', whatsapp_aviso_horas: 6 });
    if (/consulta_medicos/.test(url)) return j([]);
    return j({});
  };
  w.AbortController = AbortController;
  w.eval(SIM); w.eval(MARC);
  await w.CSI_SIM.modo(true);
  w.CSI_MARCACAO.abrir(IDENT); await espera(100);
  w.CSI_MARCACAO.acompanhar(); await espera(250);   // abre "Suas solicitações" e deixa a consulta ao servidor terminar
  const doc = w.document;
  return { w, doc, texto: () => doc.getElementById('marc').textContent.replace(/\s+/g, ' '), botao: (t) => [...doc.querySelectorAll('button')].find((b) => b.textContent.trim() === t),
    salva: () => JSON.parse(w.localStorage.getItem('teste_marc_solicitacoes_v1'))[0] };
}
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1; } };
const marcadoNoKlingo = (klingo, extra = {}) => ({ situacao: 'marcado', fila: 'resolvido', agendado: { data: diaFuturo(5), hora: '15:20', medico: 'Livia Nascimento Sena', local: '' }, klingo: { confirmacao: 'A Confirmar', origem: 'equipe_klingo', ...klingo }, ...extra });

(async () => {
  await t('pedido enviado ao WhatsApp NÃO aparece como marcado: diz que a equipe vai verificar a disponibilidade', async () => {
    const c = await cenario(SOL(), { situacao: 'aguardando_equipe', fila: 'novo' });
    assert.match(c.texto(), /a equipe vai verificar a disponibilidade/); assert.match(c.texto(), /Seu horário ainda NÃO está marcado/);
    assert.doesNotMatch(c.texto(), /Marcado · confirmado pela clínica/);
  });
  await t('a equipe marcou direto no Klingo: o pedido vira "Marcado", com o horário e o médico que o Klingo tem', async () => {
    const c = await cenario(SOL(), marcadoNoKlingo({ status: 'agendado' }));
    assert.match(c.texto(), /Marcado · confirmado pela clínica/); assert.doesNotMatch(c.texto(), /Seu horário ainda NÃO está marcado/);
    const s = c.salva(); assert.equal(s.status, 'marcado'); assert.equal(s.dados.slot.hora, '15:20'); assert.equal(s.dados.slot.profissional, 'Livia Nascimento Sena'); assert.equal(s.klingo.origem, 'equipe_klingo');
  });
  await t('marcado pela equipe no Klingo: o paciente NÃO vê Remarcar/Cancelar (isso só mexeria na tela, não no Klingo) e é mandado falar com a clínica', async () => {
    const c = await cenario(SOL(), marcadoNoKlingo({ status: 'agendado' }));
    assert.equal(c.botao('Cancelar'), undefined); assert.equal(c.botao('Remarcar'), undefined); assert.match(c.texto(), /Para remarcar ou cancelar, fale com a equipe pelo WhatsApp/);
  });
  await t('confirmado no Klingo: "Presença confirmada"', async () => {
    const c = await cenario(SOL(), marcadoNoKlingo({ status: 'confirmado', confirmacao: 'Confirmado' }));
    assert.match(c.texto(), /Presença confirmada/);
  });
  await t('atendido no Klingo: "Atendido", "Consulta realizada." e o cartão pode ser apagado da lista', async () => {
    const c = await cenario(SOL(), marcadoNoKlingo({ status: 'atendido', confirmacao: 'Confirmado' }));
    assert.match(c.texto(), /Atendido/); assert.match(c.texto(), /Consulta realizada\./); assert.ok(c.botao('Apagar da lista')); assert.equal(c.botao('Cancelar'), undefined);
  });
  await t('não compareceu: mostra "Não compareceu" e não oferece remarcar pela tela', async () => {
    const c = await cenario(SOL(), marcadoNoKlingo({ status: 'faltou', confirmacao: 'Confirmado' }));
    assert.match(c.texto(), /Não compareceu/); assert.equal(c.botao('Remarcar'), undefined);
  });
  await t('cancelado direto no Klingo: "Cancelada pela clínica" com orientação, sem botões de marcar', async () => {
    const c = await cenario(SOL({ status: 'marcado' }), { situacao: 'cancelado', fila: 'resolvido', agendado: null, klingo: { status: 'cancelado', confirmacao: 'A Confirmar', origem: 'equipe_klingo' } });
    assert.match(c.texto(), /Cancelada pela clínica/); assert.match(c.texto(), /A clínica cancelou esta marcação/); assert.equal(c.botao('Remarcar'), undefined);
  });
  await t('remarcado no Klingo sem horário novo ainda: "Em remarcação", sem prometer horário', async () => {
    const c = await cenario(SOL(), marcadoNoKlingo({ status: 'remarcado' }));
    assert.match(c.texto(), /Em remarcação · a clínica vai confirmar o novo horário/);
  });
  await t('marcação feita pelo próprio site (origem "site", com marcação real): continua podendo cancelar e remarcar até o Klingo dizer que acabou', async () => {
    const real = { pessoa: 'p1', voucher: '33412', primeiraVez: false };
    const c = await cenario(SOL({ status: 'marcado', tipo: 'marcacao', real }), marcadoNoKlingo({ status: 'agendado', origem: 'site' }));
    assert.ok(c.botao('Cancelar')); assert.ok(c.botao('Remarcar')); assert.match(c.texto(), /Marcado · confirmado pela clínica/);
  });
  await t('sem resposta do servidor (sem rede): mantém o último estado e não inventa status do Klingo', async () => {
    const c = await cenario(SOL(), null);
    assert.match(c.texto(), /a equipe vai verificar a disponibilidade/); assert.equal(c.salva().klingo, undefined);
  });
  console.log(n + ' testes ok'); process.exit(process.exitCode || 0);   // os temporizadores da tela mantêm o processo vivo
})();
