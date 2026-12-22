import assert from 'node:assert/strict';
const m = await import('./.gerado/idx_test.ts');
const { checarMedico, marcarOuRemarcar, cancelarPaciente, conferirPaciente, cancelarEquipe, agendarEquipe, quandoMs } = m;
const CPF = '52998224725';
const dia = (n) => new Date(Date.now() + n * 864e5 - 3 * 3600e3).toISOString().slice(0, 10);   // data na Bahia
const q = (data) => { const o = { select: () => o, eq: () => o, maybeSingle: async () => ({ data: Array.isArray(data) ? data[0] ?? null : data }), then: (res) => res({ data }) }; return o; };
const qi = (o, calls) => { const ch = { select: () => ch, eq: () => ch, or: () => ch, gte: () => ch, limit: () => ch, is: () => ch, maybeSingle: async () => ({ data: o.exPre ?? null }), then: (res) => res({ data: o.tomada ?? null, count: o.cntPre ?? 0, error: o.tomarErro ?? null }), update: (v) => { calls.push(['update_identidade', v]); return ch; }, insert: async (row) => { calls.push(['insert_identidade', row]); return { error: o.insertErro ?? null }; }, delete: () => { calls.push(['delete_identidade']); return ch; } }; return ch; };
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
      case 'medico_restricoes_checar': return { data: o.restr ?? { bloqueia: false }, error: o.restrErro ?? null };
      case 'pre_marcacao_dados_salvar': return { data: o.salvar ?? { ok: true }, error: null };
      case 'klingo_pre_gravar': return { data: null, error: o.erroGravarPre ?? null };
      case 'pre_marcacao_identidade_pedido': return { data: o.idPedido ?? { ...idt, chave: 'chavechavechavechave' }, error: null };
      case 'pre_marcacao_identidade_ref': return { data: { ok: true, nome: 'X', nascimento: '2018-05-04', cpf: CPF } };
      case 'klingo_hash': return { data: 'hash' };
      default: return { data: null, error: null }; } },
    from: (t) => t === 'klingo_especialidade' ? q(o.esps ?? [{ cbos: '225124', procedimentos: [1132] }]) : t === 'pre_marcacao_real' ? q(o.real ?? null) : t === 'pre_marcacao' ? Object.assign(q(o.pedido === undefined ? { protocolo: 'PM-123456', chave_cliente: 'chavechavechavechave', situacao: 'em_contato' } : o.pedido), { update: (v) => { calls.push(['update_pedido', v]); return { eq: async () => ({}) }; } }) : t === 'agentes' ? q(o.agente ?? null) : t === 'klingo_identidade' ? qi(o, calls) : q(null),
    auth: { getUser: async () => ({ data: { user: o.user ?? null }, error: null }) },
  };
  return sb;
}
const H = (data, hora = '10:00') => ({ id: `${data}|63|308|2|${hora}`, data, hora, procedimento: '1132', profissional: { id: '63', nome: 'MARIA SOUZA' }, unidade: { id: '2', nome: 'Desenvoar' } });
function fakeApi(o = {}) {
  const log = [];
  return { log,
    pacientePorCpf: async () => o.pac === undefined ? { id: 'P100', dt_nasc: '2018-05-04' } : o.pac,
    login: async (id) => (id === '777' ? { token: 'sess2', user: o.userNovo ?? { id: '777', nascimento: '2018-05-04' } } : { token: 'sess', user: o.user ?? { id: 'P100', nascimento: '2018-05-04', plano: { id: 5 } } }),
    registrar: async (p) => { log.push(['registrar', p]); if (o.erroRegistrar) throw o.erroRegistrar; return { id: '777' }; },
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
await t('marcar: "retorno recente" recebe a DATA ESCOLHIDA (conta da última consulta até ela, não até hoje)', async () => {
  const api = fakeApi({ horarios: [H(dia(5))] }), sb = fakeSb();
  await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  const c = sb.calls.find((x) => x[0] === 'pre_marcacao_regras');
  assert.ok(c, 'a regra foi consultada'); assert.equal(c[1].p_data, dia(5)); assert.ok('p_agendadas' in c[1], 'a função de 6 parâmetros exige p_agendadas');
});
await t('checar_medico: avisa cedo quando a regra manda para a equipe, e libera quem já foi atendido', async () => {
  const api = fakeApi();
  const b = { ...corpo(), medico: 'Geanne Christina Pinheiro', consulta: 1132 };
  const r = await checarMedico({ sb: fakeSb({ regra: { bloqueia: true, motivo: 'primeira_consulta', dias: 90 } }), api, modo: modo() }, b);
  assert.equal(r.corpo.verificado, true); assert.equal(r.corpo.liberado, false); assert.match(r.corpo.mensagem, /90 dias/); assert.equal(api.log.length, 0);
  const r2 = await checarMedico({ sb: fakeSb({ regra: { bloqueia: false } }), api, modo: modo() }, b);
  assert.equal(r2.corpo.liberado, true);
  const r3 = await checarMedico({ sb: fakeSb(), api, modo: modo() }, { ...b, medico: '' });
  assert.equal(r3.status, 400);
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
await t('marcar: paciente sem cadastro no Klingo e sem horário livre -> nada é criado (cadastro só depois de tudo conferido)', async () => {
  const api = fakeApi({ pac: null }); const r = await marcarOuRemarcar({ sb: fakeSb(), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'horario_ocupado'); assert.ok(!api.log.some((l) => l[0] === 'registrar'));
});
await t('remarcar: quem não tem cadastro no Klingo não vira cadastro novo', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const api = fakeApi({ pac: null }); const r = await marcarOuRemarcar({ sb: fakeSb({ real }), api, modo: modo() }, corpo(), 'ip', true);
  assert.equal(r.corpo.motivo, 'sem_cadastro_klingo'); assert.ok(!api.log.some((l) => l[0] === 'registrar'));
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
  assert.equal(r.corpo.ja_estava, true); assert.ok(!api.log.some((l) => l[0] === 'DELETE'), 'nunca cancela o voucher de outra marcação');   // o voucher guardado não está ativo: só o registro é acertado
  const r2 = await cancelarPaciente({ sb: fakeSb({ real: null }), api, modo: modo() }, corpo(), 'ip');   // sem registro no servidor: não há o que acertar
  assert.equal(r2.corpo.motivo, 'voucher_nao_encontrado'); assert.ok(!api.log.some((l) => l[0] === 'DELETE'));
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

const idtNovo = (extra = {}) => ({ ok: true, titular_id: 't1', filho_id: 'f1', nome: 'Ana Souza Lima', nascimento: '2018-05-04', cpf: CPF, sexo: 'F', mae: 'Maria Souza Lima', telefone: '71999990000', email: 'm@x.com', cpf_compartilhado: false, ...extra });
const chamadasRegistrar = (api) => api.log.filter((l) => l[0] === 'registrar');
await t('novo: sem sexo guardado, pede os dados UMA vez e não cria nada', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] }), sb = fakeSb({ idt: idtNovo({ sexo: null, mae: null }) });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'precisa_dados_cadastro'); assert.deepEqual(r.corpo.faltam, ['sexo', 'mae']);
  assert.equal(chamadasRegistrar(api).length, 0); assert.ok(!sb.calls.some((x) => x[0] === 'insert_identidade'), 'nenhuma marca criada'); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
});
await t('novo: com os dados, cria o pré-cadastro, marca e avisa que é a primeira vez', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] }), sb = fakeSb({ idt: idtNovo() });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.primeira_vez, true); assert.equal(r.corpo.voucher, '9001');
  const reg = chamadasRegistrar(api); assert.equal(reg.length, 1);
  assert.deepEqual(reg[0][1], { nome: 'Ana Souza Lima', sexo: 'F', nascimento: '2018-05-04', cpf: CPF, celular: '71999990000', email: 'm@x.com', mae: 'Maria Souza Lima' });
  const ordem = sb.calls.map((x) => x[0]); assert.ok(ordem.indexOf('pre_marcacao_regras') < ordem.indexOf('insert_identidade'), 'regras da clínica vêm ANTES de criar o cadastro');
  assert.ok(ordem.indexOf('insert_identidade') < ordem.indexOf('klingo_pre_gravar'), 'a marca por CPF vem antes do registro');
  assert.equal(sb.calls.find((x) => x[0] === 'klingo_pre_gravar')[1].p_klingo_id, '777');
  const post = api.log.find((l) => l[1] === '/agenda/horario'); assert.ok(post); assert.equal(post[2].plano, 77);
  const hor = api.log.find((l) => l[0] === 'horarios')[1]; assert.equal(hor.sexo, 'F'); assert.equal(hor.nascimento, '2018-05-04');
  assert.ok(!sb.calls.filter((x) => x[0] === 'pre_marcacao_real_gravar').some((x) => JSON.stringify(x[1]).includes(CPF)), 'CPF não vai para a gravação');
});
await t('novo: criança com o CPF do responsável NUNCA é cadastrada (evita CPF repetido no Klingo)', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ idt: idtNovo({ cpf_compartilhado: true }) }), api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'sem_cpf_proprio'); assert.equal(chamadasRegistrar(api).length, 0);
});
await t('criança com o CPF do responsável: o Klingo devolve o responsável (nascimento não bate) -> sem_cpf_proprio, sem marcar', async () => {
  const api = fakeApi({ pac: { id: 'P100', dt_nasc: '1990-01-01' }, horarios: [H(dia(5))] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ idt: idtNovo({ cpf_compartilhado: true }) }), api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'sem_cpf_proprio'); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
});
await t('novo: convênio sem plano na agenda -> não cria cadastro', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ idt: idtNovo(), plano: null }), api, modo: modo() }, corpo({ pessoa: 'f1', pagador: 'AMIL' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'plano_nao_resolvido'); assert.equal(chamadasRegistrar(api).length, 0);
});
await t('novo: regra da clínica (primeira consulta) bloqueia ANTES de criar o cadastro', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ idt: idtNovo(), regra: { bloqueia: true, motivo: 'primeira_consulta' } }), api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'regra_clinica'); assert.equal(chamadasRegistrar(api).length, 0);
});
await t('novo: horário que sumiu -> não cria cadastro', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5), '11:00')] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ idt: idtNovo() }), api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'horario_ocupado'); assert.equal(chamadasRegistrar(api).length, 0);
});
await t('novo: celular ausente, nome de uma palavra e teto diário -> não cria', async () => {
  for (const [idt, extra, motivo] of [[{ telefone: '' }, {}, 'sem_celular'], [{ nome: 'Ana' }, {}, 'dados_cadastro_invalidos'], [{}, { cntPre: 40 }, 'limite_diario']]) {
    const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
    const r = await marcarOuRemarcar({ sb: fakeSb({ idt: idtNovo(idt), ...extra }), api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
    assert.equal(r.corpo.motivo, motivo); assert.equal(chamadasRegistrar(api).length, 0);
  }
});
await t('novo: outro nascimento já tem pré-cadastro com o mesmo CPF -> recusa, não cria o segundo', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ idt: idtNovo(), insertErro: { code: '23505' }, exPre: { chave: 'outra-chave' } }), api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'cadastro_recusado'); assert.equal(chamadasRegistrar(api).length, 0);
});
await t('novo: a conferência já gravou "nao_encontrado" para este CPF+nascimento -> assume a linha como marca e cria o cadastro (caso real 10/12)', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
  const sb = fakeSb({ idt: idtNovo(), insertErro: { code: '23505' }, exPre: null, tomada: [{ chave: 'hash' }] });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.primeira_vez, true); assert.equal(chamadasRegistrar(api).length, 1);
  const up = sb.calls.find((x) => x[0] === 'update_identidade'); assert.ok(up, 'assumiu a linha da conferência');
  assert.equal(up[1].tipo, 'pre'); assert.equal(up[1].situacao, 'pre_cadastro'); assert.ok(!('klingo_id' in up[1]) && !('cpf_hash' in up[1]));
  const ordem = sb.calls.map((x) => x[0]); assert.ok(ordem.indexOf('update_identidade') < ordem.indexOf('klingo_pre_gravar'), 'a marca vem antes do registro');
});
await t('novo: a linha da chave não é "nao_encontrado" sem id (ex.: divergente) -> recusa e não registra no Klingo', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
  const sb = fakeSb({ idt: idtNovo(), insertErro: { code: '23505' }, exPre: null, tomada: [] });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'cadastro_recusado'); assert.equal(chamadasRegistrar(api).length, 0); assert.ok(!sb.calls.some((x) => x[0] === 'delete_identidade'));
});
await t('novo: erro ao assumir a linha da conferência -> recusa e não registra no Klingo', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
  const sb = fakeSb({ idt: idtNovo(), insertErro: { code: '23505' }, exPre: null, tomada: null, tomarErro: { code: '23505' } });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'cadastro_recusado'); assert.equal(chamadasRegistrar(api).length, 0);
});
await t('novo: resposta perdida ao registrar -> "incerto" e a marca FICA (nunca registra de novo)', async () => {
  const { KlingoErro } = await import('./.gerado/api.ts'); const sb = fakeSb({ idt: idtNovo() });
  const r = await marcarOuRemarcar({ sb, api: fakeApi({ pac: null, horarios: [H(dia(5))], erroRegistrar: new KlingoErro(0, '/externo/register', 'timeout') }), modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'cadastro_incerto'); assert.ok(!sb.calls.some((x) => x[0] === 'delete_identidade'));
});
await t('novo: Klingo recusa o cadastro -> solta a marca e cai na equipe', async () => {
  const { KlingoErro } = await import('./.gerado/api.ts'); const sb = fakeSb({ idt: idtNovo() });
  const r = await marcarOuRemarcar({ sb, api: fakeApi({ pac: null, horarios: [H(dia(5))], erroRegistrar: new KlingoErro(422, '/externo/register', 'outro') }), modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'cadastro_recusado'); assert.ok(sb.calls.some((x) => x[0] === 'delete_identidade'));
});
await t('novo: depois de criado, quem volta é achado pela marca (sem registrar de novo) e não é "primeira vez"', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] });
  const sb = fakeSb({ idt: idtNovo() }); const orig = sb.from; sb.from = (tab) => tab === 'klingo_identidade' ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { klingo_id: '777' } }) }) }) }) } : orig(tab);
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.ok(!r.corpo.primeira_vez); assert.equal(chamadasRegistrar(api).length, 0);
});
await t('CPF repetido no cadastro (criança com o CPF do responsável): bloqueia a marcação ANTES de qualquer chamada, dizendo com quem repete', async () => {
  const api = fakeApi({ horarios: [H(dia(5))] }), sb = fakeSb({ idt: idtNovo({ cpf_compartilhado: true, repetido_com: 'Alisson' }) });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r.corpo.motivo, 'cpf_repetido'); assert.equal(r.corpo.com, 'Alisson'); assert.equal(api.log.length, 0); assert.ok(!sb.calls.some((x) => x[0] === 'klingo_agendamento_passar'), 'nem gasta tentativa');
});
await t('CPF repetido não impede REMARCAR uma marcação que já existe', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: 'f1', voucher: '9000', estado: 'marcado', remarcacoes: 0 };
  const api = fakeApi({ horarios: [H(dia(6))], vouchers: [{ id: 9000, data: dia(5), hora: '10:00:00', id_externo: 'x' }] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ real, idt: idtNovo({ repetido_com: 'Alisson' }) }), api, modo: modo() }, corpo({ pessoa: 'f1', slot: { data: dia(6), hora: '10:00', profissionalId: '63', unidade: '' } }), 'ip', true);
  assert.notEqual(r.corpo.motivo, 'cpf_repetido');
});
await t('salvar dados: guarda sexo e mãe pelo servidor e valida o que vem do navegador', async () => {
  const { salvarDados } = m; const sb = fakeSb(), c = { sb, api: fakeApi(), modo: modo() };
  let r = await salvarDados(c, { token: 'tokentokentoken', pessoa: 'f1', sexo: 'f', mae: 'Maria Souza' }, 'ip'); assert.equal(r.corpo.ok, true);
  const ch = sb.calls.find((x) => x[0] === 'pre_marcacao_dados_salvar')[1]; assert.deepEqual(ch, { p_token: 'tokentokentoken', p_pessoa: 'f1', p_sexo: 'F', p_mae: 'Maria Souza' });
  for (const ruim of [{ sexo: 'X' }, { sexo: 'F', mae: 'Al' }, { sexo: 'F', mae: '<script>' }]) { r = await salvarDados(c, { token: 'tokentokentoken', pessoa: 'eu', ...ruim }, 'ip'); assert.equal(r.corpo.ok, false); assert.equal(r.status, 400); }
  r = await salvarDados({ ...c, sb: fakeSb({ salvar: { ok: false, erro: 'bloqueado' } }) }, { token: 'tokentokentoken', sexo: 'M' }, 'ip'); assert.equal(r.corpo.motivo, 'bloqueado');
});
await t('cancelar: voucher já cancelado no Klingo (fora da lista ativa) -> acerta o registro e responde ok', async () => {
  const real = { protocolo: 'PM-123456', chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '32474', estado: 'marcado', data: dia(10) };
  const sb = fakeSb({ real }), api = fakeApi({ vouchers: [] });
  const r = await cancelarPaciente({ sb, api, modo: modo() }, corpo(), 'ip');
  assert.equal(r.corpo.ok, true); assert.equal(r.corpo.ja_estava, true); assert.ok(!api.log.some((l) => l[0] === 'DELETE'), 'não chama o cancelamento no Klingo');
  assert.equal(gravou(sb)[0].estado, 'cancelado');
});
await t('conferir: só acerta o que sumiu da lista ativa; o que está ativo fica; sem marcação não abre sessão', async () => {
  const reais = [{ protocolo: 'PM-AAAAAA', chave_cliente: 'chavechavechavechave', filho_id: null, voucher: '1', data: dia(5) }, { protocolo: 'PM-BBBBBB', chave_cliente: 'chavechavechavechave', filho_id: null, voucher: '2', data: dia(6) }, { protocolo: 'PM-CCCCCC', chave_cliente: 'chavechavechavechave', filho_id: 'f9', voucher: '3', data: dia(6) }];
  const sb = fakeSb({ real: reais }), api = fakeApi({ vouchers: [{ id: 2, data: dia(6), hora: '10:00:00' }] });
  const r = await conferirPaciente({ sb, api, modo: modo() }, corpo());
  assert.equal(r.corpo.ok, true); assert.deepEqual(r.corpo.canceladas, ['PM-AAAAAA']); assert.equal(r.corpo.conferidas, 2);
  assert.deepEqual(gravou(sb).map((g) => [g.protocolo, g.estado]), [['PM-AAAAAA', 'cancelado']]);
  const sb2 = fakeSb({ real: [] }), api2 = fakeApi();
  const r2 = await conferirPaciente({ sb: sb2, api: api2, modo: modo() }, corpo());
  assert.equal(r2.corpo.conferidas, 0); assert.equal(api2.log.length, 0);
});
// ---------------------------------------------------------------- agendar pela equipe (painel): marca no Klingo de verdade, ou avisa por quê não marcou
const reqEq = new Request('https://x', { headers: { authorization: 'Bearer abc' } });
const ATEND = { nome: 'Ana', papel: 'atendente', ativo: true };
const corpoEq = (o = {}) => ({ protocolo: 'PM-123456', consulta: 1132, pagador: 'Particular', slot: { data: dia(5), hora: '10:00', profissionalId: '63', unidade: 'Desenvoar' }, ...o });
const sbEq = (o = {}) => fakeSb({ user: { id: 'u1' }, agente: ATEND, ...o });
const marcouNoKlingo = (api) => api.log.some((l) => l[1] === '/agenda/horario');
await t('equipe agenda: marca no Klingo com os dados do cadastro ligado ao pedido, grava e identifica quem marcou', async () => {
  const sb = sbEq(), api = fakeApi({ horarios: [H(dia(5))] });
  const r = await agendarEquipe({ sb, api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.voucher, '9001'); assert.equal(r.corpo.aviso, undefined);
  const post = api.log.find((l) => l[1] === '/agenda/horario'); assert.ok(post, 'POST /agenda/horario');
  assert.equal(post[2].id, `${dia(5)}|63|308|2|10:00`); assert.equal(post[2].plano, 77); assert.equal(post[2].procedimento, '1132'); assert.match(post[2].id_externo, /^premarc-PM-123456-eq\d+$/); assert.equal(post[2].remarcacao, undefined);
  assert.ok(api.log.some((l) => l[1] === '/agenda/reservar' && l[0] === 'POST'), 'reservou antes de marcar');
  const g = gravou(sb)[0]; assert.equal(g.estado, 'marcado'); assert.equal(g.voucher, '9001'); assert.equal(g.titular_id, 't1'); assert.equal(g.por, 'Ana'); assert.equal(g.chave, 'chavechavechavechave'); assert.equal(g.profissional, 'MARIA SOUZA');
  assert.ok(sb.calls.some((x) => x[0] === 'update_pedido' && x[1].agendado_por === 'u1'), 'registra quem agendou no pedido');
  assert.equal(JSON.stringify(gravou(sb)).includes(CPF), false, 'CPF não vai para a gravação');
});
await t('equipe agenda: o CPF e o nascimento vêm do cadastro (servidor), nunca do navegador', async () => {
  const sb = sbEq(), api = fakeApi({ horarios: [H(dia(5))] });
  await agendarEquipe({ sb, api, modo: modo() }, reqEq, corpoEq({ cpf: '11111111111', nascimento: '1990-01-01' }));
  const idRpc = sb.calls.find((x) => x[0] === 'pre_marcacao_identidade_pedido'); assert.deepEqual(idRpc[1], { p_protocolo: 'PM-123456' });
});
await t('equipe agenda: sem login de equipe (ou papel sem permissão) não marca nada', async () => {
  for (const o of [{ agente: null }, { agente: { nome: 'X', papel: 'visitante', ativo: true } }, { user: null }]) {
    const api = fakeApi({ horarios: [H(dia(5))] }), r = await agendarEquipe({ sb: sbEq(o), api, modo: modo() }, reqEq, corpoEq());
    assert.equal(r.corpo.motivo, 'sessao'); assert.equal(api.log.length, 0);
  }
  const api = fakeApi(); const r = await agendarEquipe({ sb: sbEq(), api, modo: modo() }, new Request('https://x'), corpoEq()); assert.equal(r.corpo.motivo, 'sessao'); assert.equal(api.log.length, 0);
});
await t('equipe agenda: com o ambiente de teste ligado não toca no Klingo', async () => {
  const api = fakeApi({ horarios: [H(dia(5))] }), r = await agendarEquipe({ sb: sbEq(), api, modo: modo({ teste: true }) }, reqEq, corpoEq());
  assert.equal(r.corpo.motivo, 'ambiente_teste'); assert.equal(api.log.length, 0);
});
await t('equipe agenda: paciente não identificado / ambíguo -> avisa e NÃO marca', async () => {
  for (const [erro, motivo] of [['nao_identificado', 'paciente_nao_identificado'], ['ambiguo', 'paciente_ambiguo']]) {
    const api = fakeApi({ horarios: [H(dia(5))] }), r = await agendarEquipe({ sb: sbEq({ idPedido: { ok: false, erro } }), api, modo: modo() }, reqEq, corpoEq());
    assert.equal(r.corpo.ok, false); assert.equal(r.corpo.motivo, motivo); assert.ok(r.corpo.mensagem); assert.equal(marcouNoKlingo(api), false); assert.equal(api.log.length, 0);
  }
});
await t('equipe agenda: sem CPF, CPF repetido, criança com o CPF do responsável -> avisa e NÃO marca', async () => {
  const base = { ok: true, titular_id: 't1', filho_id: null, nome: 'Fulano', nascimento: '2018-05-04', cpf: CPF, chave: 'chavechavechavechave' };
  const casos = [[{ ...base, cpf: null }, 'sem_cpf'], [{ ...base, repetido_com: 'Irmão' }, 'cpf_repetido']];
  for (const [idPedido, motivo] of casos) { const api = fakeApi({ horarios: [H(dia(5))] }), r = await agendarEquipe({ sb: sbEq({ idPedido }), api, modo: modo() }, reqEq, corpoEq()); assert.equal(r.corpo.motivo, motivo); assert.equal(api.log.length, 0); }
  const api = fakeApi({ pac: { id: 'P100', dt_nasc: '1985-01-01' }, horarios: [H(dia(5))] });
  const r = await agendarEquipe({ sb: sbEq({ idPedido: { ...base, filho_id: 'f1', cpf_compartilhado: true } }), api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.motivo, 'sem_cpf_proprio'); assert.equal(marcouNoKlingo(api), false);
});
await t('equipe agenda: paciente sem cadastro no Klingo -> avisa e NÃO cria cadastro nem marca', async () => {
  const api = fakeApi({ pac: null, horarios: [H(dia(5))] }), sb = sbEq();
  const r = await agendarEquipe({ sb, api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.ok, false); assert.equal(r.corpo.motivo, 'sem_cadastro_klingo'); assert.equal(chamadasRegistrar(api).length, 0); assert.equal(marcouNoKlingo(api), false); assert.equal(gravou(sb).length, 0);
});
await t('equipe agenda: nascimento não confere com o Klingo -> avisa e NÃO marca', async () => {
  const api = fakeApi({ pac: { id: 'P100', dt_nasc: '1999-09-09' }, horarios: [H(dia(5))] }), r = await agendarEquipe({ sb: sbEq(), api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.motivo, 'nao_confere'); assert.equal(marcouNoKlingo(api), false);
});
await t('equipe agenda: horário que sumiu da agenda -> "horario_ocupado" e NÃO marca; ocupado na hora de marcar solta a reserva', async () => {
  let api = fakeApi({ horarios: [] }); let r = await agendarEquipe({ sb: sbEq(), api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.motivo, 'horario_ocupado'); assert.equal(marcouNoKlingo(api), false);
  api = fakeApi({ horarios: [H(dia(5))], erroHorario: new m.KlingoErro(422, '/agenda/horario', 'horario_ocupado') }); const sb = sbEq();
  r = await agendarEquipe({ sb, api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.motivo, 'horario_ocupado'); assert.ok(api.log.some((l) => l[0] === 'DELETE' && l[1] === '/agenda/reservar'), 'soltou a reserva'); assert.equal(gravou(sb).length, 0);
});
await t('equipe agenda: resposta perdida do Klingo -> "incerto" (não marca de novo e não grava como marcado)', async () => {
  const api = fakeApi({ horarios: [H(dia(5))], erroHorario: new m.KlingoErro(0, '/agenda/horario', 'timeout') }), sb = sbEq();
  const r = await agendarEquipe({ sb, api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.ok, false); assert.equal(r.corpo.motivo, 'incerto'); assert.equal(api.log.filter((l) => l[1] === '/agenda/horario').length, 1); assert.equal(gravou(sb).length, 0);
});
await t('equipe agenda: Klingo marcou mas o registro não gravou -> ok com aviso "registro_pendente" (a equipe é avisada)', async () => {
  const sb = sbEq(), api = fakeApi({ horarios: [H(dia(5))] }); const orig = sb.rpc;
  sb.rpc = async (n, a) => (n === 'pre_marcacao_real_gravar' ? { data: null, error: { message: 'x' } } : orig(n, a));
  const r = await agendarEquipe({ sb, api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.ok, true); assert.equal(r.corpo.aviso, 'registro_pendente'); assert.ok(marcouNoKlingo(api));
});
await t('equipe agenda: já tem marcação ativa neste pedido -> não marca por cima; mesmo horário já marcado por ele -> só acerta o registro', async () => {
  let api = fakeApi({ horarios: [H(dia(5))] }); let r = await agendarEquipe({ sb: sbEq({ real: { estado: 'marcado', voucher: '9000', remarcacoes: 0 } }), api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.motivo, 'ja_marcado_klingo'); assert.equal(api.log.length, 0);
  api = fakeApi({ horarios: [H(dia(5))], vouchers: [{ id: 9005, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456-eq1' }] }); const sb = sbEq();
  r = await agendarEquipe({ sb, api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.ok, true); assert.equal(r.corpo.repetido, true); assert.equal(r.corpo.voucher, '9005'); assert.equal(marcouNoKlingo(api), false); assert.equal(gravou(sb)[0].voucher, '9005');
});
await t('equipe agenda: outro atendimento do paciente no mesmo horário -> avisa e NÃO marca', async () => {
  const api = fakeApi({ horarios: [H(dia(5))], vouchers: [{ id: 1, data: dia(5), hora: '10:00:00', id_externo: 'outro' }] }), r = await agendarEquipe({ sb: sbEq(), api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.motivo, 'ja_tem_marcacao_horario'); assert.equal(marcouNoKlingo(api), false);
});
await t('equipe agenda: pedido cancelado, inexistente ou horário passado -> não marca; primeira consulta/retorno NÃO bloqueiam a equipe', async () => {
  let api = fakeApi({ horarios: [H(dia(5))] });
  assert.equal((await agendarEquipe({ sb: sbEq({ pedido: { protocolo: 'PM-123456', chave_cliente: 'chavechavechavechave', situacao: 'cancelado' } }), api, modo: modo() }, reqEq, corpoEq())).corpo.motivo, 'pedido_cancelado');
  assert.equal((await agendarEquipe({ sb: sbEq({ pedido: null }), api, modo: modo() }, reqEq, corpoEq())).corpo.motivo, 'pedido_nao_encontrado');
  assert.equal((await agendarEquipe({ sb: sbEq(), api, modo: modo() }, reqEq, corpoEq({ slot: { data: dia(-1), hora: '10:00', profissionalId: '63', unidade: '' } }))).corpo.motivo, 'horario_passado');
  assert.equal(api.log.length, 0);
  const sb = sbEq({ regra: { bloqueia: true, motivo: 'primeira_consulta' } }); api = fakeApi({ horarios: [H(dia(5))] });
  const r = await agendarEquipe({ sb, api, modo: modo() }, reqEq, corpoEq()); assert.equal(r.corpo.ok, true); assert.ok(!sb.calls.some((x) => x[0] === 'pre_marcacao_regras'), 'a equipe não passa pela regra do paciente');
});
await t('equipe agenda: consulta só da equipe (fora da API), convênio inativo e plano não resolvido -> avisa e NÃO marca', async () => {
  let api = fakeApi({ horarios: [H(dia(5))] });
  assert.equal((await agendarEquipe({ sb: sbEq({ esps: [] }), api, modo: modo() }, reqEq, corpoEq())).corpo.motivo, 'fora_do_escopo');
  assert.equal((await agendarEquipe({ sb: sbEq({ ativo: false }), api, modo: modo() }, reqEq, corpoEq())).corpo.motivo, 'convenio_inativo');
  assert.equal((await agendarEquipe({ sb: sbEq({ plano: null }), api, modo: modo() }, reqEq, corpoEq())).corpo.motivo, 'plano_nao_resolvido');
  assert.equal(marcouNoKlingo(api), false);
});
await t('equipe agenda: trava de uso (limite) do servidor -> avisa e NÃO marca', async () => {
  const api = fakeApi({ horarios: [H(dia(5))] }), r = await agendarEquipe({ sb: sbEq({ passar: { ok: false, motivo: 'limite' } }), api, modo: modo() }, reqEq, corpoEq());
  assert.equal(r.corpo.ok, false); assert.equal(marcouNoKlingo(api), false);
});

// ---------------------------------------------------------------------------------------------------- primeira consulta (2 blocos), retorno recente, consultas extras
const PRIM = { bloqueia: false, primeira: true, blocos: 2 };
const par = (hora, hora2) => [H(dia(5), hora), H(dia(5), hora2)];
/** api que numera os vouchers (9001, 9002...) e pode recusar o 2º horário */
function apiPar(o = {}) {
  const api = fakeApi(o); let k = 9000; const base = api.chamar;
  api.chamar = async (met, path, op) => {
    if (path === '/agenda/horario' && met === 'POST') {
      api.log.push([met, path, op?.corpo]); k++;
      if (o.falha2 && op.corpo.id_externo.endsWith('-b')) throw new m.KlingoErro(o.erro2 ? 403 : 409, '/agenda/horario', o.erro2 ?? 'horario_ocupado', o.texto2);
      return { voucher: { id: k, data: op.corpo.id.slice(0, 10), hora: op.corpo.id.slice(-5), id_externo: op.corpo.id_externo } };
    }
    return base(met, path, op);
  };
  return api;
}
await t('primeira consulta: reserva e marca os 2 blocos seguidos e guarda os dois vouchers', async () => {
  const sb = fakeSb({ regra: PRIM }), api = apiPar({ horarios: par('10:00', '10:20') });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.hora2, '10:20');
  const posts = api.log.filter((l) => l[1] === '/agenda/horario');
  assert.equal(posts.length, 2); assert.equal(posts[0][2].id_externo, 'premarc-PM-123456'); assert.equal(posts[1][2].id_externo, 'premarc-PM-123456-b'); assert.ok(posts[1][2].id.endsWith('|10:20'));
  const g = gravou(sb)[0]; assert.equal(g.voucher, '9001'); assert.equal(g.voucher2, '9002'); assert.equal(g.hora2, '10:20'); assert.equal(g.id_externo2, 'premarc-PM-123456-b');
});
await t('primeira consulta: sem o bloco seguinte livre (ou a mais de 30 min) não marca nada', async () => {
  for (const lista of [[H(dia(5), '10:00')], par('10:00', '10:40'), [H(dia(5), '10:00'), { ...H(dia(5), '10:20'), unidade: { id: '9', nome: 'Outra' } }], [H(dia(5), '10:00'), { ...H(dia(5), '10:20'), profissional: { id: '64', nome: 'OUTRA' } }]]) {
    const api = apiPar({ horarios: lista });
    const r = await marcarOuRemarcar({ sb: fakeSb({ regra: PRIM }), api, modo: modo() }, corpo(), 'ip', false);
    assert.equal(r.corpo.motivo, 'sem_segundo_bloco'); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
  }
});
await t('primeira consulta (Ludmila): blocos de 30 min valem', async () => {
  const api = apiPar({ horarios: par('10:00', '10:30') });
  const r = await marcarOuRemarcar({ sb: fakeSb({ regra: PRIM }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true); assert.equal(r.corpo.hora2, '10:30');
});
await t('primeira consulta: se o 2º bloco falhar, o 1º é CANCELADO e nada fica gravado como marcado', async () => {
  const sb = fakeSb({ regra: PRIM }), api = apiPar({ horarios: par('10:00', '10:20'), falha2: true });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, false); assert.equal(r.corpo.motivo, 'horario_ocupado'); assert.equal(r.corpo.meio_horario_desfeito, true);
  const del = api.log.find((l) => l[0] === 'DELETE' && l[1] === '/voucher'); assert.ok(del, 'cancelou o 1º'); assert.equal(del[2].id, '9001');
  assert.equal(gravou(sb).length, 0);
});
await t('primeira consulta: 2º horário recusado por outro motivo -> desfaz o 1º, vai para a equipe e o log sai sem dado do paciente', async () => {
  const sb = fakeSb({ regra: PRIM, idt: { ok: true, titular_id: 't1', filho_id: null, nome: 'João Álvares', mae: 'Maria Souza', nascimento: '2018-05-04', cpf: CPF } }), api = apiPar({ horarios: par('10:00', '10:20'), falha2: true, erro2: 'outro', texto2: 'JOAO ALVARES ja possui marcacao' });
  const logs = [], orig = console.error; console.error = (...a) => logs.push(a.join(' '));
  let r; try { r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false); } finally { console.error = orig; }
  assert.equal(r.corpo.motivo, 'regra_clinica'); assert.equal(r.corpo.regra, 'segundo_horario_recusado'); assert.equal(r.corpo.meio_horario_desfeito, true); assert.match(r.corpo.mensagem, /pré-marcação/);
  assert.ok(api.log.some((l) => l[0] === 'DELETE' && l[1] === '/voucher')); assert.equal(gravou(sb).length, 0);
  const linha = logs.find((l) => l.startsWith('klingo_recusa_texto')); assert.match(linha, /2o_horario \[nome\] \[nome\] ja possui marcacao/);
});
await t('paciente novo em consulta de 2 horários TENTA marcar; aceito marca os dois, recusado desmarca o 1º e vai para a equipe', async () => {
  const novo = () => ({ regra: PRIM, idt: { ...idtNovo(), nome: 'Ana Souza Lima' } });
  const ok2 = apiPar({ pac: null, horarios: par('10:00', '10:20') });
  const r1 = await marcarOuRemarcar({ sb: fakeSb(novo()), api: ok2, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r1.corpo.ok, true, JSON.stringify(r1.corpo)); assert.equal(r1.corpo.hora2, '10:20'); assert.equal(chamadasRegistrar(ok2).length, 1);
  const nao = apiPar({ pac: null, horarios: par('10:00', '10:20'), falha2: true, erro2: 'outro' });
  const r2 = await marcarOuRemarcar({ sb: fakeSb(novo()), api: nao, modo: modo() }, corpo({ pessoa: 'f1' }), 'ip', false);
  assert.equal(r2.corpo.regra, 'segundo_horario_recusado', JSON.stringify(r2.corpo));
  assert.ok(nao.log.some((l) => l[0] === 'DELETE' && l[1] === '/voucher'), 'desmarcou o 1º');
});
await t('texto de erro do Klingo para o log: sem CPF, datas, telefone, e-mail nem HTML', async () => {
  const x = m.detalheDoErro(JSON.stringify({ message: 'CPF 529.982.247-25 nascido 04/05/2018 fone (71) 99999-0000 a@b.com ja marcado' }));
  assert.doesNotMatch(x, /\d|@b/); assert.match(x, /ja marcado/); assert.equal(m.detalheDoErro('<html>403</html>'), '');
});
await t('primeira consulta: se nem dá para desfazer o 1º, grava o aviso para a equipe e responde "incerto"', async () => {
  const sb = fakeSb({ regra: PRIM }), api = apiPar({ horarios: par('10:00', '10:20'), falha2: true });
  const base = api.chamar; api.chamar = async (met, path, op) => { if (met === 'DELETE' && path === '/voucher') throw new m.KlingoErro('outro', 'x', 500, false); return base(met, path, op); };
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'incerto'); assert.equal(r.corpo.meio_horario, true); assert.match(gravou(sb)[0].texto, /ATENÇÃO/);
});
await t('quem já foi atendido (sem "primeira") marca 1 bloco só', async () => {
  const api = apiPar({ horarios: par('10:00', '10:20') });
  const r = await marcarOuRemarcar({ sb: fakeSb(), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true); assert.equal(api.log.filter((l) => l[1] === '/agenda/horario').length, 1); assert.equal(r.corpo.hora2, undefined);
});
await t('primeira consulta: toque repetido com os 2 blocos já marcados devolve o que existe, sem marcar de novo', async () => {
  const vouchers = [{ id: 9001, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456' }, { id: 9002, data: dia(5), hora: '10:20:00', id_externo: 'premarc-PM-123456-b' }];
  const api = apiPar({ horarios: par('10:00', '10:20'), vouchers });
  const r = await marcarOuRemarcar({ sb: fakeSb({ regra: PRIM }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true); assert.equal(r.corpo.repetido, true); assert.equal(r.corpo.hora2, '10:20'); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
});
await t('limite diário: toque repetido do MESMO pedido (a vaga dele já conta) não é barrado como "lotado" e não marca de novo', async () => {
  const vouchers = [{ id: 9001, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456' }, { id: 9002, data: dia(5), hora: '10:20:00', id_externo: 'premarc-PM-123456-b' }];
  const api = apiPar({ horarios: par('10:00', '10:20'), vouchers });
  const lotado = { ...PRIM, limite_dia: 2, lotados: [dia(5)] };
  const r = await marcarOuRemarcar({ sb: fakeSb({ regra: lotado }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.repetido, true); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
  const r2 = await marcarOuRemarcar({ sb: fakeSb({ regra: lotado }), api: apiPar({ horarios: par('10:00', '10:20') }), modo: modo() }, corpo(), 'ip', false);   // outro pedido, mesmo dia cheio: barrado
  assert.equal(r2.corpo.motivo, 'primeira_lotada');
});
await t('primeira consulta: só o 1º bloco ficou marcado (queda no meio) -> desfaz e refaz o par inteiro', async () => {
  const vouchers = [{ id: 9001, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456' }];
  const api = apiPar({ horarios: par('10:00', '10:20'), vouchers });
  const r = await marcarOuRemarcar({ sb: fakeSb({ regra: PRIM }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.ok(api.log.some((l) => l[0] === 'DELETE' && l[1] === '/voucher' && l[2].id === '9001'));
  assert.equal(api.log.filter((l) => l[1] === '/agenda/horario').length, 2);
});
await t('remarcar uma primeira consulta de 2 blocos: não remarca (cancela e marca de novo)', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9001', voucher2: '9002', estado: 'marcado', remarcacoes: 0 };
  const api = apiPar({ horarios: par('10:00', '10:20') });
  const r = await marcarOuRemarcar({ sb: fakeSb({ real }), api, modo: modo() }, corpo(), 'ip', true);
  assert.equal(r.corpo.motivo, 'remarcar_dupla'); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
});
await t('cancelar uma primeira consulta cancela os 2 blocos', async () => {
  const real = { chave_cliente: 'chavechavechavechave', titular_id: 't1', filho_id: null, voucher: '9001', voucher2: '9002', estado: 'marcado', remarcacoes: 0 };
  const vouchers = [{ id: 9001, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456' }, { id: 9002, data: dia(5), hora: '10:20:00', id_externo: 'premarc-PM-123456-b' }];
  const sb = fakeSb({ real }), api = fakeApi({ vouchers });
  const r = await cancelarPaciente({ sb, api, modo: modo() }, corpo({ voucher: '1234' }), 'ip');
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo));
  assert.deepEqual(api.log.filter((l) => l[0] === 'DELETE' && l[1] === '/voucher').map((l) => l[2].id), ['9001', '9002']); assert.equal(gravou(sb)[0].estado, 'cancelado');
});
await t('retorno recente: passa as consultas JÁ MARCADAS à regra e devolve "a partir de" quando bloqueia', async () => {
  const vouchers = [{ id: 8000, data: dia(10), hora: '09:00:00', procedimento: { id: 1132, descr: 'CONSULTA PEDIATRIA' }, realizador: { nome: 'MARIA SOUZA' }, id_externo: 'x' }];
  const regra = { bloqueia: true, motivo: 'retorno_recente', ultimo: dia(10), liberada_a_partir: dia(41), origem: 'agendada', limite: 30 };
  const sb = fakeSb({ regra }), api = fakeApi({ horarios: [H(dia(5))], vouchers });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'regra_clinica'); assert.equal(r.corpo.regra, 'retorno_recente'); assert.equal(r.corpo.a_partir_de, dia(41)); assert.equal(r.corpo.ultimo, dia(10)); assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'));
  const ag = sb.calls.find((x) => x[0] === 'pre_marcacao_regras')[1].p_agendadas;
  assert.equal(ag.length, 1); assert.equal(ag[0].data, dia(10)); assert.match(ag[0].procedimento, /^CONSULTA/); assert.equal(ag[0].profissional, 'MARIA SOUZA');
});
await t('checar_medico: devolve "a partir de" (retorno recente) e "blocos" (primeira consulta) sem travar', async () => {
  const api = fakeApi(), b = { ...corpo(), medico: 'Geanne Christina Pinheiro', consulta: 1132 };
  const r = await checarMedico({ sb: fakeSb({ regra: { bloqueia: true, motivo: 'retorno_recente', ultimo: '2026-12-01', liberada_a_partir: '2027-01-01' } }), api, modo: modo() }, b);
  assert.equal(r.corpo.liberado, true); assert.equal(r.corpo.retorno_recente, true); assert.equal(r.corpo.a_partir_de, '2027-01-01'); assert.equal(r.corpo.ultimo, '2026-12-01');
  const r2 = await checarMedico({ sb: fakeSb({ regra: PRIM }), api, modo: modo() }, b);
  assert.equal(r2.corpo.liberado, true); assert.equal(r2.corpo.blocos, 2);
});
await t('limite de primeiras consultas por DIA: dia lotado recusa com "primeira_lotada", sem marcar nada no Klingo', async () => {
  const api = apiPar({ horarios: par('10:00', '10:20') });
  const r = await marcarOuRemarcar({ sb: fakeSb({ regra: { ...PRIM, limite_dia: 2, lotados: [dia(5)] } }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, false); assert.equal(r.corpo.motivo, 'primeira_lotada'); assert.match(r.corpo.mensagem, /limite de primeiras consultas/); assert.equal(r.corpo.dia, dia(5));
  assert.ok(!api.log.some((l) => l[1] === '/agenda/horario'), 'não reserva nada');
});
await t('limite de primeiras consultas por DIA: outro dia cheio não atrapalha; com vaga, marca os 2 blocos normalmente', async () => {
  const api = apiPar({ horarios: par('10:00', '10:20') });
  const r = await marcarOuRemarcar({ sb: fakeSb({ regra: { ...PRIM, limite_dia: 2, lotados: ['2020-01-01', dia(6)] } }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.hora2, '10:20');
});
await t('limite de primeiras consultas por TURNO: manhã lotada recusa horário da manhã; a tarde do mesmo dia passa; e vice-versa', async () => {
  const manha = await marcarOuRemarcar({ sb: fakeSb({ regra: { ...PRIM, limite_dia: 2, lotados: [dia(5) + '/M'] } }), api: apiPar({ horarios: par('10:00', '10:20') }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(manha.corpo.motivo, 'primeira_lotada');
  const tarde = await marcarOuRemarcar({ sb: fakeSb({ regra: { ...PRIM, limite_dia: 2, lotados: [dia(5) + '/M'] } }), api: apiPar({ horarios: par('14:00', '14:20') }), modo: modo() }, corpo({ slot: { data: dia(5), hora: '14:00', profissionalId: '63', unidade: 'Desenvoar' } }), 'ip', false);
  assert.equal(tarde.corpo.ok, true, JSON.stringify(tarde.corpo));
  const tardeCheia = await marcarOuRemarcar({ sb: fakeSb({ regra: { ...PRIM, limite_dia: 2, lotados: [dia(5) + '/T'] } }), api: apiPar({ horarios: par('14:00', '14:20') }), modo: modo() }, corpo({ slot: { data: dia(5), hora: '14:00', profissionalId: '63', unidade: 'Desenvoar' } }), 'ip', false);
  assert.equal(tardeCheia.corpo.motivo, 'primeira_lotada');
  const manhaLivre = await marcarOuRemarcar({ sb: fakeSb({ regra: { ...PRIM, limite_dia: 2, lotados: [dia(5) + '/T'] } }), api: apiPar({ horarios: par('10:00', '10:20') }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(manhaLivre.corpo.ok, true, JSON.stringify(manhaLivre.corpo));
});
await t('checar_medico: devolve os dias/turnos lotados de primeira consulta (e só valores válidos)', async () => {
  const api = fakeApi(), b = { ...corpo(), medico: 'Geanne Christina Pinheiro', consulta: 1132 };
  const r = await checarMedico({ sb: fakeSb({ regra: { ...PRIM, limite_dia: 2, lotados: ['2027-01-10', '2027-01-11/M', '2027-01-12/T', 'amanhã', 'lixo', '2027-02', '2027-02-15/X'] } }), api, modo: modo() }, b);
  assert.equal(r.corpo.liberado, true); assert.equal(r.corpo.blocos, 2); assert.deepEqual(r.corpo.lotados, ['2027-01-10', '2027-01-11/M', '2027-01-12/T']);
  const r2 = await checarMedico({ sb: fakeSb({ regra: PRIM }), api, modo: modo() }, b);
  assert.deepEqual(r2.corpo.lotados, []);
});
await t('primeira consulta de 1 bloco (Geanne): marca só 1 horário, grava `primeira` e respeita o limite por dia', async () => {
  const UM = { bloqueia: false, primeira: true, blocos: 1 };
  const sb = fakeSb({ regra: UM }), api = apiPar({ horarios: par('10:00', '10:20') });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.ok(!r.corpo.hora2);
  assert.equal(api.log.filter((l) => l[1] === '/agenda/horario').length, 1);
  const g = gravou(sb)[0]; assert.equal(g.primeira, true); assert.ok(!g.voucher2);
  const cheio = await marcarOuRemarcar({ sb: fakeSb({ regra: { ...UM, limite_dia: 2, lotados: [dia(5)] } }), api: apiPar({ horarios: par('10:00', '10:20') }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(cheio.corpo.motivo, 'primeira_lotada');
});
await t('quem não é primeira vez (sem "primeira") não grava `primeira`', async () => {
  const sb = fakeSb(), api = apiPar({ horarios: par('10:00', '10:20') });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true); assert.ok(!('primeira' in gravou(sb)[0]));
});
await t('checar_medico com 1 bloco: devolve primeira, blocos 1 e os dias lotados (também no retorno recente)', async () => {
  const api = fakeApi(), b = { ...corpo(), medico: 'Geanne Christina Pinheiro', consulta: 1132 };
  const r = await checarMedico({ sb: fakeSb({ regra: { bloqueia: false, primeira: true, blocos: 1, limite_dia: 2, lotados: ['2027-01-05'] } }), api, modo: modo() }, b);
  assert.equal(r.corpo.liberado, true); assert.equal(r.corpo.primeira, true); assert.equal(r.corpo.blocos, 1); assert.deepEqual(r.corpo.lotados, ['2027-01-05']);
  const rr = await checarMedico({ sb: fakeSb({ regra: { bloqueia: true, motivo: 'retorno_recente', ultimo: '2026-12-01', liberada_a_partir: '2027-01-01', primeira: true, blocos: 1, lotados: ['2027-01-05'] } }), api, modo: modo() }, b);
  assert.equal(rr.corpo.blocos, 1); assert.deepEqual(rr.corpo.lotados, ['2027-01-05']);
});
// ===== Regras da reunião de 16/12/2026 (v1.7): restrições por médica, limite por convênio, aviso do retorno e neuropediatria em 2 horários =====
const marcou = (api) => api.log.some((l) => l[1] === '/agenda/horario');
await t('restrições da médica (idade, convênio, só particular, antecedência): vão para a pré-marcação com aviso e NÃO marcam', async () => {
  const casos = [
    [{ bloqueia: true, motivo: 'idade', idade: 15, min: null, max: 13, primeira: true }, /primeira consulta com esta médica é para pacientes até 13 anos/],
    [{ bloqueia: true, motivo: 'idade', idade: 18, min: null, max: 17 }, /atende pacientes até 17 anos/],
    [{ bloqueia: true, motivo: 'idade', idade: 0, min: 1, max: null }, /a partir de 1 ano/],
    [{ bloqueia: true, motivo: 'idade', idade: 1, min: 2, max: null }, /a partir de 2 anos/],
    [{ bloqueia: true, motivo: 'adulto_particular', a_partir_de: 18 }, /adultos \(a partir de 18 anos\) somente no particular/],
    [{ bloqueia: true, motivo: 'so_particular' }, /somente particular/],
    [{ bloqueia: true, motivo: 'convenio_nao_atendido', operadora: 'CASSI' }, /não atende o convênio Cassi/],
    [{ bloqueia: true, motivo: 'convenio_fora_da_lista', operadora: 'BRADESCO SAUDE' }, /Bradesco Saude não está entre eles/],
    [{ bloqueia: true, motivo: 'antecedencia', dias: 10, liberada_a_partir: '2027-01-02', operadora: 'CENTRAL NACIONAL UNIMED' }, /Central Nacional Unimed.*pelo menos 10 dias de antecedência \(a partir de 02\/01\/2027\)/],
  ];
  for (const [restr, re] of casos) {
    const api = fakeApi({ horarios: [H(dia(5))] }), sb = fakeSb({ restr });
    const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
    assert.equal(r.corpo.motivo, 'regra_clinica', JSON.stringify(r.corpo)); assert.equal(r.corpo.regra, restr.motivo); assert.match(r.corpo.mensagem, re); assert.match(r.corpo.mensagem, /pré-marcação/);
    assert.ok(!marcou(api), 'não marca'); assert.equal(gravou(sb).length, 0);
  }
});
await t('restrições: a função recebe médica, convênio, dia escolhido e se é a primeira vez (o CPF só vai ao banco, nunca ao Klingo)', async () => {
  const api = fakeApi({ horarios: [H(dia(5))] }), sb = fakeSb({ regra: { bloqueia: false, primeira: true, blocos: 1 } });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ pagador: 'CASSI#12' }), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo));
  const a = sb.calls.find((x) => x[0] === 'medico_restricoes_checar')[1];
  assert.equal(a.p_medico, 'MARIA SOUZA'); assert.equal(a.p_pagador, 'CASSI#12'); assert.equal(a.p_data, dia(5)); assert.equal(a.p_primeira, true); assert.equal(a.p_nasc, '2018-05-04');
  const ordem = sb.calls.map((x) => x[0]); assert.ok(ordem.indexOf('pre_marcacao_regras') < ordem.indexOf('medico_restricoes_checar'));
});
await t('restrições: erro ou função ausente no banco NÃO derruba a marcação (segue sem as restrições)', async () => {
  const api = fakeApi({ horarios: [H(dia(5))] });
  const r = await marcarOuRemarcar({ sb: fakeSb({ restrErro: { message: 'x' } }), api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.ok(marcou(api));
});
await t('limite de pacientes por convênio no dia: lotado devolve "convenio_lotado" (escolhe outro dia); toque repetido do mesmo pedido não é barrado', async () => {
  const lotado = { bloqueia: true, motivo: 'convenio_lotado', max: 1, dia: dia(5), operadora: 'CAMED SAUDE' };
  const api = fakeApi({ horarios: [H(dia(5))] }), sb = fakeSb({ restr: lotado });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.motivo, 'convenio_lotado'); assert.equal(r.corpo.dia, dia(5)); assert.match(r.corpo.mensagem, /limite de pacientes deste convênio/); assert.ok(!marcou(api)); assert.equal(gravou(sb).length, 0);
  const vouchers = [{ id: 9001, data: dia(5), hora: '10:00:00', id_externo: 'premarc-PM-123456' }];
  const api2 = fakeApi({ horarios: [H(dia(5))], vouchers });
  const r2 = await marcarOuRemarcar({ sb: fakeSb({ restr: lotado }), api: api2, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r2.corpo.ok, true, JSON.stringify(r2.corpo)); assert.equal(r2.corpo.repetido, true); assert.ok(!marcou(api2));
});
await t('retorno da médica que atende antes de 30 dias: marca, devolve o aviso do valor e grava no histórico do pedido', async () => {
  const pago = { bloqueia: false, aviso: { tipo: 'retorno_pago', dias: 20, ultimo: '2026-11-25', de: 16, ate: 30, valor: 100 } };
  const api = fakeApi({ horarios: [H(dia(5))] }), sb = fakeSb({ restr: pago });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.match(r.corpo.aviso_retorno, /de 16 a 30 dias.*R\$ 100,00.*recepção/); assert.equal(r.corpo.aviso, undefined);
  assert.match(gravou(sb)[0].texto, /AVISO AO PACIENTE: Retorno de 16 a 30 dias/);
  const gratis = { bloqueia: false, aviso: { tipo: 'retorno_gratis', dias: 9, ultimo: '2026-12-01', gratis_dias: 15 } };
  const r2 = await marcarOuRemarcar({ sb: fakeSb({ restr: gratis }), api: fakeApi({ horarios: [H(dia(5))] }), modo: modo() }, corpo(), 'ip', false);
  assert.match(r2.corpo.aviso_retorno, /até 15 dias.*sem custo/);
  const r3 = await marcarOuRemarcar({ sb: fakeSb(), api: fakeApi({ horarios: [H(dia(5))] }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(r3.corpo.aviso_retorno, undefined);
});
await t('consulta que ocupa 2 horários SEMPRE (neuropediatra da Dra. Ludmila): quem NÃO é primeira vez marca os 2 blocos, sem gravar `primeira`', async () => {
  const sb = fakeSb({ regra: { bloqueia: false, blocos: 2 } }), api = apiPar({ horarios: par('10:00', '10:30') });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo(), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(r.corpo.hora2, '10:30'); assert.equal(r.corpo.primeira_consulta, false);
  assert.equal(api.log.filter((l) => l[1] === '/agenda/horario').length, 2);
  const g = gravou(sb)[0]; assert.ok(g.voucher2); assert.ok(!g.primeira); assert.match(g.texto, /^Consulta marcada no Klingo pelo paciente \(2 blocos seguidos\)/);
  const sem = await marcarOuRemarcar({ sb: fakeSb({ regra: { bloqueia: false, blocos: 2 } }), api: apiPar({ horarios: [H(dia(5), '10:00')] }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(sem.corpo.motivo, 'sem_segundo_bloco');   // sem o bloco seguinte livre, nada é marcado
  const prim = await marcarOuRemarcar({ sb: fakeSb({ regra: PRIM }), api: apiPar({ horarios: par('10:00', '10:20') }), modo: modo() }, corpo(), 'ip', false);
  assert.equal(prim.corpo.primeira_consulta, true);   // primeira consulta continua marcada como primeira
});
await t('checar_medico: restrição vira "liberado: false" com aviso curto; o retorno da Dra. Ludmila só traz o aviso do valor; 2 blocos sem ser primeira vez', async () => {
  const api = fakeApi(), b = { ...corpo(), medico: 'Fabio Silveira Matos', consulta: 1132, pagador: 'CASSI#12' };
  const r = await checarMedico({ sb: fakeSb({ restr: { bloqueia: true, motivo: 'convenio_nao_atendido', operadora: 'CASSI' } }), api, modo: modo() }, b);
  assert.equal(r.corpo.liberado, false); assert.equal(r.corpo.regra, 'convenio_nao_atendido'); assert.match(r.corpo.mensagem, /não atende o convênio Cassi/); assert.doesNotMatch(r.corpo.mensagem, /segue como pré-marcação/);
  const sb2 = fakeSb({ restr: { bloqueia: false } }); await checarMedico({ sb: sb2, api, modo: modo() }, b);
  assert.equal(sb2.calls.find((x) => x[0] === 'medico_restricoes_checar')[1].p_pagador, 'CASSI#12');
  const av = await checarMedico({ sb: fakeSb({ restr: { bloqueia: false, aviso: { tipo: 'retorno_pago', dias: 20, de: 16, ate: 30, valor: 100 } } }), api, modo: modo() }, b);
  assert.equal(av.corpo.liberado, true); assert.match(av.corpo.aviso, /R\$ 100,00/);
  const dois = await checarMedico({ sb: fakeSb({ regra: { bloqueia: false, blocos: 2 } }), api, modo: modo() }, b);
  assert.equal(dois.corpo.liberado, true); assert.equal(dois.corpo.blocos, 2); assert.equal(dois.corpo.primeira, false); assert.deepEqual(dois.corpo.lotados, []);
  const lot = await checarMedico({ sb: fakeSb({ restr: { bloqueia: true, motivo: 'convenio_lotado' } }), api, modo: modo() }, b);
  assert.equal(lot.corpo.liberado, true);   // limite do dia só vale com o dia escolhido: não trava na escolha da médica
  const prim = await checarMedico({ sb: fakeSb({ regra: { bloqueia: true, motivo: 'primeira_consulta', dias: 365 }, restr: { bloqueia: true, motivo: 'so_particular' } }), api, modo: modo() }, b);
  assert.equal(prim.corpo.regra, 'primeira_consulta');   // a regra da primeira consulta vem antes
});
await t('consultas extras só da pré-marcação (config) liberam a marcação sem mexer nas especialidades do WhatsApp', async () => {
  const sb = fakeSb({ esps: [] }), orig = sb.from;
  sb.from = (tb) => tb === 'config' ? q({ valor: '{"416":"225120","1471":"225165"}' }) : orig(tb);
  const api = fakeApi({ horarios: [H(dia(5))] });
  const r = await marcarOuRemarcar({ sb, api, modo: modo() }, corpo({ consulta: 416 }), 'ip', false);
  assert.equal(r.corpo.ok, true, JSON.stringify(r.corpo)); assert.equal(api.log.find((l) => l[0] === 'horarios' || l[0] === undefined)?.[1]?.especialidade ?? '225120', '225120');
  const r2 = await marcarOuRemarcar({ sb, api: fakeApi({ horarios: [H(dia(5))] }), modo: modo() }, corpo({ consulta: 999 }), 'ip', false);
  assert.equal(r2.corpo.motivo, 'fora_do_escopo');
});

console.log(`\n${n} testes passaram`);
