/* CSI WebChat — sistema de marcação por etapas (autoatendimento).
   Fala só com window.CSI_SIM (integração): no modo TESTE a marcação é simulada; no modo REAL (interruptor do painel) marca, remarca e cancela de verdade no Klingo
   pela função de servidor pre-marcacao-klingo. Quem decide o modo é o servidor (CSI_SIM.modo); a tela só pergunta e mostra. */
(function () {
  'use strict';
  const S = window.CSI_SIM;
  const K_EST = 'teste_marc_estado_v1';
  const h = (tag, at, ...fil) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(at || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
    }
    for (const f of fil.flat()) if (f != null && f !== false) e.append(f.nodeType ? f : document.createTextNode(String(f)));
    return e;
  };
  const dinheiro = (n) => 'R$ ' + Number(n).toFixed(2).replace('.', ',');
  const dataBonita = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }); };
  const NAO_SEI = 'nao_sei';
  const pl = (n, um, varios) => n + ' ' + (n === 1 ? um : (varios || um + 's'));   // plural correto: 1 médica, 2 médicas
  const quandoTxt = (slot) => `${dataBonita(slot.data)} às ${slot.hora}`;           // "sábado, 5 de dezembro às 09:30" (um só jeito de escrever dia e hora em todas as telas)

  /* ---------- estado (nada se perde ao avançar, voltar ou corrigir) ---------- */
  const novo = (ident) => ({ ident, passo: 'pagto', hist: [], tipo: 'consulta', procId: '', procNome: '', procTipo: '', procAtivo: true, medico: '', medicoNome: '', preco: null, preparo: '', pagto: '', convId: '', convNome: '', plano: '', planoId: '', cart: { anexada: false, semAgora: false, foto: '' }, slot: null, semHorario: '', pre: { aceita: '', periodo: '', dias: [], ciencia: null }, regras: false, retorno: false, remarcando: '' });
  let st = null, ctx = { catalogo: null };
  const salvar = () => { try { localStorage.setItem(K_EST, JSON.stringify(st)); } catch { try { const c = JSON.parse(JSON.stringify(st)); c.cart.foto = ''; localStorage.setItem(K_EST, JSON.stringify(c)); } catch { /* ignora */ } } };
  const limpar = () => { try { localStorage.removeItem(K_EST); } catch { /* ignora */ } };

  /* ---------- regras (a tela só pergunta; quem decide é aqui + a configuração da integração) ---------- */
  const motivoAntesDoHorario = (s) => {
    const c = S.config();
    if (!s.procAtivo) return 'Esta consulta só a equipe agenda.';
    if (s.pagto === NAO_SEI) return 'Falta informar a forma de pagamento.';
    if (s.pagto === 'convenio') {
      if (s.convId === NAO_SEI) return 'Falta informar o plano de saúde.';
      if (s.plano === NAO_SEI) return 'Falta informar o produto do plano.';
      if (c.exigir_carteirinha && !s.cart.anexada) return 'Falta enviar a foto da carteirinha.';
    }
    return '';
  };
  const pagador = (s) => (s.pagto === 'particular' ? 'Particular' : s.pagto === 'convenio' && s.convId && s.convId !== NAO_SEI ? (s.planoId ? s.convId + '#' + s.planoId : s.convId) : '');
  // O que a equipe precisa confirmar (vira a lista da pré-marcação). Vazio = dá para marcar.
  const pendIds = (s) => {
    const l = [], c = S.config();
    if (s.cpfPend && s.semHorario) l.push({ id: 'cpf', rotulo: s.cpfPend.rotulo });   // CPF ausente/repetido/divergente: o responsável pode acertar em "Meus dados" dentro do prazo (some se o pedido voltar a ser marcação direta)
    if (!s.procAtivo) l.push({ id: 'procedimento', rotulo: 'Consulta que só a equipe agenda' });
    if (s.pagto === NAO_SEI) l.push({ id: 'pagamento', rotulo: 'Forma de pagamento' });
    if (s.pagto === 'convenio') {
      if (s.convId === NAO_SEI) l.push({ id: 'convenio', rotulo: 'Plano de saúde' });
      else if (s.plano === NAO_SEI) l.push({ id: 'plano', rotulo: 'Produto do plano' });
      else if (c.exigir_carteirinha && !s.cart.anexada) l.push({ id: 'carteirinha', rotulo: 'Foto da carteirinha' });
    }
    if ((l.length || s.semHorario) && !s.slot) l.push({ id: 'medico_horario', rotulo: 'Médico(a) e horário' });
    return l;
  };
  const pendencias = (s) => pendIds(s).map((x) => x.rotulo);
  // Há algo que o PACIENTE precisa completar (voltando ao link dentro do prazo)? Consulta que só a equipe agenda, ou pedido que só a equipe pode concluir, não se completa pelo site.
  const precisaCompletar = (s) => s.procAtivo && pendIds(s).length > 0;
  const motivoPre = (s) => motivoAntesDoHorario(s) || s.semHorario;
  // Por que a tela de horários não tem nenhum dia livre (vai para o pedido como "motivo" e é o que a equipe lê). `r` = resposta de S.disponibilidade.
  // Só fala em antecedência quando há horário livre escondido por ela; antes, qualquer lista vazia virava "regra de antecedência".
  const motivoSemDia = (r, quem) => {
    if (r.estado === 'sem_plano') return r.motivo === 'convenio_nao_atendido' ? `A clínica não atende esta consulta pelo ${quem || 'seu convênio'}.` : r.motivo === 'convenio_inativo' ? `${quem || 'Este convênio'} não está liberado para marcação pelo site.`
      : r.motivo === 'plano_do_cadastro_necessario' ? 'Não foi possível mostrar os horários com o plano e o produto informados.' : 'Convênio sem plano cadastrado no Klingo: não dá para ver horários pelo site.';
    if (r.estado === 'fora_do_escopo') return 'Esta consulta é agendada apenas pela equipe.';
    if (r.bloqueadosPelaRegra) return `Os horários livres estão a menos de ${r.antecedenciaHoras} horas, e pelo site só marcamos com mais antecedência.`;
    if (r.filtradosPelaRegraMed) return 'Os horários deste(a) médico(a) não podem ser marcados pelo site pela regra dele(a); a equipe confere.';
    return 'Não há horário livre nos próximos 45 dias para este(a) médico(a) e este pagamento.';
  };
  /* ---------- confirmação pelo WhatsApp (fase 2): a pré-marcação só se conclui quando o paciente envia a mensagem pronta à clínica ----------
     O site não sabe se a pessoa tocou em "enviar" no WhatsApp: ela confirma ("Sim, enviei"), e a equipe vê a mensagem chegar. O número vem das Configurações do painel (S.whatsapp). */
  const ABRIR_WHATS = 'Abrir WhatsApp para enviar';
  const zapEnviado = (x) => !!(x && x.dados && x.dados.whatsapp && x.dados.whatsapp.enviadoEm);
  const faltaEnvio = (x) => !!x && x.tipo === 'pre_marcacao' && x.status === 'aguardando_equipe' && !x.equipe && !zapEnviado(x) && !(x.venceEm && Date.parse(x.venceEm) < Date.now());
  function mensagemWhats(x) {
    const d = x.dados || {}, p = d.paciente || {}, pref = d.preferencia || {}, l = ['Olá! Fiz uma PRÉ-MARCAÇÃO pelo site e quero confirmar o meu agendamento.', '', 'Protocolo: ' + x.protocolo];
    l.push(p.tipo === 'filho' ? 'Paciente: ' + (p.nomeCrianca || '') + ' (responsável: ' + (p.nome || '') + ')' : 'Paciente: ' + (p.nome || ''));
    const nasc = /^\d{4}-\d{2}-\d{2}/.test(p.nascimento || '') ? p.nascimento.slice(0, 10).split('-').reverse().join('/') : '';
    if (nasc) l.push('Data de nascimento: ' + nasc);
    if (p.telefone) l.push('Telefone: ' + p.telefone);
    if (d.procNome) l.push('Consulta: ' + d.procNome);
    l.push('Médico(a): ' + (d.slot && d.slot.profissional ? d.slot.profissional : d.medico && d.medico !== 'qualquer' && d.medicoNome ? d.medicoNome : 'tanto faz'));
    l.push('Pagamento: ' + (d.pagto === 'particular' ? 'Particular' : d.pagto === 'convenio' ? 'Convênio' + (d.convenio && d.convId !== NAO_SEI ? ' ' + d.convenio : ' (não sei qual)') + (d.plano && d.plano !== NAO_SEI ? ' · plano ' + d.plano : '') : 'Não sei'));
    if (d.carteirinha) l.push('Foto da carteirinha: vou enviar aqui na conversa.');
    if (d.slot) l.push('Horário desejado: ' + quandoTxt(d.slot));
    else if (pref.periodo || (pref.dias && pref.dias.length)) l.push('Preferência: ' + ({ manha: 'manhã', tarde: 'tarde', qualquer: 'qualquer período' }[pref.periodo] || '') + (pref.dias && pref.dias.length ? ' · ' + pref.dias.join(', ') : ''));
    if (d.pendencias && d.pendencias.length) l.push('Ainda falta informar: ' + d.pendencias.join('; '));
    if (x.motivo) l.push('Motivo da pré-marcação: ' + x.motivo);
    return l.join('\n');
  }
  // Leva ao WhatsApp na mesma página, depois de o servidor receber o registro (no máximo 3 s; sem rede, o registro fica guardado e segue depois).
  async function irAoWhats(url) { try { await S.sincronizarAgora(3000); } catch { /* segue mesmo assim */ } navegar(url); }
  // Bloco com o botão do WhatsApp e a pergunta "Você enviou a mensagem?". aoMudar() redesenha a tela de quem chamou.
  function blocoWhats(x, aoMudar) {
    if (zapEnviado(x)) return h('div', { class: 'marc-info', id: 'marcZapOk' }, h('b', {}, 'Você informou que enviou a mensagem. '), 'Aguarde a confirmação da clínica pelo WhatsApp. O horário ainda não está confirmado.');
    const proto = x.protocolo, w0 = (x.dados && x.dados.whatsapp) || {}, nao = h('p', { class: 'sub', id: 'marcZapNao', hidden: true, style: 'margin:8px 0 0' }, 'Tudo bem. Seu pedido continua pendente' + (x.venceEm ? ' até ' + prazoTxt(x.venceEm) : '') + '. Toque no botão verde para enviar a mensagem.');
    const pergunta = h('div', { id: 'marcZapPergunta', hidden: !w0.abertoEm, style: 'margin-top:10px' }, h('b', {}, 'Você enviou a mensagem no WhatsApp?'),
      h('div', { style: 'display:flex;gap:8px;margin-top:8px' },
        h('button', { class: 'marc-bt verde', type: 'button', id: 'marcZapSim', style: 'flex:1', onclick: () => { try { S.solicitacaoAtualizar(proto, (y) => { y.dados.whatsapp = Object.assign({}, y.dados.whatsapp, { enviadoEm: new Date().toISOString() }); }); } catch { alert('Não foi possível registrar agora. Tente de novo.'); return; } aoMudar(); } }, 'Sim, enviei'),
        h('button', { class: 'marc-bt sec', type: 'button', id: 'marcZapNaoBt', style: 'flex:1', onclick: () => { nao.hidden = false; } }, 'Não enviei ainda')), nao);
    // Abre na MESMA página (sem aba nova, que o navegador pode bloquear). Antes de sair, registra a abertura no aparelho e espera o servidor receber (até 3 s): a equipe passa a ver que o paciente abriu o WhatsApp.
    const href = S.whatsappLink(mensagemWhats(x));
    let indo = false;
    const link = h('a', { class: 'marc-bt verde', id: 'marcZapBt', href, rel: 'noopener', style: 'display:block;text-align:center;text-decoration:none;box-sizing:border-box',
      onclick: (e) => {
        e.preventDefault(); if (indo) return; indo = true; pergunta.hidden = false;
        try { S.solicitacaoAtualizar(proto, (y) => { y.dados.whatsapp = Object.assign({}, y.dados.whatsapp, { abertoEm: new Date().toISOString() }); }); } catch { /* sem espaço: a pergunta continua na tela */ }
        irAoWhats(href).finally(() => { indo = false; });
      } }, ABRIR_WHATS);
    return h('div', { class: 'marc-aviso', id: 'marcZapBloco' }, h('b', {}, 'Envio ainda não confirmado. '), (solPrecisa(x) ? 'Resolva o que falta sozinho (a consulta é marcada) ou abra o WhatsApp e toque em Enviar na mensagem pronta, para a equipe poder ajudar. ' : 'Abra o WhatsApp e toque em Enviar na mensagem pronta, para a equipe poder ajudar. ') + 'Depois, volte aqui e indique que enviou.' + (x.venceEm ? ' Faça isso até ' + prazoTxt(x.venceEm) + ', senão a pré-marcação é cancelada.' : ''), x.dados && (x.dados.carteirinha || x.dados.pagto === 'convenio') ? h('p', { id: 'marcZapFoto', style: 'margin:8px 0 0' }, h('b', {}, '📎 Se você tem a carteirinha do convênio, anexe os dados dela na mensagem: '), 'na conversa do WhatsApp, toque no clipe e escolha a foto da carteirinha (frente e verso). Isso facilita o agendamento.') : null, h('div', { style: 'margin-top:10px' }, link), pergunta);
  }
  // Condições mostradas ao paciente. A 1ª linha da política é só da PRÉ-MARCAÇÃO: quem marcou direto não a vê; e, se não falta nada a informar, o que resta é enviar o WhatsApp.
  function politicaPara(pre, precisa) {
    const c = S.config(), p = c.politica.slice();
    if (!pre) return p.slice(1);
    if (!precisa) p[0] = `A pré-marcação não garante o horário. Para a equipe poder ajudar, envie a mensagem no WhatsApp em até ${c.prazo_pre_horas} horas. Se o prazo passar, ela é cancelada e você precisa fazer uma nova.`;
    return p;
  }
  const completo = {
    proc: (s) => !!s.procId, medico: (s) => !!s.medico, pagto: (s) => !!s.pagto, conv: (s) => !!s.convId, plano: (s) => !!s.plano,
    cart: (s) => s.cart.anexada || s.cart.semAgora, horario: (s) => !!s.slot || !!s.semHorario,
    pre: (s) => !!s.pre.aceita, prefer: (s) => !!s.slot || !!s.pre.periodo, regras: (s) => s.regras, resumo: () => false
  };
  completo.pre2 = completo.pre;
  const aplica = {
    proc: () => true, medico: () => true, pagto: () => true,   // médica: com pré-marcação vira "médica de interesse"
    conv: (s) => s.pagto === 'convenio',
    plano: (s) => s.pagto === 'convenio' && s.convId && s.convId !== NAO_SEI,
    cart: (s) => s.pagto === 'convenio' && s.convId !== NAO_SEI && s.plano !== NAO_SEI && S.config().exigir_carteirinha,
    horario: (s) => !motivoAntesDoHorario(s) && (!s.semHorario || s.passo === 'horario'),   // já decidiu pela pré-marcação (sem médica/horário): pula a etapa
    pre: (s) => !!motivoAntesDoHorario(s),                                  // não sabe plano/convênio: confirma a pré-marcação ANTES de escolher consulta
    pre2: (s) => !motivoAntesDoHorario(s) && !!s.semHorario,                // sabia tudo, mas não achou horário
    prefer: (s) => !!motivoPre(s) && s.pre.aceita === 'sim',                // médica já foi perguntada; falta o período/dias desejados
    regras: () => true, resumo: () => true
  };
  const ORDEM = ['pagto', 'conv', 'plano', 'cart', 'pre', 'proc', 'medico', 'horario', 'pre2', 'prefer', 'regras', 'resumo'];
  const NOMES = { proc: 'Consulta', medico: 'Médico(a)', pagto: 'Pagamento', conv: 'Plano de saúde', plano: 'Produto', cart: 'Carteirinha', horario: 'Horário', pre: 'Pré-marcação', pre2: 'Pré-marcação', prefer: 'Preferências', regras: 'Condições', resumo: 'Resumo' };
  const aplicaveis = () => ORDEM.filter((p) => aplica[p](st));

  /* ---------- casca da tela ---------- */
  let raiz, corpo, rodape, progTxt, progBarra, btnVoltar, avisoPrazo;
  function montar() {
    if (raiz) return;
    btnVoltar = h('button', { class: 'marc-ic', type: 'button', 'aria-label': 'Voltar', onclick: voltar }, '←');
    progTxt = h('span'); progBarra = h('i');
    avisoPrazo = h('div', { class: 'marc-prazo', id: 'marcAvisoPrazo', role: 'status', hidden: true });   // o prazo de 24 h fica SEMPRE à vista, fora da rolagem
    corpo = h('main', { class: 'marc-corpo', id: 'marcCorpo', 'aria-live': 'polite' });
    rodape = h('footer', { class: 'marc-rodape' });
    raiz = h('div', { id: 'marc', hidden: true, role: 'region', 'aria-label': 'Sistema de marcação' },
      h('header', { class: 'marc-topo' }, btnVoltar, h('img', { src: 'img/logo-csi-simbolo.svg', alt: 'CSI' }), h('span', { class: 'esp' })),
      h('div', { class: 'marc-prog', id: 'marcProg' }, h('div', { class: 'txt' }, progTxt, h('button', { class: 'marc-link', type: 'button', style: 'padding:0;min-height:0;font-size:13px', onclick: recomecar }, 'Recomeçar')), h('div', { class: 'barra', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100 }, progBarra)),
      avisoPrazo, corpo, rodape);
    document.body.append(raiz);
  }
  function ajustarTopo() { const f = document.getElementById('faixaTeste'); raiz.style.setProperty('--marc-topo', (f ? f.getBoundingClientRect().height : 0) + 'px'); }
  addEventListener('resize', () => { if (raiz && !raiz.hidden) ajustarTopo(); });

  // Aviso fixo do prazo. Três casos: (1) no início, antes de saber se vai faltar algo; (2) pré-marcação em andamento ou sendo completada; (3) pedido que só a equipe pode concluir.
  const restanteTxt = (iso) => { const ms = Date.parse(iso) - Date.now(); if (!(ms > 0)) return ''; const h2 = Math.floor(ms / 3600e3), m = Math.floor((ms % 3600e3) / 60e3); return h2 ? `${h2} h ${m} min` : `${m} min`; };
  const preDecidida = (s) => !s.procAtivo || !!s.semHorario || s.pagto === NAO_SEI || (s.pagto === 'convenio' && (s.convId === NAO_SEI || s.plano === NAO_SEI || !!(s.cart && s.cart.semAgora)));
  function textoAviso() {
    if (!st) return null;
    const hrs = S.config().prazo_pre_horas + ' horas';
    if (st.completando) {
      const s0 = S.solicitacoes().find((x) => x.protocolo === st.completando), r = s0 && s0.venceEm ? restanteTxt(s0.venceEm) : '';
      return [r ? `Você ainda tem ${r} para confirmar o que falta` : `Você tem ${hrs} para confirmar o que falta`, 'Preencha o que falta e confirme: se der certo, a consulta é marcada. Se não conseguir, envie a mensagem pelo WhatsApp para a equipe poder ajudar. Se o prazo terminar, a pré-marcação é cancelada e você precisa fazer uma nova.'];
    }
    if (motivoPre(st) && preDecidida(st)) {   // só depois que a pessoa escolheu "não sei"/"sem a carteirinha agora" (ou o pedido é só da equipe); antes, a falta do dado é só a etapa ainda não preenchida
      return precisaCompletar(st)
        ? [`Você tem ${hrs} para resolver o que falta`, 'Se resolver sozinho neste link, a consulta é marcada. Se não conseguir, envie a mensagem pelo WhatsApp para a equipe poder ajudar. Passado o prazo, ela é cancelada.']
        : ['A pré-marcação não garante o horário', `Envie a mensagem pelo WhatsApp em até ${hrs} para a equipe poder ajudar. Passado o prazo, ela é cancelada.`];
    }
    return null;
  }
  function pintarAviso(mostrarAviso) {
    const t = mostrarAviso ? textoAviso() : null;
    avisoPrazo.hidden = !t;
    avisoPrazo.replaceChildren(...(t ? [h('b', {}, t[0]), h('small', {}, t[1])] : []));
  }
  /* ---------- cenas (ilustrações por etapa + selo 3D da confirmação) ---------- */
  let fim3d = null;
  function cena(nome, alt, verde) {
    const svg = (window.CSI_CENAS_MARC || {})[nome];
    if (!svg) return null;
    const el = h('div', { class: 'marc-cena' + (verde ? ' verde' : ''), role: 'img', 'aria-label': alt || '' });
    el.innerHTML = svg;
    return el;
  }
  function podeCena3d() {
    try {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
      const c = navigator.connection || {};
      if (c.saveData || /(^|-)2g$/.test(c.effectiveType || '')) return false;
      if (navigator.deviceMemory && navigator.deviceMemory < 2) return false;
      const cv = document.createElement('canvas');
      return !!(cv.getContext('webgl2') || cv.getContext('webgl'));
    } catch (e) { return false; }
  }
  async function montarCena3d(alvo) {
    if (!alvo || !podeCena3d()) return;
    try {
      const mod = await import('./cena3d.js?v=20261204b');
      if (!alvo.isConnected) return;
      fim3d = mod.iniciar(alvo);
    } catch (e) { /* segue com a ilustração leve */ }
  }
  function mostrar(titulo, sub, conteudo, { botoes, progresso = true, foco = true, cenaNome = null } = {}) {
    if (fim3d) { fim3d(); fim3d = null; }
    document.getElementById('marcProg').hidden = !progresso;
    pintarAviso(progresso);
    if (progresso) {
      const lista = aplicaveis(), i = Math.max(0, lista.indexOf(st.passo));
      progTxt.textContent = `Etapa ${i + 1} de ${lista.length} · ${NOMES[st.passo] || ''}`;
      progBarra.style.width = Math.round(((i + 1) / lista.length) * 100) + '%';
      progBarra.parentNode.setAttribute('aria-valuenow', Math.round(((i + 1) / lista.length) * 100));
    }
    const telaPre = !!st && (st.passo === 'pre' || st.passo === 'pre2'), sel = [];
    if (progresso && st && !telaPre) {
      const pg = st.pagto === 'particular' ? 'Particular' : st.pagto === 'convenio' ? (st.convId && st.convId !== NAO_SEI ? st.convNome : 'Convênio') : st.pagto === NAO_SEI ? 'Pagamento: não sei' : '';
      [['pagto', pg], ['plano', st.plano && st.plano !== NAO_SEI ? 'Produto ' + st.plano : ''], ['proc', st.procNome], ['medico', st.medico && st.medico !== 'qualquer' ? st.medicoNome : '']].forEach(([passo, rot]) => { if (rot && st.passo !== 'resumo' && st.passo !== 'regras' && passo !== st.passo && !(passo === 'pagto' && st.passo === 'conv')) sel.push(h('button', { class: 'marc-chip', type: 'button', style: 'min-height:34px;padding:0 12px;font-size:13.5px', title: 'Corrigir', onclick: () => { st.retorno = true; irPara(passo); } }, rot)); });
    }
    const nomeCena = cenaNome || (progresso && st && !telaPre ? st.passo : null);
    const ilus = nomeCena ? cena(nomeCena, '', nomeCena === 'ok') : null;
    corpo.replaceChildren(...[ilus, sel.length ? h('div', { class: 'marc-chips', 'aria-label': 'Suas escolhas' }, ...sel) : null, h('h1', { tabindex: '-1', id: 'marcTitulo' }, titulo), sub ? h('p', { class: 'sub' }, sub) : null, conteudo, h('p', { class: 'marc-erro', id: 'marcErro', role: 'alert' })].filter(Boolean));
    rodape.replaceChildren(...(botoes || []).filter(Boolean));
    corpo.scrollTop = 0;
    if (foco) setTimeout(() => { const t = document.getElementById('marcTitulo'); if (t) t.focus({ preventScroll: true }); }, 30);
  }
  const erro = (m) => { const e = document.getElementById('marcErro'); if (e) e.textContent = m || ''; };
  const opcao = ({ icone, titulo, detalhe, sel, selo, off, onclick }) => h('button', { class: 'marc-op', type: 'button', role: 'radio', 'aria-checked': String(!!sel), disabled: off, onclick },
    h('span', { class: 'tx' }, h('b', {}, titulo), detalhe ? h('small', {}, detalhe) : null, selo ? h('span', { class: 'marc-selo' }, selo) : null));
  const botoesPadrao = (opts = {}) => [
    st.hist.length ? h('button', { class: 'marc-bt sec', type: 'button', onclick: voltar, style: 'flex:0 0 34%' }, 'Voltar') : null,
    h('button', { class: 'marc-bt', type: 'button', id: 'marcContinuar', onclick: opts.onclick || continuar, disabled: opts.off }, opts.texto || 'Continuar')
  ];

  /* ---------- navegação ---------- */
  function irPara(p, { empilhar = true } = {}) { if (empilhar && st.passo && st.passo !== p) st.hist.push(st.passo); st.passo = p; salvar(); desenhar(); }
  function voltar() {
    if (!st || !st.hist.length) { fechar(); return; }
    st.retorno = false; st.passo = st.hist.pop(); salvar(); desenhar();
  }
  // Registro de ciência da pré-marcação: data/hora e aparelho.
  function registrarCiencia() {
    const n = navigator, ua = n.userAgent || '', am = ua.match(/Android\s([\d.]+)(?:;\s*([^)]+))?/), agora = new Date();
    let fuso = ''; try { fuso = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}
    return {
      em: agora.toISOString(), emTexto: agora.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' }), fuso,
      aparelho: am ? `Android ${am[1]}${am[2] ? ' · ' + am[2].replace(/\sBuild.*$/, '') : ''}` : (n.platform || 'não identificado'),
      navegador: ua.slice(0, 160)
    };
  }
  function blocoCiencia(c) {
    const lin = (r, v) => h('tr', {}, h('td', {}, r), h('td', {}, h('b', {}, v)));
    return h('div', { class: 'marc-card', style: 'border:2px solid #b3261e' }, h('b', {}, 'Ciência registrada'), h('table', { class: 'marc-res' }, h('tbody', {},
      lin('Data e hora', c.emTexto + (c.fuso ? ' (' + c.fuso + ')' : '')), lin('Aparelho', c.aparelho))));
  }
  function continuar() {
    const m = validar(); if (m) { erro(m); return; }
    if ((st.passo === 'pre' || st.passo === 'pre2') && st.pre.aceita === 'nao') { fim(st.completando ? 'whats' : 'nao'); return; }
    const lista = aplicaveis(), i = lista.indexOf(st.passo);
    let prox = lista[i + 1];
    if (st.retorno) { prox = lista.slice(i + 1).find((p) => p !== 'resumo' && !completo[p](st)) || 'resumo'; if (prox === 'resumo') st.retorno = false; }
    irPara(prox || 'resumo');
  }
  function validar() {
    const p = st.passo;
    if (p === 'proc' && !st.procId) return 'Escolha a consulta.';
    if (p === 'medico' && !st.medico && !st.semHorario) return 'Escolha o(a) médico(a) ou toque em "Tanto faz".';
    if (p === 'pagto' && !st.pagto) return 'Escolha Particular ou Convênio.';
    if (p === 'conv' && !st.convId) return 'Escolha o plano de saúde, ou toque em "Não sei".';
    if (p === 'plano' && !st.plano) return 'Escolha o produto, ou toque em "Não sei".';
    if (p === 'cart' && !completo.cart(st)) return 'Envie a foto da carteirinha ou toque em "Não tenho agora".';
    if (p === 'horario' && !completo.horario(st)) return 'Escolha um dia e um horário, ou toque em "Nenhum desses horários serve".';
    if ((p === 'pre' || p === 'pre2') && !st.pre.aceita) return 'Responda Sim ou Não.';
    if ((p === 'pre' || p === 'pre2') && st.pre.aceita === 'sim' && !st.pre.ciencia) return 'Toque no botão vermelho “Estou ciente” para continuar.';
    if (p === 'prefer' && !st.slot && !st.pre.periodo) return 'Escolha um horário ou marque o período que você prefere.';
    if (p === 'regras' && !st.regras) return 'Marque que você leu as condições para continuar.';
    return '';
  }
  // Mudou algo que invalida o que vem depois? Limpa só o dependente (o resto fica guardado).
  const invalidarHorario = () => { st.slot = null; st.semHorario = ''; };

  /* ---------- médicos para escolher ----------
     Só aparece quem atende o convênio escolhido, e só os horários do próprio convênio (nunca os do Particular no lugar dele). */
  let tMed = null;   // atualização automática da tela de médicos (60 s)
  const convenioDe = (s) => (s.pagto === 'convenio' && s.convId && s.convId !== NAO_SEI ? s.convId : '');
  const atendidosDe = async (s) => (convenioDe(s) && S.atendidos ? S.atendidos(convenioDe(s)) : null);
  const ninguemAtende = (regra, procId) => { const l = regra && regra[String(procId).replace(/^c-/, '')]; return !!l && !l.sim.length; };
  // Convênio com horário real: lista quem tem horário (o Klingo só devolve quem atende o plano). Sem horário, lista quem atende pelo cadastro e pela regra do convênio.
  async function quemAtende(r, opt) {
    if (convenioDe(st) && r && r.lista.length) return r.lista;
    let lista = await comCadastro(r ? r.lista : [], st.procId, opt);
    const regra = await atendidosDe(st), quem = regra && regra[String(st.procId).replace(/^c-/, '')];
    if (quem) { const erro = lista.erro; lista = lista.filter((m) => !quem.nao.includes(S.nomeChave(m.nome))); lista.erro = erro; }
    return lista;
  }
  async function listarMedicos({ forcar = false } = {}) {
    const real = pagador(st), r = real ? await S.medicos(st.procId, real, { forcar }) : null;
    const lista = await quemAtende(r, { forcar }), base = r || { estado: 'com_horarios', lista: [] };
    const falhou = base.estado === 'indisponivel' || base.estado === 'limite';
    if (lista.length) return Object.assign({}, base, { lista, estado: falhou ? base.estado : 'com_horarios' });
    // sem nomes: se foi o cadastro que falhou, não é "ninguém atende": é falha (a tela oferece "Tentar de novo")
    return Object.assign({}, base, { lista }, lista.erro ? { estado: 'indisponivel', motivo: 'cadastro' } : {});
  }
  // Junta os médicos do cadastro das agendas (sem horário livre) aos que o Klingo mostrou. Quem atende a consulta aparece sempre.
  const semAc = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  async function comCadastro(lista, procId, opt) {
    let nomes = []; try { nomes = S.medicosCadastro ? await S.medicosCadastro(procId, opt) : []; } catch { nomes = Object.assign([], { erro: true }); }
    const out = lista.slice();
    for (const n of nomes) { const k = semAc(n.nome); if (k && !out.some((m) => { const a = semAc(m.nome); return a === k || a.includes(k) || k.includes(a); })) out.push({ id: 'nome:' + k, nome: n.nome, horarios: 0, segurados: 0, cadastro: true }); }
    out.sort((a, b) => a.nome.localeCompare(b.nome));
    if (nomes.erro) out.erro = true;
    return out;
  }
  // Dados da tela de médicos, ao vivo: agenda do Klingo (quem tem horário) + cadastro (quem atende, mesmo sem horário).
  // Sem o produto do plano (pré-marcação) os nomes aparecem, mas sem contar horários: eles ainda podem mudar.
  async function dadosMedicos({ pre, forcar = false }) {
    let r, lista;
    if (pre) {
      r = await listarMedicos({ forcar }); lista = r.lista;
      if (convenioDe(st) && !st.planoId) lista = lista.map((m) => Object.assign({}, m, { horarios: 0, segurados: 0, semContagem: true }));
    } else {
      r = await S.medicos(st.procId, pagador(st), { forcar });
      lista = await quemAtende(r, { forcar });
      if (!lista.length && lista.erro) r = Object.assign({}, r, { estado: 'indisponivel', motivo: 'cadastro' });
    }
    const falha = !lista.length && (r.estado === 'indisponivel' || r.estado === 'limite');
    const hora = new Date(r.consultadoEm || Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return { r, lista, falha, hora, assinatura: JSON.stringify([r.estado, lista.map((m) => [m.id, m.horarios, m.segurados])]) };
  }
  const barraAtualizar = (d) => h('div', { class: 'sub', style: 'display:flex;gap:10px;align-items:center;justify-content:space-between;margin:6px 0 10px' },
    h('span', {}, 'Atualizado às ' + d.hora), h('button', { class: 'marc-link', type: 'button', style: 'min-height:0;padding:0', onclick: () => { ctx.medForcar = true; desenhar(); } }, 'Atualizar'));
  // Enquanto a tela está aberta, confere a agenda a cada 60 s e só redesenha se algo mudou (assim não se perde o que a pessoa tocou).
  function vigiarMedicos(d, pre) {
    clearInterval(tMed);
    tMed = setInterval(async () => {
      if (st.passo !== 'medico') { clearInterval(tMed); tMed = null; return; }
      if (document.hidden) return;
      try { const n = await dadosMedicos({ pre, forcar: true }); if (st.passo === 'medico' && n.assinatura !== d.assinatura) redesenhar(); } catch { /* tenta no próximo ciclo */ }
    }, 60000);
  }

  /* ---------- calendário em verde: só os dias com horário real, com filtros, "dia mais próximo" e passar de dia em dia ---------- */
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const SEM3 = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const parteData = (iso) => { const [y, m, d] = iso.split('-').map(Number); return { y, m, d, w: new Date(y, m - 1, d).getDay() }; };
  const isoDe = (y, m, d) => y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const mesIdx = (iso) => { const p = parteData(iso); return p.y * 12 + p.m - 1; };
  const dataCurta = (iso) => { const p = parteData(iso); return new Date(p.y, p.m - 1, p.d).toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' }); };
  // dias = [{ data: 'AAAA-MM-DD', horarios: [{ hora, min, profissional, ... }] }] (já filtrados pela regra de antecedência).
  // carregarMes(ano, mes 1..12) -> Promise<dias> (opcional): busca ao vivo os meses depois de `carregadoAte`, até `buscaAte`.
  // filtroInicial/aoFiltrar: quando os filtros também são a PREFERÊNCIA da pessoa (tela "Qual horário você prefere?"), a tela guarda o que ela marcar.
  // tantoFaz: mostra o botão "Tanto faz" no período (só na preferência).
  function calendario({ dias, marcado, aoEscolher, mostrarMedico, diaInicial, carregarMes, carregadoAte, buscaAte, filtroInicial, aoFiltrar, tantoFaz }) {
    dias = dias.slice();
    const F = { per: (filtroInicial && filtroInicial.per) || '', dow: ((filtroInicial && filtroInicial.dow) || []).slice() }, agora = new Date(), hoje = isoDe(agora.getFullYear(), agora.getMonth() + 1, agora.getDate());
    let todos = dias.map((d) => d.data), dowTem = [];
    const aoVivo = typeof carregarMes === 'function' && carregadoAte && buscaAte;
    const minM = Math.min(mesIdx(todos[0] || hoje), mesIdx(hoje)), maxM = aoVivo ? mesIdx(buscaAte) : mesIdx(todos[todos.length - 1] || hoje);
    // meses já completos: até o mês anterior ao do último dia carregado (o mês do meio é completado ao abrir)
    const prontos = new Set(), falhou = new Set(); let buscando = null;
    for (let i = minM; i <= (aoVivo ? mesIdx(carregadoAte) - (Number(carregadoAte.slice(8)) === new Date(+carregadoAte.slice(0, 4), +carregadoAte.slice(5, 7), 0).getDate() ? 0 : 1) : maxM); i++) prontos.add(i);
    const recalcular = () => { dias.sort((x, y) => x.data.localeCompare(y.data)); todos = dias.map((d) => d.data); dowTem = [...new Set(dias.map((d) => parteData(d.data).w))].sort(); };
    recalcular();
    let diaSel = diaInicial && todos.includes(diaInicial) ? diaInicial : '', mes = mesIdx(diaSel || todos[0] || hoje);
    const caixa = h('div', { class: 'marc-cal' });
    const filtrar = () => dias.map((d) => { if (F.dow.length && !F.dow.includes(parteData(d.data).w)) return null; const hs = d.horarios.filter((x) => !F.per || F.per === 'qualquer' || (F.per === 'manha' ? x.min < 720 : x.min >= 720)); return hs.length ? { data: d.data, horarios: hs } : null; }).filter(Boolean);
    const irDia = (iso) => { diaSel = iso; mes = mesIdx(iso); pintar(); };
    const mudouFiltro = () => { if (aoFiltrar) aoFiltrar({ per: F.per, dow: F.dow.slice() }); pintar(); };
    let manterMes = false;   // ao trocar de mês, não pular de volta para o dia escolhido
    async function garantirMes(idx) {
      if (!aoVivo || prontos.has(idx) || buscando === idx) return;
      buscando = idx; falhou.delete(idx); pintar();
      const y = Math.floor(idx / 12), m = idx % 12 + 1;
      try {
        const novos = await carregarMes(y, m), pre = y + '-' + String(m).padStart(2, '0') + '-';
        dias = dias.filter((d) => !d.data.startsWith(pre)).concat(novos || []); prontos.add(idx); recalcular();
      } catch { falhou.add(idx); }
      if (buscando === idx) buscando = null;
      if (caixa.isConnected) { manterMes = true; pintar(); }
    }
    const trocarMes = (n) => { mes += n; manterMes = true; pintar(); garantirMes(mes); };
    function pintar() {
      const dv = filtrar(), livres = new Set(dv.map((d) => d.data));
      if (!livres.has(diaSel)) { diaSel = dv[0] ? dv[0].data : ''; if (diaSel && !manterMes) mes = mesIdx(diaSel); }
      manterMes = false;
      const carregando = buscando === mes, erroMes = falhou.has(mes);
      const chip = (rot, on, fn) => h('button', { class: 'marc-chip', type: 'button', role: 'checkbox', 'aria-checked': String(on), style: 'min-height:38px;padding:0 14px', onclick: fn }, rot);
      const per = (v) => () => { F.per = F.per === v ? '' : v; mudouFiltro(); };
      const filtros = h('div', { class: 'marc-filtros', role: 'group', 'aria-label': aoFiltrar ? 'Período e dias que você prefere' : 'Filtrar os horários' },
        h('div', { class: 'marc-filtro' }, h('span', { class: 'rot' }, 'Período'), h('div', { class: 'marc-chips' }, chip('Manhã', F.per === 'manha', per('manha')), chip('Tarde', F.per === 'tarde', per('tarde')), tantoFaz ? chip('Tanto faz', F.per === 'qualquer', per('qualquer')) : null)),
        h('div', { class: 'marc-filtro' }, h('span', { class: 'rot' }, 'Dia da semana'), h('div', { class: 'marc-chips' }, ...dowTem.map((w) => chip(SEM3[w], F.dow.includes(w), () => { F.dow = F.dow.includes(w) ? F.dow.filter((x) => x !== w) : F.dow.concat(w); mudouFiltro(); })))));
      const total = dv.reduce((n, x) => n + x.horarios.length, 0);
      const y = Math.floor(mes / 12), m0 = mes % 12, vazios = new Date(y, m0, 1).getDay(), nDias = new Date(y, m0 + 1, 0).getDate(), cel = [];
      for (let i = 0; i < vazios; i++) cel.push(h('span', { class: 'marc-cal-vazio', 'aria-hidden': 'true' }));
      for (let d = 1; d <= nDias; d++) {
        const iso = isoDe(y, m0 + 1, d), livre = livres.has(iso), rot = new Date(y, m0, d).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
        cel.push(h('button', { class: 'marc-cal-dia' + (livre ? ' livre' : '') + (iso === diaSel ? ' sel' : '') + (iso === hoje ? ' hoje' : ''), type: 'button', disabled: !livre, 'aria-pressed': livre ? String(iso === diaSel) : null,
          'aria-label': rot + (livre ? ', tem horário' : todos.includes(iso) ? ', fora dos filtros' : ', sem horário'), onclick: () => irDia(iso) }, String(d)));
      }
      const i = dv.findIndex((d) => d.data === diaSel), ant = dv[i - 1], prox = dv[i + 1], d = dv.find((x) => x.data === diaSel);
      caixa.replaceChildren(...[
        filtros,
        h('p', { class: 'sub', style: 'margin:0 0 8px', id: 'marcContagem' }, dv.length ? `${pl(total, 'horário')} em ${pl(dv.length, 'dia')}.` : 'Nenhum horário com esses filtros. Toque num filtro para tirá-lo.'),
        h('h2', { class: 'marc-etapa' }, '1. Escolha o dia'),
        h('div', { class: 'marc-cal-topo' }, h('button', { class: 'marc-cal-nav', type: 'button', 'aria-label': 'Mês anterior', disabled: mes <= minM, onclick: () => trocarMes(-1) }, '‹'), h('b', { 'aria-live': 'polite' }, MESES[m0].charAt(0).toUpperCase() + MESES[m0].slice(1) + ' de ' + y), h('button', { class: 'marc-cal-nav', type: 'button', 'aria-label': 'Próximo mês', disabled: mes >= maxM, onclick: () => trocarMes(1) }, '›')),
        h('div', { class: 'marc-cal-sem', 'aria-hidden': 'true' }, ...SEM3.map((s) => h('span', {}, s))),
        h('div', { class: 'marc-cal-grade', role: 'group', 'aria-label': 'Dias do mês', 'aria-busy': String(carregando), style: carregando ? 'opacity:.45' : null }, ...cel),
        carregando ? h('p', { class: 'sub', id: 'marcMesCarregando', 'aria-live': 'polite', style: 'margin:6px 0 0;text-align:center' }, 'Buscando ao vivo os horários de ' + MESES[m0] + '…') : null,
        erroMes ? h('div', { class: 'marc-aviso', id: 'marcMesErro', style: 'text-align:center' }, 'Não conseguimos buscar os horários de ' + MESES[m0] + '. ', h('button', { class: 'marc-link', type: 'button', onclick: () => garantirMes(mes) }, 'Tentar de novo')) : null,
        !carregando && !erroMes && !cel.some((c) => c.classList && c.classList.contains('livre')) ? h('p', { class: 'sub', id: 'marcMesVazio', style: 'margin:6px 0 0;text-align:center' }, 'Sem horário em ' + MESES[m0] + (mes < maxM ? '. Toque em › para ver o próximo mês.' : '.')) : null,
        h('p', { class: 'marc-cal-leg' }, h('i', { class: 'marc-cal-amostra', 'aria-hidden': 'true' }), ' Dia com horário disponível · toque num dia em verde'),
        h('h2', { class: 'marc-etapa' }, '2. Escolha o horário'),
        h('div', { class: 'marc-cal-passo' }, h('button', { class: 'marc-cal-nav', type: 'button', 'aria-label': 'Dia anterior com horário', disabled: !ant, onclick: () => irDia(ant.data) }, '‹'), h('b', { id: 'marcDiaSel' }, diaSel ? dataBonita(diaSel) : 'Nenhum dia'), h('button', { class: 'marc-cal-nav', type: 'button', 'aria-label': 'Próximo dia com horário', disabled: !prox, onclick: () => irDia(prox.data) }, '›')),
        h('div', { class: 'marc-horas', role: 'radiogroup', 'aria-label': 'Horários' }, ...(d ? d.horarios.map((hr) => h('button', { class: 'marc-hora', type: 'button', role: 'radio', 'aria-checked': String(!!marcado(d.data, hr)), onclick: () => { aoEscolher(d.data, hr); pintar(); } }, (marcado(d.data, hr) ? '✓ ' : '') + hr.hora, mostrarMedico ? h('small', { style: 'display:block;font-weight:500;font-size:12px' }, hr.profissional.split(' ')[0]) : null)) : []))].filter(Boolean));
    }
    pintar();
    garantirMes(mes);   // o mês aberto pode estar só em parte carregado
    return caixa;
  }

  /* ---------- pop-up de ciência da pré-marcação: regras, caixa "li e estou ciente" e um só toque para seguir ---------- */
  function abrirCiencia() {
    const causas = pendIds(st).filter((x) => x.id !== 'medico_horario').map((x) => x.rotulo), horas = S.config().prazo_pre_horas;
    const chk = h('input', { type: 'checkbox', id: 'marcCienteChk' });
    const bt = h('button', { class: 'marc-bt vermelho', type: 'button', id: 'marcCiente', disabled: true, onclick: () => { st.pre.ciencia = registrarCiencia(); salvar(); fecharPop(false); continuar(); } }, 'Estou ciente e quero continuar');
    chk.addEventListener('change', () => { bt.disabled = !chk.checked; });
    const volta = h('button', { class: 'marc-link', type: 'button', id: 'marcCienteVoltar', onclick: () => fecharPop(true) }, 'Voltar');
    const fundo = h('div', { class: 'marc-modal marc-pop', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'marcPopTitulo' },
      h('div', {}, h('h2', { id: 'marcPopTitulo', tabindex: '-1' }, 'Antes de continuar'),
        h('p', { class: 'marc-forte' }, 'Você está fazendo uma ', h('b', {}, 'pré-marcação'), ': ela ', h('b', {}, 'não garante o horário'), '.'),
        h('div', { class: 'marc-aviso', id: 'marcCienteZap' }, h('ol', { class: 'marc-regras', style: 'margin:0;padding-left:20px' },
          precisaCompletar(st) ? h('li', {}, 'Em até ', h('b', {}, `${horas} horas`), ', resolva o que falta: se resolver sozinho, a consulta é marcada.') : null,
          h('li', {}, precisaCompletar(st) ? 'Se não conseguir, no resumo toque em ' : 'No resumo, toque em ', h('b', {}, '“' + ABRIR_WHATS + '”'), ' e toque em Enviar no WhatsApp' + (precisaCompletar(st) ? ', para a equipe poder ajudar.' : `, em até ${horas} horas.`)),
          h('li', {}, precisaCompletar(st) ? 'Sem resolver nem enviar a mensagem no prazo, a pré-marcação é cancelada.' : 'A equipe responde por lá e agenda o horário. Sem a mensagem no prazo, a pré-marcação é cancelada.'))),
        causas.length && precisaCompletar(st) ? h('div', { class: 'marc-info', style: 'font-size:15px' }, h('b', {}, 'Falta: '), causas.join(', ')) : null,
        h('label', { class: 'marc-chk' }, chk, h('span', {}, 'Li as regras e estou ciente.')),
        bt, h('div', { style: 'text-align:center' }, volta)));
    const tecla = (e) => {
      if (e.key === 'Escape') { fecharPop(true); return; }
      if (e.key === 'Tab') { const f = [chk, bt, volta].filter((x) => !x.disabled); const i = f.indexOf(document.activeElement); if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && (i === f.length - 1 || i < 0)) { e.preventDefault(); f[0].focus(); } }
    };
    function fecharPop(desfazer) { document.removeEventListener('keydown', tecla); fundo.remove(); if (desfazer) { st.pre.aceita = ''; salvar(); redesenhar(); } }
    document.addEventListener('keydown', tecla);
    document.body.append(fundo);
    setTimeout(() => chk.focus(), 30);
  }

  /* ---------- telas ---------- */
  const TEMPO_CATALOGO_MS = 10000;
  let buscaConsulta = null;
  function cancelarBuscaConsulta() {
    const busca = buscaConsulta;
    buscaConsulta = null;
    if (busca) busca.abort();
  }
  function carregarCatalogo(sinal) {
    return new Promise((resolve, reject) => {
      const encerrar = () => {
        clearTimeout(prazo);
        sinal.removeEventListener('abort', abortou);
      };
      const abortou = () => { encerrar(); reject(new Error('catalogo_cancelado')); };
      const prazo = setTimeout(() => { encerrar(); reject(new Error('catalogo_tempo_esgotado')); }, TEMPO_CATALOGO_MS);
      sinal.addEventListener('abort', abortou, { once: true });
      Promise.resolve().then(() => S.catalogo({ signal: sinal, exigirAoVivo: true })).then(
        (dados) => { encerrar(); resolve(dados); },
        (falha) => { encerrar(); reject(falha); }
      );
    });
  }
  const TELAS = {
    async proc() {
      cancelarBuscaConsulta();
      const controle = new AbortController(), estado = st;
      buscaConsulta = controle;
      const atual = () => buscaConsulta === controle && st === estado && st.passo === 'proc' && !raiz.hidden;
      mostrar('Qual consulta?', 'Buscando as consultas disponíveis…', h('div', { class: 'marc-lista', 'aria-busy': 'true' }, h('div', { class: 'marc-esq' }), h('div', { class: 'marc-esq' }), h('div', { class: 'marc-esq' })), { botoes: botoesPadrao({ off: true }) });
      try {
        const catalogo = await carregarCatalogo(controle.signal);
        if (!atual()) return;
        if (!Array.isArray(catalogo)) throw new Error('catalogo_invalido');
        ctx.catalogo = catalogo;
      } catch {
        if (!atual()) return;
        mostrar('Qual consulta?', null, h('p', { class: 'marc-aviso', role: 'alert' }, 'Não foi possível carregar as consultas agora. Suas escolhas foram mantidas. Tente novamente ou volte à etapa anterior.'), {
          botoes: botoesPadrao({ texto: 'Tentar novamente', onclick: () => TELAS.proc() })
        });
        return;
      } finally {
        if (buscaConsulta === controle) cancelarBuscaConsulta();
      }
      const regra = await atendidosDe(st);
      if (st.passo !== 'proc') return;
      if (ninguemAtende(regra, st.procId)) { Object.assign(st, { procId: '', procNome: '', medico: '', medicoNome: '' }); invalidarHorario(); salvar(); }
      const itens = ctx.catalogo.filter((p) => p.tipo === 'consulta' && !ninguemAtende(regra, p.id)).sort((a, b) => (b.naApi - a.naApi) || 0)
        .map((p) => (regra ? Object.assign({}, p, { detalhe: '' }) : p));   // a contagem fixa de profissionais não vale para um convênio
      const busca = h('input', { class: 'marc-busca', type: 'search', placeholder: 'Buscar pelo nome', 'aria-label': 'Buscar consulta', autocomplete: 'off' });
      const lista = h('div', { class: 'marc-lista', role: 'radiogroup' });
      const pintar = () => {
        const q = busca.value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
        const vis = itens.filter((p) => !q || (p.nome + ' ' + p.detalhe).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes(q));
        lista.replaceChildren(...(vis.length ? vis.map((p) => opcao({
          icone: p.tipo === 'consulta' ? '🩺' : '🩻', titulo: p.nome, detalhe: p.detalhe, sel: st.procId === p.id, selo: !p.ativo ? 'Agendada pela equipe (pré-marcação)' : !p.naApi ? 'Agendada pela equipe (pré-marcação)' : '',
          onclick: () => { if (st.procId !== p.id) { invalidarHorario(); st.medico = ''; st.medicoNome = ''; } Object.assign(st, { procId: p.id, procNome: p.nome, procTipo: p.tipo, procAtivo: p.ativo, preco: p.preco, preparo: p.preparo }); salvar(); pintar(); erro(''); }
        })) : [h('p', { class: 'sub' }, 'Nada encontrado. Tente outra palavra.')]));
      };
      busca.addEventListener('input', pintar); pintar();
      mostrar('Qual consulta?', `Atendimento ${st.ident.tipo === 'filho' ? 'para ' + (st.ident.nomeCrianca || 'a criança') : 'para você'}.`, h('div', {}, regra ? h('div', { class: 'marc-info', id: 'marcSoConvenio' }, `Aparecem só as consultas que a clínica atende pelo ${st.convNome}. Se a que você procura não está aqui, volte e escolha Particular.`) : null, busca, lista), { botoes: botoesPadrao(), foco: false });
    },
    async medico() {
      const pre = !!motivoAntesDoHorario(st);   // pré-marcação desde o início (pagamento/convênio/plano desconhecido)
      const esq = h('div', { class: 'marc-lista' }, h('div', { class: 'marc-esq' }), h('div', { class: 'marc-esq' }));
      if (pre) mostrar('Tem preferência por médico(a)?', st.procNome, esq, { botoes: botoesPadrao({ off: true }), foco: false });
      else mostrar('Buscando horários…', st.procNome, h('div', { 'aria-busy': 'true' }, h('p', { class: 'sub' }, 'Buscando os horários, só um instante.'), esq), { botoes: botoesPadrao({ off: true }), foco: false });
      const forcar = !!ctx.medForcar; ctx.medForcar = false;
      const d = await dadosMedicos({ pre, forcar });
      if (st.passo !== 'medico') return;
      vigiarMedicos(d, pre);
      const escolher = (id, nome) => { st.medico = id; st.medicoNome = nome; salvar(); redesenhar(); };
      const falhou = d.falha;
      const tentar = () => h('button', { class: 'marc-bt sec', type: 'button', style: 'margin-bottom:8px', onclick: () => { ctx.medForcar = true; desenhar(); } }, 'Tentar de novo');
      const detalhe = (m) => (m.horarios ? pl(m.horarios, 'horário disponível', 'horários disponíveis') : m.semContagem ? '' : 'Sem horário livre agora');
      const listaOpcoes = (onTanto, tantoDet) => h('div', { class: 'marc-lista', role: 'radiogroup', style: 'margin-bottom:12px' },
        opcao({ icone: '🔁', titulo: 'Tanto faz', detalhe: tantoDet, sel: st.medico === 'qualquer', onclick: onTanto }),
        ...d.lista.map((m) => opcao({ icone: '👩‍⚕️', titulo: m.nome, detalhe: detalhe(m), sel: st.medico === m.id, onclick: () => escolher(m.id, m.nome) })));
      if (pre) {   // pergunta com qual médico(a) o paciente tem interesse
        if (!d.lista.length) {   // sem nomes: consulta só da equipe OU a agenda não respondeu (são casos diferentes)
          if (falhou) {
            mostrar('Não conseguimos ver os médicos agora', st.procNome, h('div', {}, h('div', { class: 'marc-aviso' }, d.r.estado === 'limite' ? 'A agenda está muito ocupada agora. Tente de novo em instantes.' : 'A agenda não respondeu agora.'),
              tentar(),
              h('button', { class: 'marc-link', type: 'button', onclick: () => { st.medico = 'qualquer'; st.medicoNome = 'Sem preferência'; salvar(); continuar(); } }, 'Continuar sem escolher médico(a)')), { botoes: botoesPadrao({ off: true }), foco: false });
            return;
          }
          st.medico = st.medico || 'qualquer'; st.medicoNome = st.medicoNome || 'Sem preferência'; salvar();
          mostrar('Médico(a) de interesse', st.procNome, h('div', { class: 'marc-info' }, d.r.estado === 'fora_do_escopo' ? 'Esta consulta só a equipe agenda: ela escolhe o(a) médico(a) e o horário com você.' : 'Não encontramos médico(a) com horário nos próximos 45 dias. Pode seguir com a pré-marcação: quando houver vaga, você escolhe o horário voltando a este link.'), { botoes: botoesPadrao(), foco: false });
          return;
        }
        mostrar('Tem preferência por médico(a)?', `${st.procNome}. Opcional: diga com quem você prefere.`, h('div', {},
          listaOpcoes(() => escolher('qualquer', 'Tanto faz'), 'Sem preferência'), barraAtualizar(d)), { botoes: botoesPadrao(), foco: false });
        return;
      }
      const r = d.r, quem = st.pagto === 'particular' ? 'Particular' : st.convNome;
      if (!d.lista.some((x) => x.horarios)) {   // nenhum(a) médico(a) com horário livre pela regra de antecedência: mostra quem atende, para escolher de preferência
        const MSG = {
          fora_do_escopo: 'Esta consulta só a equipe agenda.',
          sem_plano: r.motivo === 'convenio_nao_atendido' ? `A clínica não atende esta consulta pelo ${quem}.` : r.motivo === 'plano_do_cadastro_necessario' ? `Não conseguimos mostrar os horários de ${quem} com o plano e o produto informados.` : `Não marcamos ${quem} pelo site.`,
          sem_horarios: `Não há horário livre nos próximos 45 dias para ${quem}.`,
          indisponivel: 'Não conseguimos consultar a agenda agora.', limite: 'A agenda está muito ocupada agora. Tente de novo em instantes.'
        };
        const m = d.lista.length && r.lista.length ? `Os horários livres estão a menos de ${S.config().antecedencia_horas} horas, e pelo site só marcamos com mais antecedência.` : (MSG[r.estado] || 'Nenhum horário disponível.');
        mostrar('Sem horário pelo site', st.procNome, h('div', {}, h('div', { class: 'marc-aviso' }, m + ' Você pode deixar uma pré-marcação.'),
          d.lista.length ? h('div', {}, h('p', { class: 'sub', style: 'margin:0 0 6px' }, 'Se quiser, diga com qual médico(a) prefere. Quando houver horário, você escolhe voltando a este link.'),
            listaOpcoes(() => escolher('qualquer', 'Tanto faz'), 'Sem preferência')) : null,
          r.estado === 'indisponivel' || r.estado === 'limite' ? tentar() : null,
          h('button', { class: 'marc-bt', type: 'button', onclick: () => { if (!st.medico) { st.medico = 'qualquer'; st.medicoNome = 'Tanto faz'; } st.semHorario = m; salvar(); continuar(); } }, 'Fazer pré-marcação'), barraAtualizar(d)),
          { botoes: [st.hist.length ? h('button', { class: 'marc-bt sec', type: 'button', onclick: voltar }, 'Voltar') : null] });
        return;
      }
      const quemMarca = (st.ident && st.ident.acesso) || (ctx.ident && ctx.ident.acesso) || null;
      const set = (id, nome) => {
        if (st.medico !== id || st.semHorario) invalidarHorario(); st.medico = id; st.medicoNome = nome; salvar(); desenhar();
        if (id !== 'qualquer' && S.checarMedico) {   // 1ª trava da regra "primeira consulta": avisa já aqui, antes de gastar o tempo do paciente
          const proc0 = st.procId;
          ctx.regraProm = S.checarMedico(proc0, nome, quemMarca, pagador(st)).then((r) => {
            ctx.avisoMed = r && r.verificado && !r.liberado ? { id, msg: r.mensagem } : null;
            ctx.regraMed = r && r.verificado && r.liberado && (r.blocos === 2 || r.aPartirDe || r.primeira || r.aviso) ? { medico: id, blocos: r.blocos, primeira: r.primeira, aPartirDe: r.aPartirDe, ultimo: r.ultimo, lotados: r.lotados || [], aviso: r.aviso || '' } : null;   // 2 blocos seguidos (1ª consulta) / a partir de Y (retorno recente) / dias/turnos lotados de primeira consulta
            if (S.definirRegraMedico) S.definirRegraMedico(ctx.regraMed);
            if (st.passo === 'medico' && st.medico === id && st.procId === proc0) desenhar();
          }).catch(() => { ctx.regraMed = null; if (S.definirRegraMedico) S.definirRegraMedico(null); });
        } else { ctx.avisoMed = null; ctx.regraMed = null; if (S.definirRegraMedico) S.definirRegraMedico(null); }
      };
      const avisoMed = ctx.avisoMed && ctx.avisoMed.id === st.medico && st.medico !== 'qualquer' ? h('div', { class: 'marc-aviso', role: 'alert' }, 'Atenção: este pedido vai para a pré-marcação. ' + ctx.avisoMed.msg) : null;
      mostrar('Qual médico(a)?', `${pl(d.lista.filter((x) => x.horarios).length, 'profissional', 'profissionais')} com horário nos próximos 45 dias.`, h('div', {}, avisoMed, h('div', { class: 'marc-lista', role: 'radiogroup' },
        opcao({ icone: '🔁', titulo: 'Tanto faz', detalhe: 'Ver os horários de todos(as)', sel: st.medico === 'qualquer', onclick: () => set('qualquer', 'Tanto faz') }),
        ...d.lista.map((x) => opcao({ icone: '👩‍⚕️', titulo: x.nome, detalhe: x.horarios ? pl(x.horarios, 'horário disponível', 'horários disponíveis') : 'Sem horário livre agora', off: !x.horarios, sel: st.medico === x.id, onclick: () => set(x.id, x.nome) }))), barraAtualizar(d)), { botoes: botoesPadrao(), foco: false });
    },
    pagto() {
      const o = (v, ic, t, d) => opcao({ icone: ic, titulo: t, detalhe: d, sel: st.pagto === v, onclick: () => { st.pagto = v; if (v !== 'convenio') { st.convId = ''; st.convNome = ''; st.plano = ''; st.planoId = ''; st.cart = { anexada: false, semAgora: false, foto: '' }; } invalidarHorario(); st.medico = ''; st.medicoNome = ''; salvar(); redesenhar(); } });
      const part = st.pagto === 'particular' && st.preco != null ? h('div', { class: 'marc-info' }, `Valor particular de ${st.procNome}: `, h('b', {}, dinheiro(st.preco)), S.modoReal() ? '.' : ' (valor fictício de teste).') : null;
      mostrar('Como será o pagamento?', `Atendimento ${st.ident.tipo === 'filho' ? 'para ' + (st.ident.nomeCrianca || 'a criança') : 'para você'}.`, h('div', {}, h('div', { class: 'marc-lista', role: 'radiogroup' },
        o('particular', '💳', 'Particular', 'Pago direto à clínica'), o('convenio', '🏥', 'Convênio', 'Plano de saúde')), part), { botoes: botoesPadrao() });
    },
    async conv() {
      if (!ctx.convenios) { mostrar('Qual é o seu plano de saúde?', '', h('div', { class: 'marc-lista' }, h('div', { class: 'marc-esq' }), h('div', { class: 'marc-esq' })), { botoes: botoesPadrao({ off: true }) }); ctx.convenios = await S.convenios(); }
      if (st.passo !== 'conv') return;
      const set = (id, nome) => { if (st.convId !== id) { st.plano = ''; st.planoId = ''; st.cart = { anexada: false, semAgora: false, foto: '' }; invalidarHorario(); st.medico = ''; st.medicoNome = ''; } st.convId = id; st.convNome = nome; salvar(); if (id === NAO_SEI) continuar(); else redesenhar(); };   // "Não sei" já segue para a pré-marcação
      mostrar('Qual é o seu plano de saúde?', 'Escolha o plano. Na próxima etapa você escolhe o produto.', h('div', { class: 'marc-lista', role: 'radiogroup' },
        ...ctx.convenios.map((c) => opcao({ icone: '🏥', titulo: c.nome, sel: st.convId === c.id, onclick: () => set(c.id, c.nome) })),
        opcao({ icone: '❓', titulo: 'Não sei', detalhe: `Faça uma pré-marcação e volte a este link em até ${S.config().prazo_pre_horas} horas para informar`, sel: st.convId === NAO_SEI, onclick: () => set(NAO_SEI, 'Não sei') })), { botoes: botoesPadrao(), foco: false });
    },
    async plano() {
      const nomeConv = st.convNome, op = st.convId;
      let refrescar = () => {};   // escolher um plano só repinta a lista: a tela não volta ao topo
      const escolher = (valor, rotulo) => { if (st.planoId !== valor || st.plano !== rotulo) { invalidarHorario(); st.medico = ''; st.medicoNome = ''; } /* a foto da carteirinha continua valendo */ st.planoId = valor; st.plano = rotulo; salvar(); refrescar(); };
      const naoSei = opcao({ icone: '❓', titulo: 'Não sei agora', detalhe: `Faça uma pré-marcação e volte a este link em até ${S.config().prazo_pre_horas} horas para informar`, sel: st.plano === NAO_SEI, onclick: () => { st.plano = NAO_SEI; st.planoId = ''; invalidarHorario(); st.medico = ''; st.medicoNome = ''; salvar(); continuar(); } });   // já segue para a pré-marcação
      mostrar('Qual é o seu produto?', `Plano: ${nomeConv}. Carregando os produtos…`, h('div', { class: 'marc-lista' }, h('div', { class: 'marc-esq' }), h('div', { class: 'marc-esq' })), { botoes: botoesPadrao({ off: true }), foco: false });
      const primeira = await S.planos(op, '');
      if (st.passo !== 'plano') return;
      if (!primeira.itens.length) {   // sem lista de planos (ex.: "Outro convênio" ou falha): texto livre
        const campo = h('input', { class: 'marc-busca', type: 'text', id: 'marcPlano', placeholder: 'Ex.: Nacional Flex, Básico', 'aria-label': 'Nome do produto', autocomplete: 'off', maxlength: 60, value: st.plano && st.plano !== NAO_SEI ? st.plano : '' });
        campo.addEventListener('input', () => { st.plano = campo.value.trim(); st.planoId = ''; salvar(); erro(''); });
        mostrar('Qual é o seu produto?', `Plano: ${nomeConv}. Digite o nome do produto que está na carteirinha.`, h('div', {}, campo, h('div', { class: 'marc-lista', style: 'margin-top:4px' }, naoSei)), { botoes: botoesPadrao(), foco: false });
        return;
      }
      const busca = h('input', { class: 'marc-busca', type: 'search', id: 'marcPlanoBusca', placeholder: 'Buscar o produto pelo nome', 'aria-label': 'Buscar produto', autocomplete: 'off' });
      const lista = h('div', { class: 'marc-lista', role: 'radiogroup' }), nota = h('p', { class: 'sub', style: 'margin:0 0 8px' });
      let tempo = null, seq = 0;
      let ultimo = null, ultimoTexto = '';
      const pintar = (r, texto) => {
        ultimo = r; ultimoTexto = texto;
        nota.textContent = r.total > r.itens.length ? `Mostrando ${r.itens.length} de ${r.total} produtos${texto ? ' para "' + texto + '"' : ''}. Digite mais letras para achar o seu.` : `${pl(r.total, 'produto')} do plano ${nomeConv}.`;
        lista.replaceChildren(...(r.itens.length ? r.itens.map((p) => opcao({ icone: '📄', titulo: p.rotulo, sel: st.planoId === p.valor, onclick: () => escolher(p.valor, p.rotulo) })) : [h('p', { class: 'sub' }, 'Nenhum produto com esse nome. Tente outras letras ou toque em "Não sei".')]));
      };
      busca.addEventListener('input', () => { clearTimeout(tempo); const q = busca.value.trim(), n = ++seq; tempo = setTimeout(async () => { const r = await S.planos(op, q); if (n === seq && st.passo === 'plano') pintar(r, q); }, 300); });
      refrescar = () => pintar(ultimo, ultimoTexto);
      pintar(primeira, '');
      mostrar('Qual é o seu produto?', `Plano: ${nomeConv}. O produto está escrito na carteirinha.`, h('div', {}, busca, nota, lista, h('div', { class: 'marc-lista', style: 'margin-top:10px' }, naoSei)), { botoes: botoesPadrao(), foco: false });
    },
    cart() {
      // Dois botões, porque só "image/*" deixa o celular escolher sozinho (em alguns abre só a galeria): um abre a CÂMERA direto (capture), o outro a galeria/arquivos.
      const entrada = h('input', { type: 'file', accept: 'image/*', capture: 'environment', id: 'marcFoto', style: 'position:absolute;left:-9999px', 'aria-label': 'Tirar foto da carteirinha', tabindex: '-1' });
      const galeria = h('input', { type: 'file', accept: 'image/*', id: 'marcFotoGaleria', style: 'position:absolute;left:-9999px', 'aria-label': 'Escolher foto da carteirinha na galeria', tabindex: '-1' });
      const prev = st.cart.foto ? h('img', { class: 'marc-foto', src: st.cart.foto, alt: 'Foto da carteirinha enviada' }) : null;
      const lerFoto = (ent) => {
        const f = ent.files && ent.files[0]; if (!f) return;
        const rd = new FileReader();
        rd.onload = () => {
          const im = new Image();
          im.onload = () => { const e = Math.min(1, 720 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * e); c.height = Math.round(im.height * e); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); st.cart = { anexada: true, semAgora: false, foto: c.toDataURL('image/jpeg', .7) }; invalidarHorario(); salvar(); desenhar(); };
          im.onerror = () => erro('Não foi possível ler essa imagem. Tente outra foto.'); im.src = rd.result;
        };
        rd.readAsDataURL(f);
        ent.value = '';   // permite escolher de novo a mesma foto
      };
      entrada.addEventListener('change', () => lerFoto(entrada));
      galeria.addEventListener('change', () => lerFoto(galeria));
      mostrar('Foto da carteirinha', 'Envie uma foto da frente da carteirinha do convênio.', h('div', {},
        prev,
        h('div', { class: 'marc-foto-bts' },
          h('button', { class: 'marc-bt', id: 'marcFotoCamera', type: 'button', onclick: () => entrada.click() }, st.cart.anexada ? '📷 Tirar outra foto' : '📷 Tirar foto agora'),
          h('button', { class: 'marc-bt sec', id: 'marcFotoGal', type: 'button', onclick: () => galeria.click() }, st.cart.anexada ? '🖼 Escolher outra da galeria' : '🖼 Escolher da galeria')), entrada, galeria,
        st.cart.anexada ? null : h('button', { class: 'marc-link', type: 'button', onclick: () => { st.cart.semAgora = true; salvar(); continuar(); } }, 'Não tenho agora'),
        st.cart.semAgora && !st.cart.anexada ? h('div', { class: 'marc-aviso' }, `Sem a foto, você faz uma pré-marcação e tem ${S.config().prazo_pre_horas} horas para voltar a este link e enviá-la.`) : null), { botoes: botoesPadrao() });
    },
    async horario() {
      const carregando = () => mostrar('Escolha o dia e o horário', `${st.procNome}`, h('div', { 'aria-busy': 'true' }, h('p', { class: 'sub' }, 'Consultando horários disponíveis…'), h('div', { class: 'marc-esq' }), h('div', { class: 'marc-esq' })), { botoes: botoesPadrao({ off: true }), foco: false });
      carregando();
      if (ctx.regraProm) await ctx.regraProm.catch(() => {});   // a regra do(a) médico(a) precisa estar pronta antes de mostrar os horários
      let r;
      try { r = await S.disponibilidade({ procId: st.procId, medico: st.medico, pagador: pagador(st) }); }
      catch {
        if (st.passo !== 'horario') return;
        mostrar('Não conseguimos consultar os horários', 'A agenda não respondeu agora.', h('div', {},
          h('div', { class: 'marc-aviso' }, st.remarcando ? 'Você pode tentar de novo. Enquanto isso, o seu horário atual continua valendo.' : 'Você pode tentar de novo ou deixar uma pré-marcação e voltar a este link para escolher o horário.'),
          h('button', { class: 'marc-bt sec', type: 'button', onclick: () => desenhar() }, 'Tentar de novo')),
          { botoes: [st.hist.length ? h('button', { class: 'marc-bt sec', type: 'button', onclick: voltar, style: 'flex:0 0 34%' }, 'Voltar') : null, st.remarcando ? h('button', { class: 'marc-bt', type: 'button', onclick: () => { limpar(); st = null; acompanhar(); } }, 'Manter o meu horário') : h('button', { class: 'marc-bt', type: 'button', onclick: () => { st.slot = null; st.semHorario = 'A agenda não respondeu.'; salvar(); continuar(); } }, 'Fazer pré-marcação')] });
        return;
      }
      if (st.passo !== 'horario') return;
      const semRegra = !r.dias.length, motivoSemRegra = semRegra ? motivoSemDia(r, st.pagto === 'particular' ? 'Particular' : st.convNome) : '';
      let avisoDesejado = null;
      if (st.avisoHorario) { avisoDesejado = h('div', { class: 'marc-aviso' }, st.avisoHorario + ' Escolha outro horário.'); delete st.avisoHorario; salvar(); }
      if (st.slotDesejado) {
        const sd = st.slotDesejado, dd0 = r.dias.find((x) => x.data === sd.data), ach = dd0 && dd0.horarios.find((x) => x.hora === sd.hora && x.profissional === sd.profissional);
        if (ach) { st.slot = { data: sd.data, hora: sd.hora, unidade: ach.unidade, profissional: ach.profissional, local: ach.local, profId: ach.profId }; avisoDesejado = h('div', { class: 'marc-info' }, 'O horário que você escolheu continua disponível. Confirme abaixo.'); }
        else avisoDesejado = h('div', { class: 'marc-aviso' }, `O horário que você escolheu (${quandoTxt(sd)}) não está mais disponível. Escolha outro.`);
        delete st.slotDesejado; salvar();
      }
      const proc0 = st.procId, med0 = st.medico, pag0 = pagador(st), porMes = S.disponibilidadeMes ? (y, m) => S.disponibilidadeMes({ procId: proc0, medico: med0, pagador: pag0, ano: y, mes: m }).then((x) => x.dias) : null;
      const cal = semRegra ? null : calendario({ dias: r.dias, diaInicial: st.slot && st.slot.data, mostrarMedico: st.medico === 'qualquer', carregarMes: porMes, carregadoAte: r.carregadoAte, buscaAte: r.buscaAte,
        marcado: (data, hr) => st.slot && st.slot.data === data && st.slot.hora === hr.hora && st.slot.profissional === hr.profissional,
        aoEscolher: (data, hr) => { st.slot = { data, hora: hr.hora, unidade: hr.unidade, profissional: hr.profissional, local: hr.local, profId: hr.profId }; st.semHorario = ''; salvar(); erro(''); } });
      const regra0 = h('div', { class: 'marc-info' }, 'Horários de ' + (st.medico === 'qualquer' ? 'todos(as)' : st.medicoNome) + (r.consultadoEm ? ' · atualizados às ' + new Date(r.consultadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''));
      const rgMed = ctx.regraMed && ctx.regraMed.medico === st.medico && st.medico !== 'qualquer' ? ctx.regraMed : null, dataBR = (iso) => String(iso).split('-').reverse().join('/');
      const avisoRg = rgMed ? h('div', { class: 'marc-info', id: 'marcAvisoRegra' },
        rgMed.aPartirDe ? `Seu último atendimento${rgMed.ultimo ? ' foi em ' + dataBR(rgMed.ultimo) : ' nesta especialidade foi há pouco tempo'}; você pode marcar a partir de ${dataBR(rgMed.aPartirDe)}.` : null,
        rgMed.blocos === 2 ? (rgMed.aPartirDe ? ' ' : '') + (rgMed.primeira ? 'Por ser a sua primeira consulta com esta médica, ela ocupa 2 horários seguidos' : 'Esta consulta ocupa 2 horários seguidos') + '; mostramos só os dias e horários em que os dois estão livres.' : null,
        rgMed.aviso ? h('div', { id: 'marcAvisoRetorno', style: 'margin-top:6px' }, h('b', {}, 'Atenção: '), rgMed.aviso) : null) : null;
      const cortada = r.truncado ? h('div', { class: 'marc-aviso' }, 'Há muitos horários: mostramos só os mais próximos. Para outra data, fale com a equipe.') : null;
      const regra = r.antecedenciaHoras && (!semRegra || r.bloqueadosPelaRegra) ? h('div', { class: 'marc-aviso' }, `Pelo site, só marcamos com pelo menos ${r.antecedenciaHoras} horas de antecedência.`, r.bloqueadosPelaRegra ? ' Os horários mais próximos só a equipe pode confirmar.' : '') : null;
      mostrar(semRegra ? 'Sem horários pelo site' : 'Escolha o dia e o horário', st.procNome + (st.slot ? '' : ''), h('div', {}, avisoDesejado, regra0, avisoRg, regra, cortada,
        semRegra ? h('div', { class: 'marc-aviso' }, motivoSemRegra + ' Você pode deixar uma pré-marcação.') : cal,
        st.remarcando
          ? h('button', { class: 'marc-link', type: 'button', onclick: () => { limpar(); st = null; acompanhar(); } }, 'Manter o meu horário atual')
          : h('button', { class: 'marc-link', type: 'button', onclick: () => { st.slot = null; st.semHorario = semRegra ? motivoSemRegra : 'Nenhum dos horários oferecidos serviu.'; salvar(); continuar(); } }, semRegra ? 'Quero fazer uma pré-marcação' : 'Nenhum desses horários serve')),
        { botoes: botoesPadrao({ off: semRegra }), foco: false });
    },
    pre() {
      const causas = pendIds(st).filter((x) => x.id !== 'medico_horario').map((x) => x.rotulo), precisa = precisaCompletar(st);
      mostrar('Quer deixar uma pré-marcação?', null, h('div', {},
        h('div', { class: 'marc-aviso' }, h('b', {}, precisa ? 'O que falta você informar:' : 'Por que não dá para marcar agora:'), h('ul', { class: 'marc-regras', style: 'margin:6px 0 0' }, ...(causas.length ? causas : [motivoPre(st)]).map((t) => h('li', {}, t))), st.cpfPend ? h('p', { class: 'sub', id: 'marcCpfPorque', style: 'margin:8px 0 0' }, textoCpf(st.cpfPend.motivo, st.ident, st.cpfPend.com) + ' Atualize em Meus dados e volte a este link.') : null,
          h('p', { id: 'marcNaoGarante', style: 'margin:10px 0 0;font-size:15px;font-weight:600' }, 'Ela não garante o horário. ', precisa ? 'Em até ' + S.config().prazo_pre_horas + ' horas, resolva o que falta (a consulta é marcada) ou envie a mensagem pelo WhatsApp para a equipe poder ajudar.' : 'Envie a mensagem pelo WhatsApp para a equipe poder ajudar e aguarde a confirmação da clínica.')),
        h('div', { class: 'marc-lista', role: 'radiogroup' },
          opcao({ icone: '✅', titulo: 'Sim, quero a pré-marcação', detalhe: 'Você escolhe o horário preferido', sel: st.pre.aceita === 'sim', onclick: () => { st.pre.aceita = 'sim'; salvar(); if (st.pre.ciencia) redesenhar(); else { redesenhar(); abrirCiencia(); } } }),
          opcao({ icone: '✖️', titulo: 'Não, obrigado(a)', detalhe: st.completando ? 'Continua pendente até o prazo' : 'Nada é enviado', sel: st.pre.aceita === 'nao', onclick: () => { st.pre.aceita = 'nao'; salvar(); redesenhar(); } })),
        st.pre.aceita === 'sim' ? h('div', { style: 'margin-top:14px' },
          st.pre.ciencia ? h('button', { class: 'marc-bt vermelho', type: 'button', id: 'marcCienteOk', disabled: true, style: 'width:100%' }, '✔ Ciência registrada') : h('button', { class: 'marc-bt vermelho', type: 'button', id: 'marcCienteAbrir', style: 'width:100%', onclick: abrirCiencia }, 'Ler as regras e dar ciência'),
          st.pre.ciencia ? h('div', { style: 'margin-top:12px' }, blocoCiencia(st.pre.ciencia)) : null) : null),
        { botoes: botoesPadrao() });
    },
    pre2() { TELAS.pre(); },
    async prefer() {
      const quemTxt = `${st.procNome}${st.medico && st.medico !== 'qualquer' ? ' · ' + st.medicoNome : ''}`;
      mostrar('Qual horário você prefere?', quemTxt, h('div', { 'aria-busy': 'true' }, h('p', { class: 'sub' }, 'Buscando os horários, só um instante.'), h('div', { class: 'marc-esq' }), h('div', { class: 'marc-esq' })), { botoes: botoesPadrao({ off: true }), foco: false });
      const semProduto = st.pagto !== 'particular' && !st.planoId;   // sem o produto do plano não há horário para mostrar (nunca o do Particular no lugar)
      let r = null;
      if (!semProduto && S.CATALOGO.some((x) => x.id === st.procId)) { try { r = await S.disponibilidade({ procId: st.procId, medico: st.medico, pagador: pagador(st) }); } catch { r = null; } }
      if (st.passo !== 'prefer') return;
      const per = (v, t) => h('button', { class: 'marc-chip', type: 'button', role: 'radio', 'aria-checked': String(st.pre.periodo === v), onclick: () => { st.pre.periodo = st.pre.periodo === v ? '' : v; salvar(); redesenhar(); } }, t);
      const dia = (v, t) => h('button', { class: 'marc-chip', type: 'button', role: 'checkbox', 'aria-checked': String(st.pre.dias.includes(v)), onclick: () => { st.pre.dias = st.pre.dias.includes(v) ? st.pre.dias.filter((x) => x !== v) : st.pre.dias.concat(v); salvar(); redesenhar(); } }, t);
      const temCal = !!(r && r.dias.length);   // com calendário, o período e os dias são os filtros do próprio calendário (um só lugar); sem horário real, ficam aqui
      const blocoPeriodo = temCal ? null : h('div', {}, h('p', { class: 'sub', style: 'margin:14px 0 4px' }, 'Melhor período'), h('div', { class: 'marc-chips', role: 'radiogroup' }, per('manha', 'Manhã'), per('tarde', 'Tarde'), per('qualquer', 'Tanto faz')),
        h('p', { class: 'sub', style: 'margin-bottom:4px' }, 'Dias da semana (opcional)'), h('div', { class: 'marc-chips' }, ...[['seg', 'Seg'], ['ter', 'Ter'], ['qua', 'Qua'], ['qui', 'Qui'], ['sex', 'Sex'], ['sab', 'Sáb']].map(([v, t]) => dia(v, t))));
      let seletor = null;
      if (!temCal && st.slot) { st.slot = null; salvar(); }   // horário guardado de antes (outro pagador) não segue no pedido
      if (r && r.dias.length) {   // com horário real: calendário em verde para a pessoa já escolher; sem horário, segue só com período e dias (abaixo)
        const proc0 = st.procId, med0 = st.medico, pag0 = pagador(st);
        const DIA3 = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
        const cal = calendario({ dias: r.dias, diaInicial: st.slot && st.slot.data, mostrarMedico: st.medico === 'qualquer', carregadoAte: r.carregadoAte, buscaAte: r.buscaAte, tantoFaz: true,
          filtroInicial: { per: st.pre.periodo, dow: st.pre.dias.map((d) => DIA3.indexOf(d)).filter((i) => i >= 0) },
          aoFiltrar: (f) => { st.pre.periodo = f.per; st.pre.dias = f.dow.map((i) => DIA3[i]); salvar(); erro(''); },
          carregarMes: S.disponibilidadeMes ? (y, m) => S.disponibilidadeMes({ procId: proc0, medico: med0, pagador: pag0, ano: y, mes: m }).then((x) => x.dias) : null,
          marcado: (data, hr) => st.slot && st.slot.data === data && st.slot.hora === hr.hora && st.slot.profissional === hr.profissional,
          aoEscolher: (data, hr) => { st.slot = st.slot && st.slot.data === data && st.slot.hora === hr.hora && st.slot.profissional === hr.profissional ? null : { data, hora: hr.hora, unidade: hr.unidade, profissional: hr.profissional, local: hr.local, profId: hr.profId }; salvar(); erro(''); } });
        seletor = h('div', {}, h('p', { class: 'marc-info', style: 'font-size:15px;margin:0 0 8px' }, 'Escolha um dia e um horário. Se ele for ocupado antes de você confirmar, você escolhe outro. Se preferir, marque só o período e os dias da semana nos filtros.'),
          cal);
      }
      mostrar('Qual horário você prefere?', quemTxt + (temCal ? '' : semProduto && st.pagto === 'convenio' ? '. Os horários aparecem quando você informar o plano de saúde e o produto; por enquanto, diga o melhor período.' : '. Não há horário real para escolher agora; diga o melhor período.'), h('div', {}, seletor, blocoPeriodo), { botoes: botoesPadrao(), foco: false });
    },
    regras() {
      const chk = h('input', { type: 'checkbox', id: 'marcRegras', checked: st.regras });
      chk.addEventListener('change', () => { st.regras = chk.checked; salvar(); erro(''); });
      mostrar('Cancelamento e remarcação', 'Leia com atenção antes de confirmar.', h('div', {}, h('div', { class: 'marc-card' }, h('ul', { class: 'marc-regras' }, ...politicaPara(!!motivoPre(st), precisaCompletar(st)).map((t) => h('li', {}, t)))),
        st.preparo ? h('div', { class: 'marc-info' }, h('b', {}, 'Preparo: '), st.preparo) : null,
        h('label', { class: 'marc-chk' }, chk, h('span', {}, 'Li e concordo com as condições de cancelamento e remarcação.'))), { botoes: botoesPadrao() });
    },
    resumo() {
      const pre = !!motivoPre(st), id = st.ident;
      const pagtoTxt = st.pagto === 'particular' ? 'Particular' + (st.preco != null ? ' · ' + dinheiro(st.preco) : '') : st.pagto === 'convenio' ? `Convênio · plano: ${st.convId === NAO_SEI ? 'não sei' : st.convNome}${st.convId !== NAO_SEI ? ' · produto: ' + (st.plano === NAO_SEI ? 'não sei' : st.plano) : ''}` : 'Não sei';
      const lin = (rot, val, passo) => h('tr', {}, h('td', {}, rot), h('td', {}, h('b', {}, val), passo ? h('button', { class: 'marc-link ed', type: 'button', style: 'min-height:0;padding:0', onclick: () => { st.retorno = true; irPara(passo); } }, 'Corrigir') : null));
      const quando = st.slot ? quandoTxt(st.slot) + (st.slot.local ? ` · ${st.slot.local}` : '') + (st.slot.unidade ? ` · ${st.slot.unidade}` : '') : pre ? `Pré-marcação · ${{ manha: 'manhã', tarde: 'tarde', qualquer: 'qualquer período' }[st.pre.periodo] || ''}${st.pre.dias.length ? ' · ' + st.pre.dias.join(', ') : ''}` : '';
      mostrar('Confira os dados', null, h('div', {},
        h('div', { class: 'marc-tipo ' + (pre ? 'pre' : 'ok') }, pre ? 'PRÉ-MARCAÇÃO · ainda não confirmada' : 'MARCAÇÃO'),
        h('div', { class: 'marc-card' }, h('table', { class: 'marc-res' }, h('tbody', {},
          lin('Paciente', id.tipo === 'filho' ? id.nomeCrianca : id.nome), id.tipo === 'filho' ? lin('Responsável', id.nome) : null, lin('Contato', id.telefone + ' · ' + id.email),
          lin('Pagamento', pagtoTxt, 'pagto'), lin('Consulta', st.procNome, 'proc'), lin(pre ? 'Médico(a) de interesse' : 'Médico(a)', st.slot ? st.slot.profissional : (!st.medico || st.medico === 'qualquer') ? 'Tanto faz' : st.medicoNome, 'medico'),
          aplica.cart(st) ? lin('Carteirinha', st.cart.anexada ? (pre ? 'Foto anexada · envie no WhatsApp' : 'Foto anexada') : 'Não enviada', 'cart') : null,
          lin(pre ? (st.slot ? 'Horário desejado' : 'Preferência') : 'Data e horário', quando + (pre && st.slot ? ' (provisório)' : ''), pre ? (st.slot || st.pre.periodo ? 'prefer' : 'pre') : 'horario')))),
        pre ? h('div', { class: 'marc-info', id: 'marcResumoZap' }, h('b', {}, 'Mensagem ainda não enviada. '), 'Ao continuar, o site registra a pré-marcação e abre o WhatsApp (nesta mesma página) com a mensagem pronta. Toque em Enviar no WhatsApp para a equipe poder ajudar e aguarde a confirmação da clínica.', precisaCompletar(st) ? ` Se você resolver o que falta sozinho em até ${S.config().prazo_pre_horas} horas, a consulta é marcada.` : '', '') : null,
        pre && st.pagto === 'convenio' ? h('div', { class: 'marc-aviso', id: 'marcResumoCarteirinha' }, h('b', {}, '📎 Antes de enviar: '), 'se você tem a carteirinha do convênio, anexe os dados dela na mensagem do WhatsApp (toque no clipe 📎 e escolha a foto da carteirinha, frente e verso). Isso facilita o agendamento.') : null,
        pre ? h('div', { class: 'marc-aviso', id: 'marcResumoPendencias' }, precisaCompletar(st) ? [h('b', {}, 'Falta você informar: '), pendencias(st).join('; '), '.'] : [h('b', {}, 'A equipe vai conferir: '), motivoPre(st)]) : null),
        { botoes: [h('button', { class: 'marc-bt sec', type: 'button', onclick: voltar, style: 'flex:0 0 34%' }, 'Voltar'), h('button', { class: 'marc-bt verde', type: 'button', id: 'marcConfirmar', onclick: pre ? confirmarComWhats : () => confirmar() }, pre ? ABRIR_WHATS : 'Confirmar marcação')] });
    }
  };
  function redesenhar() { const y = corpo ? corpo.scrollTop : 0; desenhar(); if (corpo) corpo.scrollTop = y; }   // para quem toca numa opção de lista longa: a tela não volta ao topo
  // Trocou o convênio depois de escolher a consulta? Se ninguém atende, não segue para médico, horário nem resumo.
  const DEPOIS_DA_CONSULTA = new Set(['medico', 'horario', 'pre2', 'prefer', 'regras', 'resumo']);
  async function conferirConvenio() {
    const passo = st.passo, proc0 = st.procId, regra = await atendidosDe(st);
    if (!st || st.passo !== passo || st.procId !== proc0 || !ninguemAtende(regra, proc0)) return;
    const nome = st.procNome, conv = st.convNome;
    Object.assign(st, { procId: '', procNome: '', medico: '', medicoNome: '' }); invalidarHorario(); st.hist = st.hist.filter((p) => !DEPOIS_DA_CONSULTA.has(p) && p !== 'proc'); st.passo = 'proc'; salvar();
    await TELAS.proc(); erro(`A clínica não atende ${nome} pelo ${conv}.`);
  }
  function desenhar() { if (st && st.procId && DEPOIS_DA_CONSULTA.has(st.passo) && convenioDe(st)) conferirConvenio(); cancelarBuscaConsulta(); pararAcomp(); clearInterval(tMed); tMed = null; if (!st || !st.ident) { fechar(); return; } ajustarTopo(); btnVoltar.hidden = false; const f = TELAS[st.passo]; if (f) f(); else irPara('pagto', { empilhar: false }); }

  /* ---------- confirmação e resultado ---------- */
  /* ---------- marcação REAL: o que fazer quando o servidor não marcou ---------- */
  const semEspaco = () => S.modoReal() ? 'Não coube neste aparelho. Libere espaço e tente de novo.' : 'Não coube neste aparelho. Libere espaço (⚙ Configurar teste > Apagar dados do teste) e tente de novo.';
  const REAL_HORARIO = new Set(['horario_ocupado', 'antecedencia', 'primeira_lotada', 'convenio_lotado']);
  const REAL_PIN = new Set(['bloqueado', 'sessao']);
  const REAL_REPETIR = new Set(['rede', 'limite', 'limite_servidor', 'indisponivel', 'erro']);
  const textoReal = (f) => f.mensagem || 'Não foi possível concluir agora. Tente de novo.';
  function avisoPin(f, botao) {
    if (botao) { botao.disabled = false; botao.textContent = 'Tentar de novo'; }
    const e = document.getElementById('marcErro'); if (!e) return;
    e.textContent = textoReal(f) + ' '; e.append(h('button', { class: 'marc-link', type: 'button', style: 'min-height:0;padding:0', onclick: () => location.reload() }, 'Digitar o PIN'));
  }
  // Não deu para marcar na hora (falta CPF, regra da clínica, convênio, etc.): oferece a pré-marcação. O horário escolhido vira "horário desejado (provisório)".
  function virarPreMarcacao(f) {
    st.semHorario = f.motivo === 'incerto' ? `A confirmação do horário não chegou. A equipe confere no Klingo se ele foi marcado${f.protocolo ? ' (código ' + f.protocolo + ')' : ''}.` : textoReal(f);
    st.cpfPend = REAL_ATUALIZAR.has(f.motivo) ? { motivo: f.motivo, com: f.com || '', rotulo: rotuloCpf(f.motivo, st.ident) } : null;   // vira "O que falta você informar" + prazo de 24 h, em vez de "a equipe confere"
    st.pre =Object.assign({ periodo: '', dias: [] }, st.pre, { aceita: '', ciencia: null }); st.retorno = true; salvar(); irPara('pre2');
  }
  // Paciente novo na clínica: pergunta UMA vez o sexo e o nome da mãe (o Klingo exige o sexo para criar o cadastro), guarda no cadastro do acesso rápido e segue com a marcação.
  function telaDadosCadastro() {
    const crianca = st.ident.tipo === 'filho', quem = crianca ? (st.ident.nomeCrianca || 'a criança') : 'você', pessoa = (st.ident.acesso && st.ident.acesso.pessoa) || (ctx.ident && ctx.ident.acesso && ctx.ident.acesso.pessoa) || 'eu';
    let sexo = '';
    const lista = h('div', { class: 'marc-lista', role: 'radiogroup', 'aria-label': 'Sexo' });
    const mae = h('input', { class: 'marc-busca', type: 'text', id: 'marcMae', maxlength: 100, autocomplete: 'off', placeholder: 'Nome completo da mãe (opcional)', 'aria-label': 'Nome da mãe' });
    const pintar = () => lista.replaceChildren(...[['F', 'Feminino'], ['M', 'Masculino']].map(([v, t]) => opcao({ titulo: t, sel: sexo === v, onclick: () => { sexo = v; pintar(); erro(''); } })));
    pintar();
    const ok = h('button', { class: 'marc-bt verde', type: 'button', id: 'marcSalvarDados', onclick: async () => {
      if (!sexo) { erro('Escolha o sexo para continuar.'); return; }
      ok.disabled = true; ok.textContent = 'Salvando…';
      try { await S.salvarDadosCadastro(pessoa, { sexo, mae: mae.value.trim() }); }
      catch (e) {
        ok.disabled = false; ok.textContent = 'Salvar e marcar';
        const f = e && e.real; if (f && REAL_PIN.has(f.motivo)) { avisoPin(f, ok); return; }
        erro(f && f.campo === 'mae' ? 'Confira o nome da mãe (mínimo de 3 letras, sem símbolos).' : f ? textoReal(f) : 'Não foi possível salvar agora. Tente de novo.'); return;
      }
      desenhar(); confirmar();   // volta ao resumo e faz a marcação
    } }, 'Salvar e marcar');
    mostrar('Primeira vez na clínica', `Para criar ${crianca ? 'o cadastro de ' + quem : 'o seu cadastro'} na clínica precisamos de duas informações. Só pedimos agora: ficam guardadas e não perguntamos de novo.`,
      h('div', {}, h('p', { class: 'sub', style: 'margin:0 0 6px' }, crianca ? 'Sexo de ' + quem : 'Seu sexo'), lista, h('p', { class: 'sub', style: 'margin:14px 0 6px' }, 'Nome da mãe'), mae),
      { progresso: false, foco: false, botoes: [h('button', { class: 'marc-bt sec', type: 'button', onclick: () => desenhar(), style: 'flex:0 0 34%' }, 'Voltar'), ok] });
  }
  // CPF repetido, ausente ou que não bate com a clínica: pede para a pessoa ATUALIZAR o cadastro, avisando que sem isso o pedido vira pré-marcação (não marca direto).
  const REAL_ATUALIZAR = new Set(['cpf_repetido', 'sem_cpf', 'nao_confere', 'sem_cpf_proprio']);
  const navegar = (url) => (window.CSI_NAV ? window.CSI_NAV(url) : (location.href = url));
  const eFilho = (ident) => !!ident && ident.tipo === 'filho', quemCpf = (ident) => (eFilho(ident) ? (ident.nomeCrianca || 'a criança') : 'você');
  // O que a pessoa lê na tela (explicação completa) e o que vai na lista "O que falta você informar" (curto: o servidor guarda 120 letras).
  const textoCpf = (motivo, ident, com) => { const crianca = eFilho(ident), quem = quemCpf(ident); return {
    cpf_repetido: `O CPF de ${quem} também está cadastrado para ${com || 'outra pessoa'}. Cada pessoa precisa do próprio CPF.`,
    sem_cpf_proprio: `${crianca ? quem + ' usa' : 'O cadastro usa'} o CPF do responsável. Cada pessoa precisa do próprio CPF.`,
    sem_cpf: `Falta o CPF de ${quem} no cadastro.`,
    nao_confere: `Os dados de ${quem} (CPF ou data de nascimento) não batem com o cadastro da clínica. Confira o CPF e a data de nascimento.`
  }[motivo]; };
  const rotuloCpf = (motivo, ident) => { const crianca = eFilho(ident), quem = quemCpf(ident); return {
    sem_cpf: crianca ? `CPF de ${quem} no cadastro` : 'Seu CPF no cadastro',
    cpf_repetido: crianca ? `CPF próprio de ${quem} (o atual é repetido)` : 'Seu CPF próprio (o atual é repetido)',
    sem_cpf_proprio: crianca ? `CPF próprio de ${quem} (hoje usa o do responsável)` : 'Seu CPF próprio (hoje usa o de outra pessoa)',
    nao_confere: crianca ? `CPF e nascimento de ${quem} (não batem com a clínica)` : 'Seu CPF e nascimento (não batem com a clínica)'
  }[motivo]; };
  function telaAtualizarCadastro(f) {
    const motivo = textoCpf(f.motivo, st.ident, f.com);
    mostrar('Atualize o cadastro para marcar direto', null, h('div', {},
      h('div', { class: 'marc-aviso', role: 'alert', id: 'marcAtualizarMotivo' }, h('b', {}, 'Precisamos atualizar o cadastro. '), motivo),
      h('div', { class: 'marc-aviso', id: 'marcAtualizarAviso' }, 'Sem atualizar, o seu pedido vira ', h('b', {}, 'pré-marcação'), ': a equipe confirma com você e ', h('b', {}, 'não dá para marcar direto'), ' até o cadastro estar certo. Depois de atualizar, é só voltar aqui e marcar de novo.'),
      h('button', { class: 'marc-bt', type: 'button', id: 'marcAtualizar', style: 'width:100%;margin-top:8px', onclick: () => { salvar(); navegar('acesso/?ir=dados'); } }, 'Atualizar o cadastro agora'),
      h('button', { class: 'marc-link', type: 'button', id: 'marcSeguirPre', onclick: () => virarPreMarcacao(f) }, 'Seguir como pré-marcação')),
      { progresso: false, foco: false, botoes: [h('button', { class: 'marc-bt sec', type: 'button', onclick: () => desenhar() }, 'Voltar')] });
  }
  // "Completar agora" num pedido que parou por causa do CPF: primeiro leva a acertar o cadastro; ao voltar, o horário é conferido de novo e o pedido vira marcação.
  function telaCompletarCpf(cp) {
    mostrar('Acerte o CPF para confirmar', null, h('div', {},
      h('div', { class: 'marc-aviso', role: 'alert', id: 'marcCpfPendMotivo' }, h('b', {}, 'Falta acertar o cadastro. '), textoCpf(cp.motivo, st.ident, cp.com)),
      h('div', { class: 'marc-aviso', id: 'marcCpfPendAviso' }, 'Atualize em ', h('b', {}, 'Meus dados'), ' e volte aqui: o horário é conferido de novo e o pedido vira ', h('b', {}, 'marcação'), '. O pedido continua de onde parou.'),
      h('button', { class: 'marc-bt', type: 'button', id: 'marcAtualizar', style: 'width:100%;margin-top:8px', onclick: () => { salvar(); navegar('acesso/?ir=dados'); } }, 'Atualizar o cadastro agora'),
      h('button', { class: 'marc-link', type: 'button', id: 'marcCpfJaAtualizei', onclick: () => desenhar() }, 'Já atualizei: continuar')),
      { progresso: false, foco: false, botoes: [h('button', { class: 'marc-bt sec', type: 'button', id: 'marcCpfAgoraNao', onclick: () => { limpar(); st = null; acompanhar(); } }, 'Agora não')] });
  }
  function falhaReal(f, botao) {
    if (f.motivo === 'precisa_dados_cadastro') { telaDadosCadastro(); return; }
    if (REAL_PIN.has(f.motivo)) { avisoPin(f, botao); return; }
    if (REAL_ATUALIZAR.has(f.motivo)) { telaAtualizarCadastro(f); return; }
    if (REAL_HORARIO.has(f.motivo)) { st.slot = null; st.avisoHorario = textoReal(f); st.retorno = true; salvar(); irPara('horario'); return; }
    if (REAL_REPETIR.has(f.motivo)) { if (botao) { botao.disabled = false; botao.textContent = 'Tentar de novo'; } erro(textoReal(f)); return; }
    virarPreMarcacao(f);   // sem_acesso, sem_cpf, sem_cadastro_klingo, regra_clinica, plano_nao_resolvido, incerto, ...: a equipe conclui
  }
  // Remarcar: o horário atual continua valendo se algo falhar (não vira pré-marcação).
  function falhaRemarcar(f, botao) {
    if (REAL_PIN.has(f.motivo)) { avisoPin(f, botao); return; }
    if (REAL_HORARIO.has(f.motivo)) { st.slot = null; st.avisoHorario = textoReal(f); salvar(); irPara('horario'); return; }
    if (botao) { botao.disabled = false; botao.textContent = 'Tentar de novo'; }
    erro(textoReal(f) + (f.motivo === 'incerto' ? '' : ' O seu horário atual continua valendo.'));
  }

  // Pré-marcação: registra o pedido e abre o WhatsApp NA MESMA PÁGINA, sem enviar (aba nova podia ser bloqueada pelo navegador e o WhatsApp nunca abria).
  // Ordem: 1) registra o pedido e marca "abriu o WhatsApp"; 2) espera o servidor receber (até 3 s); 3) só então sai da página rumo ao WhatsApp.
  async function confirmarComWhats() {
    let destino = '';
    const abrirZap = (s) => {   // se não der para guardar a abertura, o botão verde da tela seguinte continua valendo
      if (!faltaEnvio(s)) return s;
      try { S.solicitacaoAtualizar(s.protocolo, (y) => { y.dados.whatsapp = Object.assign({}, y.dados.whatsapp, { abertoEm: new Date().toISOString() }); }); } catch { return s; }
      destino = S.whatsappLink(mensagemWhats(s));
      return S.solicitacoes().find((x) => x.protocolo === s.protocolo) || s;
    };
    await confirmar(abrirZap);
    if (destino) await irAoWhats(destino);
  }
  async function confirmar(abrirZap = (s) => s) {
    const b = document.getElementById('marcConfirmar'); if (b) { b.disabled = true; b.textContent = motivoPre(st) ? 'Registrando pré-marcação…' : 'Enviando…'; }
    const { acesso: _acesso, ...identSemAcesso } = st.ident || {}, quemMarca = (st.ident && st.ident.acesso) || (ctx.ident && ctx.ident.acesso) || null;   // quem é a pessoa do acesso vai só à função de marcação; não vai nos dados do pedido
    const pre = !!motivoPre(st), dados = { paciente: identSemAcesso, procId: st.procId, procNome: st.procNome, medico: st.medico, medicoNome: st.medicoNome, pagto: st.pagto, convenio: st.convNome, convId: st.convId, plano: st.plano, planoId: st.planoId, carteirinha: st.cart.anexada, fotoCart: st.cart.foto || '', slot: st.slot, preferencia: pre ? st.pre : null, pendencias: pre ? pendencias(st) : [], pendIds: pre ? pendIds(st).map((x) => x.id) : [], estado: pre ? (() => { const e = JSON.parse(JSON.stringify(st)); delete e.hist; delete e.completando; delete e.remarcando; e.cart.foto = ''; return e; /* a foto fica só em dados.fotoCart (não duplica) */ })() : null };
    try {
      await S.modo(true);   // o administrador pode ter mudado o interruptor: vale o modo de AGORA
      if (st.remarcando) {
        if (!st.slot || pre) { if (b) { b.disabled = false; b.textContent = 'Confirmar marcação'; } erro('Escolha um novo horário para remarcar, ou volte e mantenha o horário atual.'); return; }
        const antigo = S.solicitacoes().find((x) => x.protocolo === st.remarcando);
        const s = antigo && antigo.real ? await S.remarcarReal(st.remarcando, { slot: st.slot }) : S.solicitacaoAtualizar(st.remarcando, (x) => { x.dados.slot = st.slot; x.remarcacoes += 1; x.status = 'marcado'; });
        const proto = st.remarcando; limpar(); st = null; fimTela('ok', s || { protocolo: proto, dados }, true); return;
      }
      if (st.completando) {   // completar uma pré-marcação existente (dentro do prazo)
        const proto = st.completando, pronto = !pre;
        if (pronto && S.modoReal()) {   // agora dá para marcar de verdade: o mesmo protocolo vira marcação no Klingo
          const s = await S.marcar(dados, { preMarcacao: false, acesso: quemMarca, completando: proto });
          limpar(); const id1 = st.ident; st = novo(id1); fimTela('ok', s, false, 'completada'); return;
        }
        const s = S.solicitacaoAtualizar(proto, (x) => { const w0 = x.dados && x.dados.whatsapp; x.dados = dados; if (w0) x.dados.whatsapp = w0; x.motivo = pre ? motivoPre(st) : ''; if (pronto) { x.status = 'marcado'; x.tipo = 'marcacao'; x.completadaEm = new Date().toISOString(); } });
        limpar(); const id0 = st.ident; st = novo(id0); fimTela(pronto ? 'ok' : 'pre', pronto ? s : abrirZap(s), false, pronto ? 'completada' : 'parcial'); return;
      }
      const s = await S.marcar(dados, { preMarcacao: pre, motivo: pre ? motivoPre(st) : '', acesso: quemMarca });
      limpar(); const id = st.ident; st = novo(id); fimTela(pre ? 'pre' : 'ok', pre ? abrirZap(s) : s);
    } catch (e) {
      if (e && e.real) { if (st && st.remarcando) falhaRemarcar(e.real, b); else falhaReal(e.real, b); return; }
      if (b) { b.disabled = false; b.textContent = 'Tentar de novo'; } erro(e && e.codigo === 'armazenamento' ? semEspaco() : 'Não foi possível concluir agora. Tente de novo.'); }
  }
  // "Não" na pré-marcação: só encerra, sem registrar nada nem avisar a equipe. Se já existe uma pré-marcação pendente (completando), ela continua pendente.
  function fim(tipo) {
    const id = st.ident, causas = pendIds(st).filter((x) => x.id !== 'medico_horario').map((x) => x.rotulo);
    if (tipo === 'whats' && st.completando) {   // já existe uma pré-marcação com dados pendentes: continua PENDENTE (com o mesmo prazo); não vira "equipe avisada"
      const s0 = S.solicitacoes().find((x) => x.protocolo === st.completando);
      limpar(); st = novo(id); acompanhar();
      alert('Tudo bem. Sua pré-marcação continua pendente' + (s0 && s0.venceEm ? ' até ' + prazoTxt(s0.venceEm) : '') + '. Volte a este link e toque em Acompanhar para completar. Passado o prazo, ela é cancelada.');
      return;
    }
    limpar(); st = novo(id); fimTela('nao', null);
  }
  // O pedido tem algo que o próprio paciente precisa completar (e pode, voltando ao link)?
  const solPrecisa = (s) => !!(s && s.dados && s.dados.pendencias && s.dados.pendencias.length && !(s.dados.estado && s.dados.estado.procAtivo === false));
  function fimTela(tipo, s, remarc, completou) {
    document.getElementById('marcProg').hidden = true;
    const info = {
      ok: ['✅', remarc ? 'Remarcado!' : completou === 'completada' ? 'Completado!' : 'Marcado!', completou === 'completada' ? 'Você completou a pré-marcação e agora ela é uma marcação.' : s && s.real ? 'Seu horário foi marcado na agenda da clínica.' : 'Seu horário está reservado.'],
      pre: ['🕒', 'Pré-marcação registrada', 'O horário ainda não está confirmado. ' + (zapEnviado(s) ? 'Aguarde a resposta da clínica pelo WhatsApp.' : solPrecisa(s) ? 'Dentro do prazo, resolva o que falta (a consulta é marcada) ou envie a mensagem pelo WhatsApp para a equipe poder ajudar.' : 'Envie a mensagem pelo WhatsApp para a equipe poder ajudar e aguarde a resposta da clínica.') + (solPrecisa(s) ? ' Para resolver sozinho, volte a este link e complete o que falta.' : '')],
      nao: ['👍', 'Tudo bem, nada foi enviado', 'Você pode voltar quando quiser e fazer uma nova marcação.']
    }[tipo];
    const d = s && s.dados;
    mostrar(info[1], null, h('div', {}, h('div', { class: 'marc-status ' + tipo }, h('div', { class: 'grande', 'aria-hidden': 'true' }, info[0]), h('h1', { tabindex: '-1', id: 'marcTitulo2', style: 'margin:8px 0 4px' }, tipo === 'pre' ? 'PRÉ-MARCAÇÃO registrada' : tipo === 'ok' ? 'MARCAÇÃO confirmada' : 'Sem solicitação'), h('p', { style: 'margin:0' }, info[2])),
      s ? h('div', { class: 'marc-card' }, h('table', { class: 'marc-res' }, h('tbody', {}, h('tr', {}, h('td', {}, 'Protocolo'), h('td', {}, h('b', {}, s.protocolo))), h('tr', {}, h('td', {}, 'Consulta'), h('td', {}, h('b', {}, d.procNome))), d.slot && d.slot.profissional ? h('tr', {}, h('td', {}, 'Médico(a)'), h('td', {}, h('b', {}, d.slot.profissional))) : null,
        tipo === 'pre' && d.slot ? h('tr', {}, h('td', {}, 'Horário desejado'), h('td', {}, h('b', {}, `${quandoTxt(d.slot)} (provisório)`))) : null,
        h('tr', {}, h('td', {}, tipo === 'ok' ? 'Data e horário' : 'Situação'), h('td', {}, h('b', {}, tipo === 'ok' && d.slot ? quandoTxt(d.slot) : solPrecisa(s) ? 'Pendente: falta você completar' : tipo === 'pre' && !zapEnviado(s) ? 'Envio pelo WhatsApp ainda não confirmado' : 'Aguardando confirmação da equipe'))))) ) : null,
      tipo === 'ok' && s && s.real && s.real.hora2 ? h('div', { class: 'marc-info', id: 'marcDoisBlocos' }, (s.real.primeira === false ? 'Esta consulta ocupa 2 horários seguidos: ' : 'Esta primeira consulta ocupa 2 horários seguidos: ') + (d && d.slot ? d.slot.hora : '') + ' e ' + s.real.hora2 + '. Para mudar, cancele e marque de novo.') : null,
      tipo === 'ok' && s && s.real && s.real.avisoRetorno ? h('div', { class: 'marc-aviso', id: 'marcAvisoRetornoFim' }, h('b', {}, 'Atenção: '), s.real.avisoRetorno) : null,
      tipo === 'ok' && s && s.real && s.real.primeiraVez ? h('div', { class: 'marc-aviso', id: 'marcPrimeiraVez' }, h('b', {}, 'Primeira vez na clínica: '), 'criamos o seu pré-cadastro. A recepção completa os seus dados quando você chegar. Chegue 15 minutos antes e leve um documento com foto' + (d && d.pagto === 'convenio' ? ' e a carteirinha do convênio' : '') + '.') : null,
      tipo === 'pre' && s ? blocoWhats(s, () => fimTela('pre', S.solicitacoes().find((x) => x.protocolo === s.protocolo) || s)) : null,
      tipo === 'pre' && solPrecisa(s) && s.venceEm ? h('div', { class: 'marc-aviso', id: 'marcPrazoFinal' }, h('b', {}, 'Você tem até ' + prazoTxt(s.venceEm) + ' para confirmar o que falta.'), ' Volte a este link, toque em Acompanhar e depois em Completar agora. Se o prazo passar, o pedido é cancelado e você precisa fazer uma nova pré-marcação.') : null,
      d && d.pendencias && d.pendencias.length ? h('div', { class: 'marc-aviso' }, h('b', {}, tipo === 'pre' && solPrecisa(s) ? 'O que falta você informar: ' : 'A equipe vai conferir: '), d.pendencias.join('; ')) : null,
      tipo === 'pre' && solPrecisa(s) && (d.pendIds || []).includes('cpf') ? h('div', { class: 'marc-aviso', id: 'marcCpfFim' }, h('b', {}, 'Para confirmar, acerte o CPF. '), 'Atualize em ', h('b', {}, 'Meus dados'), ' e volte a este link: o horário é conferido de novo e o pedido vira marcação.', h('button', { class: 'marc-bt', type: 'button', id: 'marcCpfFimBt', style: 'width:100%;margin-top:8px', onclick: () => navegar('acesso/?ir=dados') }, 'Atualizar o cadastro agora')) : null,
      tipo === 'pre' && d && d.preferencia && d.preferencia.ciencia ? blocoCiencia(d.preferencia.ciencia) : null,
      tipo !== 'nao' ? h('div', { class: 'marc-card' }, h('b', {}, 'Cancelar ou remarcar'), h('ul', { class: 'marc-regras' }, ...politicaPara(tipo === 'pre', tipo === 'pre' && solPrecisa(s)).slice(0, 3).map((t) => h('li', {}, t)))) : null),
      { progresso: false, cenaNome: tipo === 'ok' ? 'ok' : null, botoes: [h('button', { class: 'marc-bt', type: 'button', onclick: acompanhar }, 'Acompanhar')] });
    if (tipo === 'ok') montarCena3d(corpo.querySelector('.marc-cena.verde'));
    corpo.append(h('button', { class: 'marc-link', type: 'button', onclick: () => { const id = (st && st.ident) || ctx.ident; st = novo(id); salvar(); desenhar(); } }, 'Fazer outra marcação'));
  }

  /* ---------- acompanhamento ---------- */
  const prazoTxt = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const faltam = (iso) => { const r = restanteTxt(iso); return r ? 'faltam ' + r : 'prazo encerrado'; };
  const ALVO = { pagamento: 'pagto', convenio: 'conv', plano: 'plano', carteirinha: 'cart', medico_horario: 'medico', procedimento: 'proc' };
  // Reabre a pré-marcação no primeiro item que falta, com tudo o que já foi preenchido.
  function completar(s) {
    if (!s.venceEm || Date.parse(s.venceEm) < Date.now() || !s.dados.estado) return;
    st = JSON.parse(JSON.stringify(s.dados.estado)); ctx.ident = ctx.ident || st.ident; if (s.dados.fotoCart && st.cart) st.cart.foto = s.dados.fotoCart; st.hist = []; st.completando = s.protocolo; st.retorno = true; st.regras = false;
    if (st.slot) { st.slotDesejado = st.slot; st.slot = null; }   // o horário escolhido na pré-marcação é conferido de novo ao completar (pode ter sido ocupado)
    const ids = s.dados.pendIds || [];
    if (ids.includes('pagamento')) { st.pagto = ''; st.convId = ''; st.convNome = ''; st.plano = ''; st.planoId = ''; }
    if (ids.includes('convenio')) { st.convId = ''; st.convNome = ''; st.plano = ''; st.planoId = ''; }
    if (ids.includes('plano')) { st.plano = ''; st.planoId = ''; }
    if (ids.includes('carteirinha')) st.cart.semAgora = false;
    if (ids.includes('medico_horario')) { st.semHorario = ''; st.slot = null; st.medico = ''; st.medicoNome = ''; }
    const cp = ids.includes('cpf') ? st.cpfPend : null;   // CPF: tira a pendência e o motivo antigo; o servidor confere o cadastro de novo na hora de marcar
    if (ids.includes('cpf')) { st.cpfPend = null; st.semHorario = ''; }
    st.pre = Object.assign({ periodo: '', dias: [] }, st.pre, { aceita: '', ciencia: null });   // pergunta Sim/Não e a ciência de novo, mas mantém período e dias já informados
    const alvos = ids.map((x) => ALVO[x]).filter(Boolean);
    st.passo = ORDEM.find((p) => alvos.includes(p) && aplica[p](st)) || ORDEM.find((p) => !completo[p](st) && aplica[p](st)) || 'resumo';
    salvar(); abrirCasca();
    if (cp) telaCompletarCpf(cp); else desenhar();
  }
  const ENCERRADAS = new Set(['cancelado', 'vencido', 'recusado_equipe', 'encerrado_equipe', 'resolvido_equipe']);   // pedidos que já acabaram: o paciente pode apagar da lista
  // Pré-marcação cujo prazo passou: foi cancelada (mesmo que o servidor ainda não tenha atualizado o status). Para marcar, só fazendo uma nova.
  const expirada = (x) => x.status === 'vencido' || (x.status === 'aguardando_equipe' && !!x.venceEm && Date.parse(x.venceEm) < Date.now());
  // O que o Klingo mostra (relatório lido pelo servidor; chega em x.klingo). Só aparece depois que a equipe marcou de fato.
  const KLINGO_ROT = { agendado: ['Marcado · confirmado pela clínica', 'ok'], confirmado: ['Presença confirmada', 'ok'], atendido: ['Atendido', 'ok'], faltou: ['Não compareceu', 'cancel'], cancelado: ['Cancelada pela clínica', 'cancel'], remarcado: ['Em remarcação · a clínica vai confirmar o novo horário', 'pre'] };
  const klingoRot = (x) => (x && x.klingo && KLINGO_ROT[x.klingo.status]) || null;
  const klingoFim = (x) => !!(x && x.klingo && (x.klingo.status === 'atendido' || x.klingo.status === 'faltou'));   // consulta já passou: acabou
  const klingoEquipe = (x) => !!(x && x.klingo && x.klingo.origem === 'equipe_klingo' && !x.real);   // a equipe marcou direto no Klingo: só a clínica remarca ou cancela
  const encerrada = (x) => ENCERRADAS.has(x.status) || expirada(x) || klingoFim(x);
  const ROT = { marcado: ['Marcado', 'ok'], aguardando_equipe: ['Em análise · a equipe vai verificar a disponibilidade', 'pre'], confirmado_equipe: ['Confirmado pela equipe', 'ok'], recusado_equipe: ['Equipe não conseguiu confirmar', 'nao'], cancelado: ['Cancelado', 'cancel'], atendimento_humano: ['Enviado ao atendimento', 'nao'], aviso_equipe: ['Equipe avisada · vai chamar no WhatsApp', 'nao'], vencido: ['Cancelada · prazo encerrado', 'cancel'], resolvido_equipe: ['Atendido pela equipe', 'ok'], encerrado_equipe: ['Encerrado pela equipe', 'cancel'] };

  /* ---------- status que se atualiza sozinho (lê do banco; ver S.atualizarStatus) ----------
     Com a tela "Suas solicitações" aberta: consulta ao abrir, a cada 15 s (só com a tela à vista), ao voltar para o app e ao voltar a internet. */
  let telaAcomp = false, tAcomp = null, infoAtual = { em: null, falhou: false };
  const txtAtual = () => infoAtual.falhou ? 'Sem conexão. Mostrando o último estado conhecido.' : infoAtual.em ? 'Atualizado às ' + infoAtual.em.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + '. Esta tela se atualiza sozinha.' : 'Buscando o estado mais recente…';
  async function atualizarAcomp() {
    const r = await S.atualizarStatus();
    infoAtual = { em: r.ok ? new Date() : infoAtual.em, falhou: !r.ok };
    if (!telaAcomp || !raiz || raiz.hidden) return;
    if (r.mudou) acompanhar({ silencioso: true }); else { const e = document.getElementById('marcAtual'); if (e) e.textContent = txtAtual(); }
  }
  function iniciarAcomp() { telaAcomp = true; clearInterval(tAcomp); tAcomp = setInterval(() => { if (telaAcomp && !document.hidden) atualizarAcomp(); }, 15000); atualizarAcomp(); }
  function pararAcomp() { telaAcomp = false; clearInterval(tAcomp); tAcomp = null; }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && telaAcomp) atualizarAcomp(); });
  addEventListener('online', () => { if (telaAcomp) atualizarAcomp(); });

  function acompanhar(opts) {
    const silencioso = !!opts && opts.silencioso === true;   // atualização automática: não volta ao topo nem tira o foco   (quando vem de um clique, opts é o evento)
    const rolagem = silencioso && corpo ? corpo.scrollTop : 0;
    montar(); abrirCasca();
    if (!silencioso) iniciarAcomp();
    const tel = ctx.ident && ctx.ident.telefone, l = S.solicitacoes().filter((x) => !tel || !x.dados || !x.dados.paciente || x.dados.paciente.telefone === tel);   // aparelho compartilhado: só as do paciente identificado
    document.getElementById('marcProg').hidden = true;
    const novos = new Set(l.filter((x) => x.novo).map((x) => x.protocolo));
    mostrar('Suas solicitações', 'Suas marcações e pré-marcações neste aparelho.', h('div', {}, h('p', { class: 'sub', style: 'font-size:13px;margin:0 0 10px' }, h('span', { id: 'marcAtual' }, txtAtual()), ' ', h('button', { class: 'marc-link', type: 'button', style: 'padding:0;min-height:0;font-size:13px', onclick: atualizarAcomp }, 'Atualizar agora')), ...(l.length ? l.map((s) => {
      const r0 = ROT[s.status] || [s.status, 'nao'], d = s.dados || {}, faltaDado = s.status === 'aguardando_equipe' && !s.equipe && !!(d.pendencias && d.pendencias.length),
        venceu = expirada(s), r = venceu ? ROT.vencido : klingoRot(s) ? klingoRot(s) : faltaDado ? ['Pendente · você precisa completar', 'pre'] : faltaEnvio(s) ? ['Envio pelo WhatsApp ainda não confirmado', 'pre'] : zapEnviado(s) && s.status === 'aguardando_equipe' ? ['Mensagem enviada · a equipe vai verificar a disponibilidade', 'pre'] : r0, encerra = encerrada(s), pode = (s.status === 'marcado' || s.status === 'confirmado_equipe') && !klingoFim(s) && !klingoEquipe(s);
      const q = d.slot ? (s.status === 'aguardando_equipe' ? 'Horário desejado (provisório): ' : '') + quandoTxt(d.slot) : s.status === 'aviso_equipe' ? 'A equipe vai chamar você no WhatsApp ' + (d.paciente && d.paciente.telefone || '') : d.mensagem ? 'Mensagem enviada' : faltaDado ? 'Você escolhe o horário ao completar' : 'Horário a confirmar pela equipe';
      const pend = s.status === 'aguardando_equipe' || s.status === 'vencido';
      return h('div', { class: 'marc-card' }, h('span', { class: 'marc-badge ' + r[1] }, r[0]), novos.has(s.protocolo) ? h('span', { class: 'marc-selo', style: 'margin-left:8px' }, 'Novidade') : null, s.equipe && pend ? h('p', { style: 'margin:8px 0 0;font-size:15px;font-weight:700;color:#0b5d3b' }, 'A equipe já está em contato com você.') : null, h('p', { style: 'margin:8px 0 2px' }, h('b', {}, d.procNome || (s.status === 'aviso_equipe' ? 'Contato por WhatsApp' : 'Atendimento humano'))), h('p', { class: 'sub', style: 'margin:0 0 4px' }, q), (s.status === 'aguardando_equipe' || s.status === 'aviso_equipe') && d.pendencias && d.pendencias.length ? h('p', { style: 'margin:4px 0;font-size:14px' }, h('b', {}, s.status === 'aviso_equipe' ? 'Faltou informar: ' : 'Falta você informar: '), d.pendencias.join('; ')) : null, h('small', {}, 'Protocolo ' + s.protocolo + (s.remarcacoes ? ` · ${s.remarcacoes} remarcação(ões)` : '')), encerra ? h('div', { style: 'margin-top:10px' }, h('button', { class: 'marc-bt sec', type: 'button', style: 'min-height:44px;font-size:15px', onclick: () => apagarSolicitacao(s) }, 'Apagar da lista')) : null, S.modoReal() && s.tipo === 'marcacao' && !s.real && (s.status === 'marcado' || s.status === 'confirmado_equipe') ? h('p', { class: 'sub', style: 'margin:6px 0 0;color:#8c1d18' }, 'Marcação de teste: não vale na clínica.') : null,
        s.status === 'aguardando_equipe' && !venceu && !faltaDado && !s.klingo ? h('p', { class: 'sub', style: 'margin:6px 0;font-size:14px' }, 'Seu horário ainda NÃO está marcado. Enviar a mensagem só avisa a equipe, que vai conferir a disponibilidade. Quando a equipe marcar, esta tela muda sozinha para "Marcado".') : null,
        s.zap && pode ? h('p', { class: 'sub', id: 'marcZapInfo', style: 'margin:6px 0;font-size:14px' }, 'Marcada pelo WhatsApp' + (s.zapNome ? ', para ' + s.zapNome : '') + '. ' + (s.zapDupla ? 'Esta consulta ocupa 2 horários seguidos: para mudar, cancele e marque de novo.' : 'Aqui você pode remarcar ou cancelar, igual no WhatsApp.')) : null,
        klingoEquipe(s) && !klingoFim(s) && !(s.klingo && s.klingo.status === 'cancelado') ? h('p', { class: 'sub', style: 'margin:6px 0;font-size:14px' }, 'A clínica marcou esta consulta para você. Para remarcar ou cancelar, fale com a equipe pelo WhatsApp.') : null,
        s.klingo && s.klingo.status === 'cancelado' ? h('p', { class: 'sub', style: 'margin:6px 0;font-size:14px;color:#8c1d18' }, 'A clínica cancelou esta marcação. Se quiser um novo horário, fale com a equipe ou faça uma nova marcação.') : null,
        s.klingo && s.klingo.status === 'atendido' ? h('p', { class: 'sub', style: 'margin:6px 0;font-size:14px' }, 'Consulta realizada.') : null,
        pend && s.venceEm ? h('p', { class: 'marc-prazo-cartao', style: 'margin:6px 0;font-size:15px;font-weight:700;color:' + (venceu ? '#8c1d18' : '#6e4700') }, venceu ? 'O prazo terminou em ' + prazoTxt(s.venceEm) + ' e esta pré-marcação foi cancelada. Para marcar, faça uma nova.' : 'Você tem até ' + prazoTxt(s.venceEm) + ' para completar (' + faltam(s.venceEm) + ').') : null,
        faltaEnvio(s) || (zapEnviado(s) && s.status === 'aguardando_equipe' && !venceu) ? blocoWhats(s, () => acompanhar()) : null,
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' },
          pend && !venceu && s.dados.estado ? h('button', { class: 'marc-bt', type: 'button', style: 'flex:1 1 100%;min-height:46px;font-size:16px', onclick: () => completar(s) }, 'Completar agora') : null,
          venceu && ctx.ident ? h('button', { class: 'marc-bt', type: 'button', style: 'flex:1 1 100%;min-height:46px;font-size:16px', onclick: () => { st = novo(ctx.ident); salvar(); abrirCasca(); desenhar(); } }, 'Fazer uma nova pré-marcação') : null,
          pode && !s.zapDupla ? h('button', { class: 'marc-bt sec', type: 'button', style: 'flex:1 1 40%;min-height:44px;font-size:15px', disabled: s.remarcacoes >= 2, onclick: () => remarcar(s) }, s.remarcacoes >= 2 ? 'Limite de remarcações' : 'Remarcar') : null,
          pode || (s.status === 'aguardando_equipe' && !venceu) ? h('button', { class: 'marc-bt sec', type: 'button', style: 'flex:1 1 40%;min-height:44px;font-size:15px', onclick: (ev) => cancelarSolicitacao(s, ev.currentTarget) }, 'Cancelar') : null,
          pend && !venceu && !S.modoReal() ? h('button', { class: 'marc-link', type: 'button', onclick: () => { S.solicitacaoAtualizar(s.protocolo, (x) => { x.venceEm = new Date(Date.now() - 1000).toISOString(); }); acompanhar(); } }, '[Teste] simular: o prazo venceu') : null,
          s.status === 'aguardando_equipe' && !S.modoReal() ? h('button', { class: 'marc-link', type: 'button', onclick: () => { S.solicitacaoAtualizar(s.protocolo, (x) => { x.status = 'confirmado_equipe'; }); acompanhar(); } }, '[Teste] simular: equipe confirmou') : null,
          s.status === 'aguardando_equipe' && !S.modoReal() ? h('button', { class: 'marc-link', type: 'button', onclick: () => { S.solicitacaoAtualizar(s.protocolo, (x) => { x.status = 'recusado_equipe'; }); acompanhar(); } }, '[Teste] simular: equipe não conseguiu') : null));
    }).concat(l.filter(encerrada).length > 1 ? [h('button', { class: 'marc-link', type: 'button', onclick: apagarEncerradas }, 'Apagar todas as encerradas (' + l.filter(encerrada).length + ')')] : []) : [h('div', { class: 'marc-info' }, 'Você ainda não tem solicitações. Faça uma marcação e ela aparece aqui.')])),
      { progresso: false, foco: !silencioso, botoes: [h('button', { class: 'marc-bt', type: 'button', onclick: () => { if (!ctx.ident) { fechar(); return; } if (!st) st = novo(ctx.ident); desenhar(); } }, ctx.ident ? 'Nova marcação' : 'Voltar e identificar-se')] });
    if (silencioso && corpo) corpo.scrollTop = rolagem;
    S.marcarVisto(); atualizarEntrada();
  }
  // Apagar da lista: só tira do aparelho (o registro na clínica continua). Só vale para o que já terminou.
  function apagarSolicitacao(s) {
    if (!encerrada(s) || !confirm('Apagar esta solicitação da lista? Ela só some deste aparelho.')) return;
    try { S.solicitacaoRemover(s.protocolo); } catch { alert('Não foi possível apagar agora. Tente de novo.'); return; }
    acompanhar();
  }
  function apagarEncerradas() {
    const l = S.solicitacoes().filter(encerrada); if (!l.length || !confirm('Apagar da lista as ' + l.length + ' solicitações encerradas? Elas só somem deste aparelho.')) return;
    try { l.forEach((x) => S.solicitacaoRemover(x.protocolo)); } catch { alert('Não foi possível apagar agora. Tente de novo.'); return; }
    acompanhar();
  }
  // Cancelar: se foi marcado de verdade no Klingo, cancela lá primeiro; só então muda aqui.
  async function cancelarSolicitacao(s, botao) {
    if (!confirm(s.real && s.status === 'marcado' ? 'Cancelar esta marcação? O horário será liberado na agenda da clínica.' : 'Cancelar esta solicitação?')) return;
    if (s.real && s.status === 'marcado') {
      botao.disabled = true; botao.textContent = 'Cancelando…';
      try { await S.cancelarReal(s); }
      catch (e) { botao.disabled = false; botao.textContent = 'Cancelar'; alert(e && e.real ? textoReal(e.real) + (REAL_PIN.has(e.real.motivo) ? ' Volte à tela inicial e entre de novo.' : '') : 'Não foi possível cancelar agora. Tente de novo.'); return; }
    } else S.solicitacaoAtualizar(s.protocolo, (x) => { x.status = 'cancelado'; });
    acompanhar();
  }
  async function remarcar(s) {
    const d = s.dados || {}, proc = S.CATALOGO.find((p) => p.id === d.procId); if (!proc) return;
    let convId = d.convId || '';
    if (d.pagto === 'convenio' && !convId && d.convenio) {   // solicitações antigas não guardavam o id do convênio: procura pelo nome
      try { const lista = await S.convenios(), nome = String(d.convenio).toLowerCase(), c = lista.find((x) => x.nome.toLowerCase() === nome); if (c) convId = c.id; } catch { /* ignora */ }
    }
    const semAgora = d.pagto === 'convenio' && (!convId || convId === NAO_SEI || !d.plano || d.plano === NAO_SEI);
    if (semAgora) { alert('Para remarcar este pedido, fale com a equipe: faltam dados do convênio ou do plano.'); return; }
    const quem = d.paciente || ctx.ident; if (!quem) { alert('Entre com o seu acesso (celular e PIN) para remarcar.'); return; }   // marcação do WhatsApp não guarda o formulário: vale quem está identificado
    st = novo(quem);
    Object.assign(st, { tipo: proc.tipo, procId: proc.id, procNome: proc.nome, procTipo: proc.tipo, preco: proc.preco, preparo: proc.preparo, pagto: d.pagto, convNome: d.convenio || '', convId, plano: d.plano || '', planoId: d.planoId || '',
      cart: { anexada: !!d.carteirinha || s.status === 'confirmado_equipe', semAgora: false, foto: '' }, remarcando: s.protocolo, passo: 'horario', regras: true, medico: 'qualquer', medicoNome: 'Tanto faz' });
    ctx.ident = ctx.ident || quem; abrirCasca(); desenhar();
  }

  /* ---------- configurações do teste (o que a diretoria quer ajustar) ---------- */
  async function configuracoes() {
    const cat = await S.catalogo(), c = S.config();
    const fundo = h('div', { class: 'marc-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Configurações do teste', onclick: (e) => { if (e.target === fundo) fechar2(); } });
    const fechar2 = () => { fundo.remove(); if (raiz && !raiz.hidden && st) desenhar(); };
    const ant = h('select', { id: 'cfgAnt' }, ...[0, 24, 48, 72].map((n) => h('option', { value: n, selected: c.antecedencia_horas === n }, n ? n + ' horas' : 'sem regra')));
    ant.addEventListener('change', () => S.configSalvar({ antecedencia_horas: +ant.value }));
    const pz = h('select', { id: 'cfgPrazo' }, ...[12, 24, 48, 72].map((n) => h('option', { value: n, selected: c.prazo_pre_horas === n }, n + ' horas')));
    pz.addEventListener('change', () => S.configSalvar({ prazo_pre_horas: +pz.value }));
    const sw = (rot, chave, id) => { const i = h('input', { type: 'checkbox', id, checked: !!c[chave] }); i.addEventListener('change', () => S.configSalvar({ [chave]: i.checked })); return h('label', { class: 'l' }, rot, i); };
    const ex = (p) => { const i = h('input', { type: 'checkbox', checked: p.ativo, 'aria-label': p.nome }); i.addEventListener('change', () => { const atual = S.config().exames_inativos.filter((x) => x !== p.id); S.configSalvar({ exames_inativos: i.checked ? atual : atual.concat(p.id) }); ctx.catalogo = null; }); return h('label', { class: 'l' }, p.nome, i); };
    fundo.append(h('div', {}, h('h2', {}, 'Configurações do teste'), h('p', { class: 'sub' }, 'Ajustes só deste ambiente. Servem para apresentar cada regra à diretoria.'),
      h('label', { class: 'l' }, 'Antecedência mínima (regra das 24 h)', ant), h('label', { class: 'l' }, 'Prazo para completar a pré-marcação', pz), sw('Simular agenda (Klingo) fora do ar', 'simular_falha', 'cfgFalha'),
      h('h2', { style: 'margin-top:16px' }, 'Procedimentos ativos para marcação'), ...cat.map(ex),
      h('div', { style: 'display:flex;gap:8px;margin-top:16px;flex-wrap:wrap' },
        h('button', { class: 'marc-bt sec', type: 'button', style: 'min-height:44px;font-size:15px', onclick: () => { if (confirm('Apagar solicitações e estado deste teste?')) { S.solicitacoesApagarTudo(); limpar(); S.configRestaurar(); ctx.catalogo = null; st = null; fundo.remove(); if (raiz) raiz.hidden = true; document.body.classList.remove('marc-aberta'); atualizarEntrada(); } } }, 'Apagar dados do teste'),
        h('button', { class: 'marc-bt', type: 'button', style: 'min-height:44px', onclick: fechar2 }, 'Pronto'))));
    document.body.append(fundo);
  }

  /* ---------- abrir / fechar ---------- */
  function abrirCasca() { montar(); raiz.hidden = false; document.body.classList.add('marc-aberta'); ajustarTopo(); }
  function fechar() { cancelarBuscaConsulta(); pararAcomp(); clearInterval(tMed); tMed = null; if (raiz) raiz.hidden = true; document.body.classList.remove('marc-aberta'); atualizarEntrada(); }
  function recomecar() { if (!confirm('Recomeçar do início? Os dados desta marcação serão apagados.')) return; limpar(); st = novo(ctx.ident); salvar(); desenhar(); }
  function abrir(ident) {
    S.modo(true); ctx.ident = ident; montar();
    let salvo = null; try { salvo = JSON.parse(localStorage.getItem(K_EST) || 'null'); } catch { /* ignora */ }
    if (salvo && (salvo.tipo === 'exame' || salvo.passo === 'tipo' || (salvo.procId && !S.CATALOGO.some((x) => x.id === salvo.procId)))) salvo = null;   // exame saiu do sistema
    st = salvo && salvo.ident && salvo.ident.nome === ident.nome && salvo.ident.nomeCrianca === ident.nomeCrianca ? salvo : novo(ident);
    st.ident = ident; abrirCasca(); desenhar();
  }

  /* ---------- tela inicial: botões novos e retirada do "Previsão de marcação" ---------- */
  let btnAcomp;
  // Pré-marcações em que ainda falta algo que o PACIENTE informe (vivas = dentro do prazo, a que vence primeiro vem na frente).
  const comPendencia = () => S.solicitacoes().filter((x) => (x.status === 'aguardando_equipe' || x.status === 'vencido') && !!x.venceEm && (solPrecisa(x) || faltaEnvio(x)));
  const vivasPendentes = () => comPendencia().filter((x) => !expirada(x)).sort((a, b) => Date.parse(a.venceEm) - Date.parse(b.venceEm));
  function atualizarEntrada() {
    if (!btnAcomp) return;
    const l = S.solicitacoes(), vivas = vivasPendentes(), viva = vivas[0];
    const aten = new Set(vivas.map((x) => x.protocolo).concat(l.filter((x) => x.novo).map((x) => x.protocolo))).size;   // pendências + novidades (cada pedido conta uma vez)
    btnAcomp.querySelector('small').textContent = 'Veja marcações e pré-marcações e acompanhe suas pendências';
    btnAcomp.classList.toggle('pendente', aten > 0);
    let bola = btnAcomp.querySelector('.marc-bola');
    if (!bola) { bola = h('span', { class: 'marc-bola' }); btnAcomp.append(bola); }
    bola.hidden = aten === 0; bola.textContent = aten > 99 ? '99+' : String(aten);
    bola.setAttribute('aria-label', aten === 1 ? '1 pendência ou novidade' : aten + ' pendências ou novidades');
    btnAcomp.title = viva ? `Pré-marcação pendente: faltam ${restanteTxt(viva.venceEm)} para completar` : '';
  }
  setInterval(() => { if (!document.hidden) atualizarEntrada(); }, 60000);

  /* ---------- ao voltar ao link: pop-up com o que falta, quantas horas restam e o botão que leva direto a resolver (ou aviso de que o pedido expirou) ---------- */
  const K_AVISO = 'teste_marc_aviso_vencido_v1';   // pedidos vencidos que a pessoa já foi avisada (o aviso de expirado aparece uma vez só)
  const avisados = () => { try { return JSON.parse(localStorage.getItem(K_AVISO) || '[]'); } catch { return []; } };
  const marcarAvisado = (proto) => { try { localStorage.setItem(K_AVISO, JSON.stringify([...new Set(avisados().concat(proto))].slice(-50))); } catch { /* ignora */ } };
  let popRetorno = null; const dispensados = new Set();   // "Agora não": não insiste de novo nesta visita
  function fecharRetorno() { if (popRetorno) { popRetorno.fechar(); popRetorno = null; } }
  function avisarRetorno() {
    if (popRetorno || (raiz && !raiz.hidden)) return;
    const vivas = vivasPendentes().filter((x) => !dispensados.has(x.protocolo)), vencidas = comPendencia().filter((x) => expirada(x) && !avisados().includes(x.protocolo) && !dispensados.has(x.protocolo));
    const alvo = vivas[0] || vencidas[0]; if (!alvo) return;
    const vivo = !expirada(alvo), d = alvo.dados || {}, horas = S.config().prazo_pre_horas;
    const lista = d.pendencias || [];
    const tempo = h('b', { id: 'marcRetornoTempo' }, vivo ? restanteTxt(alvo.venceEm) : '');
    const fundo = h('div', { class: 'marc-modal marc-pop', id: 'marcRetorno', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'marcRetornoTitulo' });
    const fechar = (gravar) => { clearInterval(tic); document.removeEventListener('keydown', tecla); fundo.remove(); popRetorno = null; dispensados.add(alvo.protocolo); if (!vivo || gravar) marcarAvisado(alvo.protocolo); setTimeout(avisarRetorno, 250); };
    const tecla = (e) => { if (e.key === 'Escape') fechar(true); };
    const outros = vivasPendentes().length - (vivo ? 1 : 0);
    const corpoPop = vivo
      ? [h('h2', { id: 'marcRetornoTitulo', tabindex: '-1' }, 'Você tem uma pré-marcação pendente'),
        h('div', { class: 'marc-aviso' }, 'Faltam ', tempo, faltaEnvio(alvo) && !solPrecisa(alvo) ? ' para você enviar a mensagem no WhatsApp, para a equipe poder ajudar. Depois disso, a pré-marcação é cancelada.' : ' para você resolver o que falta (a consulta é marcada) ou enviar a mensagem no WhatsApp, para a equipe poder ajudar. Depois disso, a pré-marcação é cancelada.'),
        faltaEnvio(alvo) ? blocoWhats(alvo, () => { fechar(true); atualizarEntrada(); }) : null,
        h('p', { style: 'margin:0 0 6px;font-size:16px' }, h('b', {}, d.procNome || 'Consulta')),
        lista.length ? h('div', { class: 'marc-info', style: 'font-size:15px' }, h('b', {}, 'O que falta você informar:'), h('ul', { class: 'marc-regras', style: 'margin:4px 0 0' }, ...lista.map((t) => h('li', { style: 'font-size:15px' }, t)))) : null,
        d.estado && solPrecisa(alvo) ? h('button', { class: 'marc-bt', type: 'button', id: 'marcRetornoCompletar', onclick: () => { fechar(false); completar(alvo); } }, 'Completar agora') : h('button', { class: 'marc-bt', type: 'button', id: 'marcRetornoVer', onclick: () => { fechar(false); acompanhar(); } }, 'Ver o meu pedido'),
        outros > 0 ? h('p', { class: 'sub', style: 'margin:4px 0 8px;text-align:center' }, `Você tem mais ${pl(outros, 'pré-marcação pendente', 'pré-marcações pendentes')}. Veja em "Acompanhe suas solicitações".`) : null,
        h('div', { style: 'text-align:center' }, h('button', { class: 'marc-link', type: 'button', id: 'marcRetornoDepois', onclick: () => fechar(false) }, 'Agora não'))]
      : [h('h2', { id: 'marcRetornoTitulo', tabindex: '-1' }, 'Sua pré-marcação expirou'),
        h('div', { class: 'marc-aviso' }, `O prazo de ${horas} horas para confirmar o que faltava terminou e o pedido foi cancelado.`),
        h('p', { style: 'margin:0 0 8px;font-size:16px' }, h('b', {}, d.procNome || 'Consulta'), ' · pedido ' + alvo.protocolo),
        h('p', { class: 'marc-forte' }, 'Para marcar, faça uma ', h('b', {}, 'nova pré-marcação'), '.'),
        h('button', { class: 'marc-bt', type: 'button', id: 'marcRetornoNova', onclick: () => { fechar(true); const f = document.getElementById('formInicio'); if (f && f.scrollIntoView) f.scrollIntoView({ block: 'center' }); } }, 'Entendi, fazer uma nova')];
    fundo.append(h('div', {}, ...corpoPop));
    const tic = vivo ? setInterval(() => { const r = restanteTxt(alvo.venceEm); if (!r) { fechar(false); avisarRetorno(); return; } tempo.textContent = r; }, 30000) : null;
    document.addEventListener('keydown', tecla); document.body.append(fundo); popRetorno = { fechar: () => fechar(false) };
    setTimeout(() => { const b = fundo.querySelector('.marc-bt'); if (b) b.focus(); }, 30);
  }
  // Na tela principal: confere o status ao abrir e a cada 1 min (com a página à vista), para mostrar "novidade" sem a pessoa abrir a lista.
  async function atualizarFundo() { if (telaAcomp) return; const r = await S.atualizarStatus(); if (r.mudou) atualizarEntrada(); }
  setTimeout(atualizarFundo, 2500); setInterval(() => { if (!document.hidden) atualizarFundo(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) atualizarFundo(); });
  function prepararEntrada() {
    const prev = document.getElementById('btnPrevisaoEntrada'); if (prev) prev.remove();
    const dica = document.getElementById('dicaPrevisaoEntrada'); if (dica) dica.remove();
    const form = document.getElementById('formInicio'); if (!form || document.getElementById('marcEntrada')) return;
    btnAcomp = h('button', { class: 'btn-primario marc-acomp', type: 'button', id: 'marcAcompEntrada', onclick: acompanhar }, h('b', {}, 'Acompanhe suas solicitações'), h('small', {}, ''));
    form.after(h('div', { class: 'marc-entrada', id: 'marcEntrada' }, btnAcomp)); atualizarEntrada();
    const f = document.getElementById('faixaTeste'); if (f && !document.getElementById('marcCfgBt')) f.append(' ', h('button', { id: 'marcCfgBt', type: 'button', style: 'margin-left:8px;background:#fff;color:#8a4a00;border:0;border-radius:12px;padding:3px 10px;font-weight:700;cursor:pointer', onclick: configuracoes }, '⚙ Configurar teste'));
  }
  // Em produção (teste desligado) some a faixa laranja e o título deixa de dizer TESTE.
  function aplicarModoUI() {
    const prod = S.modoReal(), f = document.getElementById('faixaTeste');
    if (f) f.hidden = prod;
    if (prod) document.title = 'CSI – Clínica de Saúde e Imagem';
    if (raiz && !raiz.hidden) ajustarTopo();
    if (st && raiz && !raiz.hidden && st.passo === 'resumo') desenhar();
    atualizarEntrada();
  }
  document.addEventListener('csi-modo', aplicarModoUI);
  S.modo().then(aplicarModoUI);
  // Pedidos guardados ANTES desta mudança que pararam por causa do CPF (ficaram com "a equipe confere" e sem pendência): passam a mostrar o que falta e o prazo,
  // e o pedido é reenviado à equipe com a pendência. Só mexe em pré-marcação aberta, dentro do prazo e que a equipe ainda não pegou.
  const CPF_POR_TEXTO = [[/^Falta o CPF/i, 'sem_cpf'], [/aparece em mais de um cadastro|tamb[eé]m est[aá] cadastrado para/i, 'cpf_repetido'], [/usa o CPF do respons[aá]vel/i, 'sem_cpf_proprio'], [/n[aã]o batem com o cadastro da cl[ií]nica/i, 'nao_confere']];
  function repararCpfAntigo() {
    let l; try { l = S.solicitacoes(); } catch { return; }
    for (const s of l) {
      const d = s.dados || {}, e = d.estado;
      if (s.status !== 'aguardando_equipe' || s.tipo !== 'pre_marcacao' || !e || e.cpfPend || (d.pendencias || []).length || s.equipe || !s.venceEm || expirada(s)) continue;
      const m = CPF_POR_TEXTO.find(([re]) => re.test(String(s.motivo || ''))); if (!m) continue;
      const rotulo = rotuloCpf(m[1], e.ident || d.paciente); if (!rotulo) continue;
      try { S.solicitacaoAtualizar(s.protocolo, (x) => { const xe = x.dados.estado; xe.cpfPend = { motivo: m[1], com: '', rotulo }; xe.semHorario = xe.semHorario || x.motivo; x.dados.pendencias = [rotulo]; x.dados.pendIds = ['cpf']; }); } catch { /* sem espaço: tenta na próxima abertura */ }
    }
  }
  repararCpfAntigo();
  setTimeout(async () => { try { await S.atualizarStatus(); } catch { /* sem rede: usa o que está guardado */ } avisarRetorno(); }, 1200);   // ao abrir o link
  window.CSI_MARCACAO = { abrir, acompanhar, configuracoes, avisarRetorno };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', prepararEntrada); else prepararEntrada();
})();
