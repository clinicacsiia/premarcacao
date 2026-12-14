// Testes da leitura do relatório #14359 (sync-jornada-klingo). Só funções puras: sem rede, sem banco.
// node --experimental-strip-types testes/sync-jornada-klingo.test.mjs   (Node 22+)
import assert from 'node:assert/strict';
const M = await import('../supabase/functions/sync-jornada-klingo/mapa.ts');
let n = 0;
const t = async (nome, f) => { try { await f(); n++; console.log('ok  ', nome); } catch (e) { console.error('FALHOU', nome, '\n', e.message); process.exitCode = 1; } };

// Lista de filtros REAL devolvida pelo Klingo em 09/12/2026 (só definição, sem dado de paciente).
const INPUTS = [
  { id: 'parm0', title: 'Unidade Id', name: 'unidade_id', type: 'number', format: 'list-sql', value: '' },
  { id: 'periodo1', title: 'Data Agendado Em', name: 'marcado_em', type: 'per-date', format: 'dt', value: 'h' },
  { id: 'parm2', title: 'Responsável', name: 'usuario_marcacao', type: 'string', format: 'text', value: 'biclinicacsi' },
];
const COLUNAS = ['Id da Marcação', 'Id do Atendimento', 'Paciente - Nome', 'Responsável', 'Prontuário', 'Data Agendado Em', 'Data Agendado Para', 'Procedimento', 'Operadora', 'Unidade', 'Valor', 'Observação', 'Confirm Status', 'Cancelamento - Motivo', 'Paciente - Telefone', 'Status', 'Paciente - Celular', 'Atendido', 'Check-In - Data', 'Prontuário', 'Primeira Vez', 'Profissional'].map((title, i) => ({ name: 'col' + i, title }));

