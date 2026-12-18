// Lembretes de prazo da pré-marcação (n8n): confere o fluxo para importar e o SQL de apoio.
// Rodar: node testes/pre-marcacao-lembretes-n8n.test.cjs
const fs = require('fs'), assert = require('node:assert/strict');
const R = __dirname + '/../';
const flux = JSON.parse(fs.readFileSync(R + 'n8n/lembretes-pre-marcacao.json', 'utf8'));
const sql = fs.readFileSync(R + 'supabase/pre-marcacao-lembretes-n8n.sql', 'utf8');
let n = 0; const t = (nome, f) => { try { f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.message); process.exitCode = 1; } };
const nomes = flux.nodes.map((x) => x.name);

t('fluxo: começa no agendador de 5 minutos e todas as ligações apontam para nós que existem', () => {
  assert.equal(flux.nodes[0].type, 'n8n-nodes-base.scheduleTrigger'); assert.equal(flux.nodes[0].parameters.rule.interval[0].minutesInterval, 5);
  for (const [de, v] of Object.entries(flux.connections)) { assert.ok(nomes.includes(de), de); for (const l of v.main[0]) assert.ok(nomes.includes(l.node), l.node); }
  assert.equal(new Set(flux.nodes.map((x) => x.id)).size, flux.nodes.length);
});
t('fluxo: chama as duas funções do banco que existem no SQL, nesta ordem (buscar -> enviar -> marcar)', () => {
  const urls = flux.nodes.filter((x) => x.type === 'n8n-nodes-base.httpRequest').map((x) => x.parameters.url);
  assert.match(urls[0], /rpc\/pre_marcacao_lembretes_pendentes$/); assert.match(urls[1], /rpc\/pre_marcacao_lembrete_marcar$/);
  assert.match(sql, /function public\.pre_marcacao_lembretes_pendentes\(p_segredo text\)/); assert.match(sql, /function public\.pre_marcacao_lembrete_marcar\(p_segredo text, p_id uuid, p_tipo text\)/);
  const ordem = ['Quem precisa de lembrete agora', 'ENVIAR WHATSAPP (trocar este nó)', 'Marcar como enviado']; let atual = 'Configuração (preencher)';
  for (const prox of ordem) { assert.equal(flux.connections[atual].main[0][0].node, prox); atual = prox; }
});
t('fluxo: segurança — sem chave/segredo reais no arquivo e o envio é um nó que FALHA até ser trocado (nada é marcado sem enviar)', () => {
  const txt = JSON.stringify(flux);
  assert.match(txt, /COLE_AQUI_O_MESMO_SEGREDO/); assert.doesNotMatch(txt, /eyJ[A-Za-z0-9_-]{20,}|sb_publishable_/);
  assert.equal(flux.nodes.find((x) => x.name.startsWith('ENVIAR WHATSAPP')).type, 'n8n-nodes-base.stopAndError'); assert.equal(flux.active, false);
});
t('SQL: segredo obrigatório (mínimo 16 caracteres), só pedido do paciente (fila novo, com pendência, não teste, não vencido)', () => {
  assert.match(sql, />= 16 and p_segredo is not distinct from/);
  assert.match(sql, /t\.tipo = 'pre_marcacao' and t\.situacao = 'aguardando_equipe' and t\.fila = 'novo' and t\.origem <> 'teste'/);
  assert.match(sql, /array_length\(t\.pendencias, 1\), 0\) > 0/); assert.match(sql, /t\.vence_em > now\(\)/);
});
t('SQL: avisos de 6 h (usa pre_marcacao_whatsapp_aviso_horas) e de 1 h; nunca repete (chave primária pedido+tipo)', () => {
  assert.match(sql, /pre_marcacao_whatsapp_aviso_horas'\), 6\)/); assert.match(sql, /pre_marcacao_lembrete_final_horas'\), 1\)/);
  assert.match(sql, /primary key \(pre_marcacao_id, tipo\)/); assert.match(sql, /on conflict do nothing/);
});
t('SQL: o texto manda voltar ao link e completar, avisa que não garante o horário e que o prazo cancela', () => {
  assert.match(sql, /Completar agora\*: https:\/\/clinicacsiia\.github\.io\/premarcacao\//); assert.match(sql, /não garante o horário/); assert.match(sql, /é cancelado e será preciso fazer uma nova/);
  assert.match(sql, /Falta cerca de 1 hora/);
});
console.log(n + ' testes ok');
