import assert from 'node:assert/strict';
const m = await import('./.gerado/idx_test.ts');
const { marcarOuRemarcar, cancelarPaciente, cancelarEquipe, quandoMs } = m;
const CPF = '52998224725';
const dia = (n) => new Date(Date.now() + n * 864e5 - 3 * 3600e3).toISOString().slice(0, 10);   // data na Bahia
const q = (data) => { const o = { select: () => o, eq: () => o, maybeSingle: async () => ({ data: Array.isArray(data) ? data[0] ?? null : data }), then: (res) => res({ data }) }; return o; };
function fakeSb(o = {}) {
  const calls = [];
  const idt = o.idt ?? { ok: true, titular_id: 't1', filho_id: null, nome: 'Fulano', nascimento: '2018-05-04', cpf: CPF };
  const sb = {
    calls,
    rpc: async (n, a) => { calls.push([n, a]); switch (n) {
      case 'pre_marcacao_identidade': return { data: idt, error: null };
      case 'klingo_agendamento_passar': return { data: o.passar ?? { ok: true, id: 1 }, error: null };
      case 'convenio_ativo': return { data: o.ativo ?? true };
      case 'klingo_plano_resolver': return { data: { plano_id: o.plano === undefined ? 77 : o.plano } };
      case 'pre_marcacao_regras': return { data: o.regra ?? { bloqueia: false }, error: null };
      case 'pre_marcacao_identidade_ref': return { data: { ok: true, nome: 'X', nascimento: '2018-05-04', cpf: CPF } };
      case 'klingo_hash': return { data: 'hash' };
      default: return { data: null, error: null }; } },
    from: (t) => t === 'klingo_especialidade' ? q(o.esps ?? [{ cbos: '225124', procedimentos: [1132] }]) : t === 'pre_marcacao_real' ? q(o.real ?? null) : t === 'agentes' ? q(o.agente ?? null) : q(null),
    auth: { getUser: async () => ({ data: { user: o.user ?? null }, error: null }) },
  };
  return sb;
}
const H = (data, hora = '10:00') => ({ id: `${data}|63|308|2|${hora}`, data, hora, procedimento: '1132', profissional: { id: '63', nome: 'MARIA SOUZA' }, unidade: { id: '2', nome: 'Desenvoar' } });
function fakeApi(o = {}) {
  const log = [];
  return { log,
    pacientePorCpf: async () => o.pac === undefined ? { id: 'P100', dt_nasc: '2018-05-04' } : o.pac,
    login: async () => ({ token: 'sess', user: o.user ?? { id: 'P100', nascimento: '2018-05-04', plano: { id: 5 } } }),
    horarios: async (p) => { log.push(['horarios', p]); return o.horarios ?? []; },
    chamar: async (met, path, op) => { log.push([met, path, op?.corpo]);
      if (path === '/vouchers') return o.vouchers ?? [];
      if (path === '/agenda/reservar' && met === 'POST') return { id: 555 };
      if (path === '/agenda/horario') { if (o.erroHorario) throw o.erroHorario; return o.horarioResp ?? { voucher: { id: 9001, data: op.corpo.id.slice(0, 10), hora: '10:00:00', id_externo: op.corpo.id_externo } }; }
      return {}; } };
}
const modo = (o = {}) => ({ teste: false, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, ...o });
const corpo = (o = {}) => ({ token: 'tokentokentoken', pessoa: 'eu', protocolo: 'PM-123456', chave: 'chavechavechavechave', consulta: 1132, pagador: 'Particular', slot: { data: dia(5), hora: '10:00', profissionalId: '63', unidade: 'Desenvoar' }, ...o });
const gravou = (sb) => sb.calls.filter((c) => c[0] === 'pre_marcacao_real_gravar').map((c) => c[1].p);
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n', e.message); process.exitCode = 1; } };

