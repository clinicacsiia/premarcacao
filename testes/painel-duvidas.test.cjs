// Tela painel/duvidas: lista, aprovar com "vale até", testar uma pergunta e aceitar/recusar. Sem internet: fetch simulado.
// Rodar: cd testes && npm i --no-save jsdom@24 && node painel-duvidas.test.cjs
const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');
const { JSDOM } = require('jsdom');
const raiz = path.join(__dirname, '..', 'painel', 'duvidas');
const html = fs.readFileSync(path.join(raiz, 'index.html'), 'utf8').replace(/<script src=[^>]*><\/script>/, '');
const js = fs.readFileSync(path.join(raiz, 'duvidas.js'), 'utf8');
const esperar = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function abrir({ logado = true, respostas }) {
  const dom = new JSDOM(html, { url: 'https://clinicacsiia.github.io/premarcacao/painel/duvidas/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; const chamadas = [];
  if (logado) w.localStorage.setItem('painel_sessao_v1', JSON.stringify({ access: 'tok', refresh: 'r', exp: Date.now() + 3600e3 }));
  w.confirm = () => true; w.scrollTo = () => {};
  w.fetch = async (url, o) => {
    const corpo = JSON.parse(o.body); const nome = url.split('/').pop(); chamadas.push({ nome, corpo, auth: o.headers.Authorization });
    const r = respostas[nome]; const d = typeof r === 'function' ? r(corpo) : r;
    return { ok: !d || !d.__erro, status: d && d.__erro ? 400 : 200, json: async () => (d && d.__erro ? { message: d.__erro } : d) };
  };
  w.eval(js); await esperar(); return { w, chamadas, $: (s) => w.document.querySelector(s) };
}
const cand = { id: 'a1', pergunta: 'Vocês aceitam Amil?', resposta: 'Aceitamos sim. Custa R$ 450,00.', categoria: 'convenio', status: 'candidata', origem: 'historico', alertas: ['valor'], valida_ate: null, aceitas: 0, editadas: 0, recusadas: 0 };
const resumo = { candidata: 1, aprovada: 2, revisar: 0, rejeitada: 0, arquivada: 0, vencidas: 0, aceitas: 5, editadas: 1, recusadas: 1 };

(async () => {
  // sem login: mostra o aviso e não chama nada
  let t = await abrir({ logado: false, respostas: {} });
  assert.equal(t.$('#semLogin').hidden, false); assert.equal(t.$('#app').hidden, true); assert.equal(t.chamadas.length, 0);

  // lista a revisar, com aviso de valor, usando o login do painel
  let aprovado = false;
  t = await abrir({ respostas: { kb_listar: () => ({ total: 1, itens: aprovado ? [] : [cand] }), kb_resumo: resumo,
    kb_curar: (c) => (c.p_valida_ate ? { ok: true } : { __erro: 'Esta resposta tem data ou valor (valor). Informe até quando ela vale ou tire isso do texto.' }) } });
  assert.equal(t.chamadas[0].auth, 'Bearer tok'); assert.equal(t.chamadas[0].corpo.p_status, 'candidata');
  assert.equal(t.w.document.querySelectorAll('#lista li').length, 1);
  assert.ok(t.$('#lista').textContent.includes('tem valor: informe até quando vale'));
  assert.ok(t.$('#resumo').textContent.includes('2 aprovadas'));

  // aprovar sem validade: o banco recusa e a mensagem aparece
  [...t.w.document.querySelectorAll('#lista button')].find((b) => b.textContent === 'Aprovar').click(); await esperar();
  assert.equal(t.$('#aviso').hidden, false); assert.ok(t.$('#aviso').textContent.includes('Informe até quando'));
  // com validade e texto editado: manda o texto editado e recarrega
  const ta = t.w.document.querySelectorAll('#lista textarea')[1]; ta.value = 'Aceitamos Amil. Valor de dezembro: R$ 450,00.';
  t.w.document.querySelector('#lista input[type=date]').value = '2027-01-31'; aprovado = true;
  [...t.w.document.querySelectorAll('#lista button')].find((b) => b.textContent === 'Aprovar').click(); await esperar();
  const cur = t.chamadas.filter((c) => c.nome === 'kb_curar').pop().corpo;
  assert.deepEqual([cur.p_id, cur.p_acao, cur.p_resposta, cur.p_valida_ate], ['a1', 'aprovar', 'Aceitamos Amil. Valor de dezembro: R$ 450,00.', '2027-01-31']);
  assert.equal(t.$('#vazio').hidden, false);

  // testar uma pergunta: sugestão gerada, aceitar registra feedback
  t = await abrir({ respostas: { kb_listar: { total: 0, itens: [] }, kb_resumo: resumo,
    'rag-duvidas': { ok: true, modo: 'gerada', sugestao: 'Aceitamos sim o convênio Amil.', fontes: [{ id: 'f1', pergunta: 'Aceita Amil?', score: 0.9, confianca: 'alta' }] },
    kb_feedback: { ok: true, candidata_nova: null, mandada_para_revisao: false } } });
  t.$('#pergunta').value = 'vcs aceitam amil?'; t.$('#btSugerir').click(); await esperar();
  assert.equal(t.$('#sugestao').hidden, false); assert.equal(t.$('#sugTexto').value, 'Aceitamos sim o convênio Amil.');
  assert.ok(t.$('#sugFonte').textContent.includes('Aceita Amil?'));
  t.$('#btRecusar').click(); await esperar();
  const fb = t.chamadas.filter((c) => c.nome === 'kb_feedback').pop().corpo;
  assert.deepEqual([fb.p_duvida, fb.p_acao, fb.p_texto_final], ['f1', 'recusou', null]);
  assert.equal(t.$('#sugestao').hidden, true);

  // sem resposta aprovada: botões travados
  t = await abrir({ respostas: { kb_listar: { total: 0, itens: [] }, kb_resumo: resumo, 'rag-duvidas': { ok: true, modo: 'sem_resposta', sugestao: null, fontes: [] } } });
  t.$('#pergunta').value = 'qual a cor do céu'; t.$('#btSugerir').click(); await esperar();
  assert.equal(t.$('#btAceitar').disabled, true); assert.ok(t.$('#sugModo').textContent.includes('Não há resposta aprovada'));
  console.log('OK: painel-duvidas passou');
})().catch((e) => { console.error(e); process.exit(1); });
