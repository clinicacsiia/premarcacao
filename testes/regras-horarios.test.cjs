// Filtro dos horários por regra do(a) médico(a): primeira consulta = só horários com bloco seguinte (par); retorno recente = só a partir da data liberada.
// Rodar: npm i --no-save jsdom@24 && node testes/regras-horarios.test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const SIM = fs.readFileSync(__dirname + '/../integracao-simulada.js', 'utf8');
const dia = (n) => new Date(Date.now() + n * 864e5 - 3 * 3600e3).toISOString().slice(0, 10);
const mk = (n, hora, par) => ({ data: dia(n), hora, profissional: 'GEANNE', profissionalId: '100', unidade: 'Desenvoar', par });
function mundo(horarios) {
  const w = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'https://clinicacsiia.github.io/premarcacao/' }).window, chamadas = [];
  w.fetch = async (url, init) => { const corpo = init && init.body ? JSON.parse(init.body) : null; chamadas.push([String(url), corpo]);
    const j = (d) => ({ ok: true, status: 200, json: async () => d });
    if (/teste-opcoes-klingo/.test(url)) return j({ ok: true, convenios: [], consultasNaApi: [1472] });
    if (/teste-agenda-klingo/.test(url)) return j({ ok: true, estado: 'com_horarios', consultadoEm: new Date().toISOString(), horarios: corpo.janela === 0 ? horarios : [] });
    return j({}); };
  w.AbortController = AbortController; w.eval(SIM); return { w, chamadas };
}
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 14).join('\n')); process.exitCode = 1; } };
const horas = (r) => r.dias.flatMap((d) => d.horarios.map((h) => d.data.slice(8) + ' ' + h.hora));
const LISTA = [mk(5, '10:00', true), mk(5, '10:20', false), mk(6, '09:00', false), mk(40, '08:00', true), mk(40, '08:20', false)];

(async () => {
  await t('sem regra: mostra todos os horários', async () => {
    const { w } = mundo(LISTA), r = await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' });
    assert.equal(horas(r).length, 5);
  });
  await t('primeira consulta (2 blocos): só os horários com bloco seguinte livre', async () => {
    const { w } = mundo(LISTA); w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 2 });
    const r = await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' });
    assert.equal(JSON.stringify(horas(r)), JSON.stringify([dia(5).slice(8) + ' 10:00', dia(40).slice(8) + ' 08:00']));
  });
  await t('retorno recente: só a partir da data liberada (o dia anterior some)', async () => {
    const { w } = mundo(LISTA); w.CSI_SIM.definirRegraMedico({ medico: '100', aPartirDe: dia(6) });
    const r = await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' });
    assert.ok(!r.dias.some((d) => d.data < dia(6))); assert.ok(r.dias.some((d) => d.data === dia(6)));
  });
  await t('limite de primeiras consultas por DIA: só o dia lotado some para quem é primeira vez (os outros dias do mesmo mês ficam), e só para ela', async () => {
    const { w } = mundo(LISTA); w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 2, lotados: [dia(5)] });
    const r = await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' });
    assert.equal(JSON.stringify(horas(r)), JSON.stringify([dia(40).slice(8) + ' 08:00']));
    w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 2, lotados: [dia(40)] });   // outro dia lotado: o dia 5 volta
    assert.equal(JSON.stringify(horas(await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' }))), JSON.stringify([dia(5).slice(8) + ' 10:00']));
    w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 1, aPartirDe: dia(6), lotados: [dia(40)] });   // quem não é primeira vez (1 bloco) não é limitado
    assert.ok((await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' })).dias.some((d) => d.data === dia(40)));
  });
  await t('limite de primeiras consultas por TURNO: manhã lotada some só a manhã, a tarde do mesmo dia continua (e vice-versa)', async () => {
    const L2 = [mk(5, '10:00', true), mk(5, '11:40', true), mk(5, '14:00', true), mk(5, '15:00', true)];
    const { w } = mundo(L2); w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 2, lotados: [dia(5) + '/M'] });
    assert.equal(JSON.stringify(horas(await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' }))), JSON.stringify([dia(5).slice(8) + ' 14:00', dia(5).slice(8) + ' 15:00']));
    w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 2, lotados: [dia(5) + '/T'] });
    assert.equal(JSON.stringify(horas(await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' }))), JSON.stringify([dia(5).slice(8) + ' 10:00', dia(5).slice(8) + ' 11:40']));
    w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 2, lotados: [dia(5) + '/M', dia(5) + '/T'] });
    assert.equal(horas(await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' })).length, 0);
  });
  await t('primeira consulta de 1 bloco (Geanne): não exige bloco seguinte, mas o dia lotado some', async () => {
    const { w } = mundo(LISTA); w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 1, primeira: true, lotados: [dia(5)] });
    const r = await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' });
    assert.equal(JSON.stringify(horas(r)), JSON.stringify([dia(6).slice(8) + ' 09:00', dia(40).slice(8) + ' 08:00', dia(40).slice(8) + ' 08:20']));
    w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 1, primeira: true });   // sem dia lotado: todos os horários, par ou não
    assert.equal(horas(await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' })).length, 5);
  });
  await t('consulta que ocupa 2 horários sem ser primeira vez (neuropediatra da Dra. Ludmila): só horários com bloco seguinte, sem limite de primeiras', async () => {
    const { w } = mundo(LISTA); w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 2, primeira: false, lotados: [] });
    const r = await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' });
    assert.equal(JSON.stringify(horas(r)), JSON.stringify([dia(5).slice(8) + ' 10:00', dia(40).slice(8) + ' 08:00']));
    w.CSI_SIM.definirRegraMedico({ medico: '100', aviso: 'Retorno de 16 a 30 dias: R$ 100,00 na recepção.' });   // só aviso: não filtra nada
    assert.equal(horas(await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' })).length, 5);
  });
  await t('a regra de um(a) médico(a) não vale para outro(a) nem para "qualquer"', async () => {
    const { w } = mundo(LISTA); w.CSI_SIM.definirRegraMedico({ medico: '100', blocos: 2 });
    assert.equal(horas(await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: 'qualquer', pagador: 'Particular' })).length, 5);
    w.CSI_SIM.definirRegraMedico(null);
    assert.equal(horas(await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' })).length, 5);
  });
  await t('horários vivos: o cache do navegador é de 15 s (consulta repetida logo depois não chama a função)', async () => {
    const { w, chamadas } = mundo(LISTA); const ch = () => chamadas.filter((c) => /teste-agenda/.test(c[0])).length;
    await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' }); const a = ch();
    await w.CSI_SIM.disponibilidade({ procId: 'c-1472', medico: '100', pagador: 'Particular' }); assert.equal(ch(), a);
  });
  console.log(`\n${n} testes de regras dos horários passaram`);
})();