await t('acha o filtro de data pelo nome e limpa o Responsável', () => {
  const f = M.filtrosDoRelatorio(INPUTS);
  assert.equal(f.periodo, 'periodo1'); assert.deepEqual(f.limpar, ['parm2']); assert.deepEqual(f.extras, []);
});
await t('parâmetros: período livre no filtro certo e Responsável vazio (sem periodo0)', () => {
  const p = M.parametrosRelatorio('14359', { periodo: 'periodo1', limpar: ['parm2'] }, '2026-12-01', '2026-12-09');
  assert.deepEqual(p, { id: '14359', ':periodo1': 'l', ':periodo1-from': '2026-12-01', ':periodo1-to': '2026-12-09', ':parm2': '' });
  assert.ok(!Object.keys(p).some((k) => k.includes('periodo0')));
});
await t('chute inicial já confere com o relatório de hoje', () => { assert.equal(M.conferirFiltros(M.FILTROS_INICIAIS, INPUTS), null); });
await t('id do filtro mudou (periodo1 -> periodo3): manda refazer com o id novo, mantendo o que já limpava', () => {
  const novo = INPUTS.map((i) => (i.name === 'marcado_em' ? { ...i, id: 'periodo3' } : i));
  assert.deepEqual(M.conferirFiltros(M.FILTROS_INICIAIS, novo), { periodo: 'periodo3', limpar: ['parm2'] });
});
await t('apareceu outro filtro com padrão (Unidade = 2): passa a limpar também', () => {
  const novo = INPUTS.map((i) => (i.id === 'parm0' ? { ...i, value: '2' } : i));
  assert.deepEqual(M.conferirFiltros(M.FILTROS_INICIAIS, novo).limpar.sort(), ['parm0', 'parm2']);
});
await t('o filtro de data sumiu: ERRO claro (antes voltava vazio sem avisar)', () => {
  assert.throws(() => M.conferirFiltros(M.FILTROS_INICIAIS, INPUTS.filter((i) => i.name !== 'marcado_em')), /Data Agendado Em/);
});
await t('resposta sem a lista de filtros (erro do Klingo): não conclui nada', () => { assert.equal(M.conferirFiltros(M.FILTROS_INICIAIS, undefined), null); });
await t('id de filtro estranho nunca vai para a URL', () => {
  const f = M.filtrosDoRelatorio([{ id: 'x&:parm9=1', name: 'marcado_em', value: '' }, { id: 'ok1', name: 'z', value: 'a' }]);
  assert.equal(f.periodo, null); assert.deepEqual(f.limpar, ['ok1']);
});
await t('janelas por data de marcação', () => {
  assert.deepEqual(M.janelaLeitura('rapido', '2026-12-09'), { de: '2026-12-07', ate: '2026-12-09' });
  assert.deepEqual(M.janelaLeitura('completo', '2026-12-09'), { de: '2026-10-11', ate: '2026-12-09' });
  assert.deepEqual(M.janelaLeitura('historico', '2026-12-09'), { de: '2025-12-14', ate: '2026-12-09' });
});
await t('faixas de 30 dias cobrem tudo sem buraco nem repetição', () => {
  const f = M.faixas('2025-12-14', '2026-12-09', 30);
  assert.equal(f[0][0], '2025-12-14'); assert.equal(f.at(-1)[1], '2026-12-09');
  for (let i = 1; i < f.length; i++) assert.equal(f[i][0], M.somaDias(f[i - 1][1], 1));
});
await t('colunas pelo título com a coluna nova "Observação": tudo achado, Profissional incluso', () => {
  const r = M.layoutPorTitulos(COLUNAS, M.LAYOUT_EXAME);
  assert.deepEqual(r.faltando, []);
  assert.equal(r.layout.m, 'col0'); assert.equal(r.layout.conf, 'col12'); assert.equal(r.layout.status, 'col15'); assert.equal(r.layout.atend, 'col17'); assert.equal(r.layout.prof, 'col21');
  assert.equal(r.layout.pront, 'col4');   // 2º "Prontuário" (col19) é ignorado
});
await t('linha do relatório vira linha do lote com profissional (q) e sem valor em R$', async () => {
  const L = M.layoutPorTitulos(COLUNAS, M.LAYOUT_EXAME).layout;
  const r = { col0: '33363', col1: '', col2: 'MATHEUS FLORES BRITO', col3: 'biclinicacsi', col4: '78272', col5: '2026-12-08 16:44:17', col6: '2026-12-15 16:00:00', col7: 'CONSULTA', col8: 'SULAMERICA', col9: 'DESENVOAR', col10: '132,00', col11: 'Marcado pela pré-marcação (site)', col12: 'A Confirmar', col13: '', col14: '7192337492', col15: 'Aberta', col16: '71993267166', col17: 'N', col18: '', col21: 'DRA TESTE' };
  const l = await M.mapearLinha(r, 'segredo', L);
  assert.equal(l.m, '33363'); assert.equal(l.p, '78272'); assert.equal(l.x, 'CONSULTA'); assert.equal(l.s, 'Aberta'); assert.equal(l.c, 'A Confirmar'); assert.equal(l.q, 'DRA TESTE'); assert.equal(l.d, '2026-12-15 16:00:00');
  assert.ok(!JSON.stringify(l).includes('132,00'));
  assert.match(l.f, /^[0-9a-f]{64}$/);
});
await t('consultas atendidas: só Atendido=S, não cancelada, com prontuário e profissional', () => {
  const L = M.layoutPorTitulos(COLUNAS, M.LAYOUT_EXAME).layout;
  const base = { col0: '1', col4: '10', col6: '2026-12-01 10:00:00', col7: 'CONSULTA', col15: 'Aberta', col17: 'S', col21: 'DRA A' };
  const f = M.consultasFeitas([base, { ...base, col0: '2', col17: 'N' }, { ...base, col0: '3', col15: 'Cancelada' }, { ...base, col0: '4', col4: '' }, { ...base, col0: '5', col21: '' }], L);
  assert.deepEqual(f.map((x) => x.m), ['1']);
});
await t('trava de layout continua valendo', () => {
  const L = M.LAYOUT_EXAME;
  const ruins = Array.from({ length: 30 }, () => ({ [L.atend]: '7199999999', [L.status]: 'Aberta' }));
  assert.match(M.layoutSuspeito(ruins, L), /Layout do relatório mudou/);
});
await t('ids de marcação repetidos (tudo "1"): a leitura PARA e diz onde olhar', () => {
  const L = M.LAYOUT_EXAME;
  const iguais = Array.from({ length: 50 }, () => ({ [L.m]: '1' }));
  const msg = M.idsRepetidos(iguais, L, COLUNAS);
  assert.match(msg, /50 linhas com só 1 ids diferentes/); assert.match(msg, /"1"/); assert.match(msg, /col0/); assert.match(msg, /Id da Marcação/);
  const dupla = [...COLUNAS, { name: 'col22', title: 'Id da Marcação' }];
  assert.match(M.idsRepetidos(iguais, L, dupla), /col0, col22/);
});
await t('ids normais não disparam a trava (nem com algumas repetidas, nem com poucas linhas)', () => {
  const L = M.LAYOUT_EXAME;
  const normais = Array.from({ length: 100 }, (_, i) => ({ [L.m]: String(33000 + (i % 95)) }));   // 5 repetidas
  assert.equal(M.idsRepetidos(normais, L, COLUNAS), null);
  assert.equal(M.idsRepetidos(Array.from({ length: 19 }, () => ({ [L.m]: '1' })), L), null);
  assert.equal(M.idsRepetidos([], L), null);
});
await t('linhas sem id não contam como repetidas', () => {
  const L = M.LAYOUT_EXAME;
  assert.equal(M.idsRepetidos(Array.from({ length: 40 }, () => ({ [L.m]: '' })), L), null);
});
console.log(`\n${n} testes ok`);