await t('modo teste ligado: não marca', async () => {
  const c = { sb: fakeSb(), api: fakeApi(), modo: modo({ teste: true }) };
  const r = await marcarOuRemarcar(c, corpo(), '1.1.1.1', false);
  assert.equal(r.corpo.motivo, 'ambiente_teste'); assert.equal(c.api.log.length, 0);
});
await t('marcar: caminho feliz marca no Klingo e grava', async () => {
  const sb = fakeSb(), api = fakeApi({ horarios: [H(dia(5))] }), c = { sb, api, modo: modo() };
  const r = await marcarOuRemarcar(c, corpo(), '1.1.1.1', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.voucher, '9001');
  const post = api.log.find((l) => l[1] === '/agenda/horario'); assert.ok(post);
  assert.equal(post[2].plano, 77); assert.equal(post[2].procedimento, '1132'); assert.equal(post[2].id, `${dia(5)}|63|308|2|10:00`); assert.equal(post[2].id_externo, 'premarc-PM-123456'); assert.equal(post[2].remarcacao, undefined);
  const g = gravou(sb)[0]; assert.equal(g.estado, 'marcado'); assert.equal(g.voucher, '9001'); assert.equal(g.titular_id, 't1'); assert.equal(g.profissional, 'MARIA SOUZA');
  assert.equal(JSON.stringify(sb.calls).includes(CPF) && sb.calls.some((x) => x[0] === 'pre_marcacao_real_gravar' && JSON.stringify(x[1].p).includes(CPF)), false, 'CPF não pode ir para a gravação');
});
await t('marcar: a chave do horário e o procedimento vêm do Klingo, não do navegador', async () => {
  const api = fakeApi({ horarios: [H(dia(5))] });
  await marcarOuRemarcar({ sb: fakeSb(), api, modo: modo() }, corpo({ slot: { data: dia(5), hora: '10:00', profissionalId: '63', unidade: 'x', id: 'malicioso' }, horarioId: 'malicioso' }), 'ip', false);
  assert.ok(!JSON.stringify(api.log).includes('malicioso'));
});
await t('marcar: regra da clínica bloqueia e NÃO marca', async () => {
  const api = fakeApi({ horarios: [H(dia(5))] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ regra: { bloqueia: true, motivo: 'primeira_consulta' } }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'regra_clinica'); assert.equal(r.corpo.regra, 'primeira_consulta'); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
});
await t('marcar: horário que sumiu', async () => {
  const r = await marcarOuRemarcar({ sb: fakeSb(), api: fakeApi({ horarios: [H(dia(5), '11:00')] }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'horario_ocupado');
});
await t('marcar: antecedência mínima (horário daqui a 5 horas)', async () => {
  const agora = new Date(Date.now() + 5 * 3600e3 - 3 * 3600e3).toISOString();
  const r = await marcarOuRemarcar({ sb: fakeSb(), api: fakeApi(), modo: modo() }, corpo({ slot: { data: agora.slice(0, 10), hora: agora.slice(11, 16), profissionalId: '63', unidade: '' } }), 'ip', false);
  assert.equal(r.corpo.motivo, 'antecedencia');
});
await t('marcar: sem CPF no cadastro', async () => {
  const idt = { ok: true, titular_id: 't1', filho_id: null, nome: 'F', nascimento: '2018-05-04', cpf: null };
  const r = await marcarOuRemarcar({ sb: fakeSb({ idt }), api: fakeApi(), modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'sem_cpf');
});
await t('marcar: PIN vencido', async () => {
  const r = await marcarOuRemarcar({ sb: fakeSb({ idt: { ok: false, erro: 'bloqueado' } }), api: fakeApi(), modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'bloqueado'); assert.equal(r.status, 401);
});
await t('marcar: nascimento diferente no Klingo', async () => {
  const r = await marcarOuRemarcar({ sb: fakeSb(), api: fakeApi({ pac: { id: 'P100', dt_nasc: '1999-01-01' }, horarios: [H(dia(5))] }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'nao_confere');
});
await t('marcar: paciente sem cadastro definitivo no Klingo', async () => {
  const r = await marcarOuRemarcar({ sb: fakeSb(), api: fakeApi({ pac: null }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'sem_cadastro_klingo');
});
await t('marcar: convênio sem plano na agenda', async () => {
  const r = await marcarOuRemarcar({ sb: fakeSb({ plano: null }), api: fakeApi({ horarios: [H(dia(5))] }), modo: modo() }, corpo({ pagador: 'AMIL' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'plano_nao_resolvido');
});
await t('marcar: consulta fora da API (só equipe)', async () => {
  const r = await marcarOuRemarcar({ sb: fakeSb({ esps: [] }), api: fakeApi(), modo: modo() }, corpo({ consulta: 1474 }), 'ip', false);
  assert.equal(r.corpo.motivo, 'fora_do_escopo');
});
await t('marcar: trava do banco (muitas tentativas) não chama o Klingo', async () => {
  const api = fakeApi();
  const r = await marcarOuRemarcar({ sb: fakeSb({ passar: { ok: false, motivo: 'cpf_escritas' } }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'limite_servidor'); assert.equal(api.log.length, 0);
});
await t('marcar: toque repetido do mesmo pedido não marca duas vezes', async () => {
  const sb = fakeSb(), api = fakeApi({ horarios: [H(dia(5))], vouchers: [{ id: 9001, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456' }] });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true); assert.equal(r.corpo.repetido, true); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
});
await t('marcar: já tem outra marcação no mesmo horário', async () => {
  const api = fakeApi({ horarios: [H(dia(5))], vouchers: [{ id: 1, data: dia(5), hora: '10:00:00', id_externo: 'outro' }] });
  const r = await marcarOuRemarcar({ sb: fakeSb(), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'ja_tem_marcacao_horario');
});
await t('marcar: data do voucher com hora junto também é entendida', async () => {
  const api = fakeApi({ horarios: [H(dia(5))], vouchers: [{ id: 1, data: dia(5) + 'T00:00:00', hora: '10:00:00', id_externo: 'outro' }] });
  const r = await marcarOuRemarcar({ sb: fakeSb(), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'ja_tem_marcacao_horario');
});
await t('marcar: Klingo diz horário ocupado ao marcar', async () => {
  const { KlingoErro } = await import('./.gerado/api.ts');
  const r = await marcarOuRemarcar({ sb: fakeSb(), api: fakeApi({ horarios: [H(dia(5))], erroHorario: new KlingoErro(409, '/agenda/horario', 'horario_ocupado') }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'horario_ocupado');
});
await t('marcar: resposta perdida do Klingo vira incerto (não marca de novo)', async () => {
  const { KlingoErro } = await import('./.gerado/api.ts');
  const r = await marcarOuRemarcar({ sb: fakeSb(), api: fakeApi({ horarios: [H(dia(5))], erroHorario: new KlingoErro(0, '/agenda/horario', 'timeout') }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'incerto');
});
await t('remarcar: manda a remarcação do voucher antigo e soma 1', async () => {
  const real = { protocolo: 'PM-123456', chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const sb = fakeSb({ real }), api = fakeApi({ horarios: [H(dia(6))], vouchers: [{ id: 9000, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456' }] });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ slot: { data: dia(6), hora: '10:00', profissionalId: '63', unidade: '' } }), 'ip', true);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo));
  const post = api.log.find((l) => l[1] === '/agenda/horario'); assert.equal(post[2].id_externo, 'premarc-PM-123456-r1');
  assert.equal(gravou(sb)[0].remarcacoes, 1); assert.equal(gravou(sb)[0].voucher, '9001');
});
await t('remarcar: acima do limite', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 2 };
  const r = await marcarOuRemarcar({ sb: fakeSb({ real }), api: fakeApi(), modo: modo() }, corpo(), 'ip', true);
  assert.equal(r.corpo.motivo, 'limite_remarcacoes');
});
await t('remarcar: marcação de hoje/amanhã cedo (menos de 24 h) só pelo telefone', async () => {
  const soon = new Date(Date.now() + 10 * 3600e3 - 3 * 3600e3).toISOString();
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const api = fakeApi({ horarios: [H(dia(6))], vouchers: [{ id: 9000, data: soon.slice(0, 10), hora: soon.slice(11, 16) + ':00', id_externo: 'x' }] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ real }), api, modo: modo() }, corpo({ slot: { data: dia(6), hora: '10:00', profissionalId: '63', unidade: '' } }), 'ip', true);
  assert.equal(r.corpo.motivo, 'prazo_cancelamento'); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
});
await t('remarcar: pedido de outra pessoa', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 'OUTRO', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const r = await marcarOuRemarcar({ sb: fakeSb({ real }), api: fakeApi(), modo: modo() }, corpo(), 'ip', true);
  assert.equal(r.corpo.motivo, 'pessoa_diferente');
});
await t('cancelar: cancela o voucher guardado pelo servidor', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const sb = fakeSb({ real }), api = fakeApi({ vouchers: [{ id: 9000, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456' }] });
  const r = await cancelarPaciente({ sb, api, modo: modo() }, corpo({ voucher: '1234' }), 'ip');
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo));
  const del = api.log.find((l) => l[0] === 'DELETE' && l[1] === '/voucher'); assert.equal(del[2].id, '9000');
  assert.equal(gravou(sb)[0].estado, 'cancelado'); assert.equal(gravou(sb)[0].modo, 'estado');
});
await t('cancelar: voucher que não é da pessoa não é cancelado', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const api = fakeApi({ vouchers: [{ id: 5555, data: dia(5), hora: '10:00:00', id_externo: 'x' }] });
  const r = await cancelarPaciente({ sb: fakeSb({ real }), api, modo: modo() }, corpo(), 'ip');
  assert.equal(r.corpo.motivo, 'voucher_nao_encontrado'); assert.ok(!api.log.some((l) => l[0] === 'DELETE'));
});
await t('cancelar: menos de 24 h antes só pelo telefone', async () => {
  const soon = new Date(Date.now() + 10 * 3600e3 - 3 * 3600e3).toISOString();
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const api = fakeApi({ vouchers: [{ id: 9000, data: soon.slice(0, 10), hora: soon.slice(11, 16) + ':00', id_externo: 'x' }] });
  const r = await cancelarPaciente({ sb: fakeSb({ real }), api, modo: modo() }, corpo(), 'ip');
  assert.equal(r.corpo.motivo, 'prazo_cancelamento'); assert.ok(!api.log.some((l) => l[0] === 'DELETE'));
});
await t('cancelar: continua valendo mesmo com o teste religado (cancela o que foi marcado de verdade)', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const api = fakeApi({ vouchers: [{ id: 9000, data: dia(5), hora: '10:00:00', id_externo: 'x' }] });
  const r = await cancelarPaciente({ sb: fakeSb({ real }), api, modo: modo({ teste: true }) }, corpo(), 'ip');
  assert.equal(r.corpo.ok, true);
});
await t('cancelar pela equipe: exige login ativo da equipe', async () => {
  const req = new Request('https://x', { headers: { authorization: 'Bearer abc' } });
  const real = { protocolo: 'PM-123456', chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado' };
  let r = await cancelarEquipe({ sb: fakeSb({ real, user: { id: 'u1' }, agente: null }), api: fakeApi(), modo: modo() }, req, { protocolo: 'PM-123456' });
  assert.equal(r.corpo.motivo, 'sessao');
  r = await cancelarEquipe({ sb: fakeSb({ real, user: { id: 'u1' }, agente: { nome: 'Ana', papel: 'visitante', ativo: true } }), api: fakeApi(), modo: modo() }, req, { protocolo: 'PM-123456' });
  assert.equal(r.corpo.motivo, 'sessao');
  const sb = fakeSb({ real, user: { id: 'u1' }, agente: { nome: 'Ana', papel: 'atendente', ativo: true } }), api = fakeApi({ vouchers: [{ id: 9000, data: dia(0), hora: '10:00:00', id_externo: 'x' }] });
  r = await cancelarEquipe({ sb, api, modo: modo() }, req, { protocolo: 'PM-123456' });
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.ok(api.log.some((l) => l[0] === 'DELETE' && l[2].id === '9000'));
  assert.equal(gravou(sb)[0].por, 'Ana');
});
console.log(`\n${n} testes passaram`);
