/* Base de dúvidas dos pacientes (curadoria + teste da sugestão).
   FLUXOGRAMA: entrada (login do painel guardado no aparelho; cliques) -> validação (o banco confere admin/atendente ativo em toda chamada; aqui só se evita enviar o que é inválido)
   -> processamento (lista por situação; edita; testa uma pergunta pela função rag-duvidas) -> persistência (kb_curar, kb_criar, kb_feedback, kb_minerar_historico)
   -> saída (listas, sugestão, avisos). Sem innerHTML: todo texto vindo do banco entra por textContent. Nada de paciente fica no armazenamento do navegador. */
(function () {
  'use strict';
  const SB = 'https://nrvuynjwcgwpjdptkiay.supabase.co', KEY = 'sb_publishable_e2GK1YGEj06STa_ESCevow_nvtATB-y';
  const K_SESSAO = 'painel_sessao_v1';   // o mesmo login do painel
  const ABAS = [['candidata', 'Para revisar'], ['aprovada', 'Aprovadas'], ['revisar', 'Em revisão'], ['rejeitada', 'Rejeitadas'], ['arquivada', 'Arquivadas']];
  const S = { aba: 'candidata', busca: '', itens: [], total: 0, sug: null, ocupado: false };

  const $ = (s) => document.querySelector(s);
  const h = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [n, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (n === 'class') e.className = v; else if (n === 'value') e.value = v; else if (n.startsWith('on')) e.addEventListener(n.slice(2), v); else e.setAttribute(n, v === true ? '' : v);
    }
    for (const c of kids.flat()) { if (c === null || c === undefined || c === false) continue; e.append(c && c.nodeType ? c : document.createTextNode(String(c))); }
    return e;
  };
  const sessao = () => { try { const s = JSON.parse(localStorage.getItem(K_SESSAO)); return s && s.access && s.exp > Date.now() + 15e3 ? s : null; } catch { return null; } };
  const toast = (t) => { const e = h('div', { class: 'toast' }, t); $('#toasts').append(e); setTimeout(() => e.remove(), 4000); };
  const aviso = (t, erro) => { const e = $('#aviso'); e.textContent = t || ''; e.hidden = !t; e.className = 'aviso' + (erro ? ' erro' : ''); };
  const hoje = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Bahia' }).slice(0, 10);

  async function chamar(url, corpo) {
    const s = sessao();
    if (!s) { expirou(); throw new Error('Sua sessão acabou. Abra o painel para renovar o login.'); }
    const r = await fetch(url, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + s.access, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo || {}) });
    let d = null; try { d = await r.json(); } catch { /* corpo vazio */ }
    if (!r.ok) {
      const msg = (d && (d.message || d.erro)) || '';
      throw new Error(r.status === 401 || r.status === 403 ? 'Sem acesso. ' + (msg === 'Apenas administradores.' ? msg : 'Entre de novo no painel.') : msg || 'Não foi possível agora. Tente de novo.');
    }
    return d;
  }
  const rpc = (nome, args) => chamar(`${SB}/rest/v1/rpc/${nome}`, args);

  function expirou() { $('#app').hidden = true; $('#semLogin').hidden = false; }

  /* ---------- lista ---------- */
  async function carregar() {
    try {
      const [lista, resumo] = await Promise.all([rpc('kb_listar', { p_status: S.aba, p_busca: S.busca || null, p_limite: 100, p_offset: 0 }), rpc('kb_resumo')]);
      S.itens = lista.itens || []; S.total = lista.total || 0; S.resumo = resumo; aviso('');
    } catch (e) { aviso(e.message, true); return; }
    desenhar();
  }

  function desenharAbas() {
    const box = $('#abas'); box.textContent = '';
    for (const [k, nome] of ABAS) {
      const n = S.resumo ? S.resumo[k] : null;
      box.append(h('button', { type: 'button', role: 'tab', 'aria-selected': String(S.aba === k), onclick: () => { S.aba = k; carregar(); } }, nome + (n === null || n === undefined ? '' : ` (${n})`)));
    }
    const r = S.resumo;
    $('#resumo').textContent = r ? `${r.aprovada} aprovadas · aceitas ${r.aceitas} · recusadas ${r.recusadas}${r.vencidas ? ` · ${r.vencidas} vencidas` : ''}` : '';
  }

  function cartao(d) {
    const perg = h('textarea', { rows: '2', maxlength: '600', 'aria-label': 'Pergunta' }); perg.value = d.pergunta;
    const resp = h('textarea', { rows: '4', maxlength: '3000', 'aria-label': 'Resposta' }); resp.value = d.resposta;
    const cat = h('input', { type: 'text', maxlength: '40', 'aria-label': 'Categoria', placeholder: 'convenio, valores, horario…' }); cat.value = d.categoria || 'geral';
    const val = h('input', { type: 'date', 'aria-label': 'Vale até', min: hoje() }); val.value = d.valida_ate || '';
    const chips = h('div', { class: 'chips' },
      (d.alertas || []).map((a) => h('span', { class: 'chip' }, `tem ${a}: informe até quando vale`)),
      d.origem === 'sugestao_editada' ? h('span', { class: 'chip ok' }, 'editada por atendente') : null,
      d.status === 'aprovada' ? h('span', { class: 'chip ok' }, `aceitas ${d.aceitas} · editadas ${d.editadas} · recusadas ${d.recusadas}`) : null,
      d.status === 'revisar' ? h('span', { class: 'chip' }, `recusada ${d.recusadas}× (aceita ${d.aceitas}×)`) : null);
    const agir = (acao, ok) => async () => {
      if (S.ocupado) return; S.ocupado = true;
      try { await rpc('kb_curar', { p_id: d.id, p_acao: acao, p_pergunta: perg.value, p_resposta: resp.value, p_categoria: cat.value, p_valida_ate: val.value || null }); toast(ok); await carregar(); }
      catch (e) { aviso(e.message, true); window.scrollTo({ top: 0, behavior: 'smooth' }); }
      finally { S.ocupado = false; }
    };
    const bts = d.status === 'aprovada'
      ? [h('button', { class: 'bt prim', type: 'button', onclick: agir('aprovar', 'Salvo.') }, 'Salvar alterações'), h('button', { class: 'bt perigo', type: 'button', onclick: agir('arquivar', 'Arquivada.') }, 'Tirar da base')]
      : d.status === 'candidata' || d.status === 'revisar'
        ? [h('button', { class: 'bt prim', type: 'button', onclick: agir('aprovar', 'Aprovada. Já vale para as sugestões.') }, 'Aprovar'), h('button', { class: 'bt perigo', type: 'button', onclick: agir('rejeitar', 'Rejeitada.') }, 'Rejeitar')]
        : [h('button', { class: 'bt sec', type: 'button', onclick: agir('reabrir', 'Voltou para revisar.') }, 'Reabrir')];
    return h('li', null, h('label', null, 'Pergunta do paciente'), perg, h('label', null, 'Resposta que a clínica dá'), resp, chips,
      h('div', { class: 'grade2' }, h('div', null, h('label', null, 'Categoria'), cat), h('div', null, h('label', null, 'Vale até (se tem data ou valor)'), val)),
      h('div', { class: 'linha' }, bts));
  }

  function desenhar() {
    desenharAbas();
    const ul = $('#lista'); ul.textContent = '';
    for (const d of S.itens) ul.append(cartao(d));
    $('#vazio').hidden = S.itens.length > 0;
    if (S.total > S.itens.length) ul.append(h('li', { class: 'mudo' }, `Mostrando ${S.itens.length} de ${S.total}. Use a busca para achar as outras.`));
  }

  /* ---------- teste da sugestão ---------- */
  async function sugerir() {
    const texto = $('#pergunta').value.trim();
    if (texto.length < 3) { toast('Escreva a dúvida do paciente.'); return; }
    $('#btSugerir').disabled = true; $('#btSugerir').textContent = 'Buscando…';
    try {
      const r = await chamar(`${SB}/functions/v1/rag-duvidas`, { mensagem: texto });
      S.sug = r; $('#sugestao').hidden = false;
      const fonte = r.fontes && r.fontes[0];
      $('#sugTexto').value = r.sugestao || '';
      $('#sugModo').textContent = r.modo === 'gerada' ? 'Rascunho feito com as respostas aprovadas. Confira antes de enviar.'
        : r.modo === 'trecho' ? 'Resposta aprovada mais parecida, sem adaptação. Confira se serve para esta pergunta.'
          : 'Não há resposta aprovada que cubra esta pergunta. Responda manualmente e, se for uma dúvida que se repete, cadastre em “+ Nova dúvida”.';
      $('#sugFonte').textContent = fonte ? `Baseada em: “${fonte.pergunta}” (semelhança ${fonte.confianca}).` : '';
      for (const id of ['#btAceitar', '#btEditou', '#btRecusar']) $(id).disabled = !r.sugestao;
      aviso('');
    } catch (e) { aviso(e.message, true); }
    finally { $('#btSugerir').disabled = false; $('#btSugerir').textContent = 'Sugerir resposta'; }
  }

  async function registrar(acao) {
    const f = S.sug && S.sug.fontes && S.sug.fontes[0]; if (!f) return;
    const texto = $('#sugTexto').value.trim();
    try {
      if (acao !== 'recusou') { try { await navigator.clipboard.writeText(texto); } catch { /* sem permissão: a atendente copia à mão */ } }
      const r = await rpc('kb_feedback', { p_duvida: f.id, p_acao: acao, p_texto_final: acao === 'editou' ? texto : null, p_conversa: null });
      toast(acao === 'aceitou' ? 'Aceita e copiada.' : acao === 'editou' ? (r.candidata_nova ? 'Copiada. Seu texto foi para revisão.' : 'Copiada.') : r.mandada_para_revisao ? 'Registrado. Essa resposta foi para revisão.' : 'Registrado.');
      $('#sugestao').hidden = true; S.sug = null; await carregar();
    } catch (e) { aviso(e.message, true); }
  }

  /* ---------- nova dúvida e mineração ---------- */
  function novaDuvida() {
    if ($('#formNova')) { $('#formNova').remove(); return; }
    const p = h('textarea', { rows: '2', maxlength: '600', 'aria-label': 'Pergunta' }), r = h('textarea', { rows: '4', maxlength: '3000', 'aria-label': 'Resposta' });
    const c = h('input', { type: 'text', maxlength: '40', value: 'geral', 'aria-label': 'Categoria' }), v = h('input', { type: 'date', min: hoje(), 'aria-label': 'Vale até' });
    const f = h('li', { id: 'formNova' }, h('b', null, 'Nova dúvida (já nasce aprovada)'), h('label', null, 'Pergunta do paciente'), p, h('label', null, 'Resposta que a clínica dá'), r,
      h('div', { class: 'grade2' }, h('div', null, h('label', null, 'Categoria'), c), h('div', null, h('label', null, 'Vale até (se tem data ou valor)'), v)),
      h('div', { class: 'linha' }, h('button', { class: 'bt prim', type: 'button', onclick: async () => {
        try { await rpc('kb_criar', { p_pergunta: p.value, p_resposta: r.value, p_categoria: c.value, p_valida_ate: v.value || null }); toast('Cadastrada.'); S.aba = 'aprovada'; await carregar(); }
        catch (e) { aviso(e.message, true); }
      } }, 'Cadastrar'), h('button', { class: 'bt sec', type: 'button', onclick: () => f.remove() }, 'Cancelar')));
    $('#lista').prepend(f); p.focus();
  }

  async function minerar() {
    if (!confirm('Buscar no histórico do chat as perguntas de pacientes respondidas pelas atendentes? Elas entram como "Para revisar" e só valem depois de aprovadas.')) return;
    try { const r = await rpc('kb_minerar_historico', { p_desde: null, p_limite: 500 }); toast(`${r.candidatas_novas} nova(s) para revisar.`); S.aba = 'candidata'; await carregar(); }
    catch (e) { aviso(e.message, true); }
  }

  function iniciar() {
    if (!sessao()) { expirou(); return; }
    $('#semLogin').hidden = true; $('#app').hidden = false;
    $('#btSugerir').addEventListener('click', sugerir);
    $('#btAceitar').addEventListener('click', () => registrar('aceitou'));
    $('#btEditou').addEventListener('click', () => registrar('editou'));
    $('#btRecusar').addEventListener('click', () => registrar('recusou'));
    $('#btNova').addEventListener('click', novaDuvida);
    $('#btMinerar').addEventListener('click', minerar);
    let t; $('#busca').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { S.busca = e.target.value.trim(); carregar(); }, 350); });
    carregar();
  }
  iniciar();
})();
