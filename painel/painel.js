/* Painel da equipe (TESTE) — controle das pré-marcações e agendamento sem sair da tela.
   FLUXOGRAMA: entrada (login da equipe; cliques) -> validação (o banco confere o papel admin/atendente em TODA chamada; aqui só se evita enviar o que é inválido)
   -> processamento (lista; busca horários livres no Klingo, SÓ LEITURA, pela função teste-agenda-klingo; monta mensagens de WhatsApp)
   -> persistência (funções do banco pre_marcacao_atender / pre_marcacao_agendar / pre_marcacao_desagendar / pre_marcacao_modo_definir; em PRODUÇÃO, "Agendar este horário" MARCA no Klingo de verdade pela função pre-marcacao-klingo (ação agendar_equipe) e, se não marcar, avisa o motivo; no TESTE e no "Registrar à mão" só grava aqui; o cancelamento também passa por essa função)
   -> saída (lista, ficha, avisos). Dados de pacientes ficam só na memória da página; no navegador guarda-se apenas a sessão de login e a opção "Som".
   Sem innerHTML: todo texto vindo do banco entra por textContent. */
(function () {
  'use strict';
  const SB = 'https://nrvuynjwcgwpjdptkiay.supabase.co', KEY = 'sb_publishable_e2GK1YGEj06STa_ESCevow_nvtATB-y';
  const K_SESSAO = 'painel_sessao_v1', K_SOM = 'painel_som_v1';
  const POLL_MS = 20e3, JANELA_MAX = 12;
  const CONSULTAS = [['c-1132', 'Consulta com pediatra'], ['c-1003', 'Consulta de Cirurgia Pediátrica'], ['c-1474', 'Consulta com ortopediatra'], ['c-1470', 'Consulta com endocrinopediatra'], ['c-1471', 'Consulta com gastropediatra'], ['c-1472', 'Consulta com neuropediatra'], ['c-2100', 'Consulta pediátrica pré-natal']];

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
  const lerLS = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const gravarLS = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento: segue sem lembrar */ } };

  /* ---------- datas (tudo no horário da Bahia) ---------- */
  const DOW = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const norm = (s) => semAcento(s).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const hojeBahia = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Bahia' }).slice(0, 10);
  const dowDe = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();
  const dataCurta = (iso) => { const [, m, d] = iso.split('-'); return `${DOW[dowDe(iso)]}, ${d}/${m}`; };
  const dataLonga = (iso) => { const [y, m, d] = iso.split('-'); return `${DOW[dowDe(iso)]}, ${d}/${m}/${y}`; };
  const horaDe = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bahia' });
  const dataHoraDe = (ts) => new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Bahia' }).replace(',', '');
  const diaDe = (ts) => new Date(ts).toLocaleString('sv-SE', { timeZone: 'America/Bahia' }).slice(0, 10);
  const periodoDe = (hora) => { const H = Number(String(hora).slice(0, 2)); return H < 12 ? 'manha' : H < 18 ? 'tarde' : 'noite'; };
  const periodoPref = (p) => { const s = semAcento(p).toLowerCase(); return s.includes('manh') ? 'manha' : s.includes('tard') ? 'tarde' : s.includes('noit') ? 'noite' : ''; };
  const diaPref = (d) => semAcento(String(d)).toLowerCase().slice(0, 3);
  const dur = (ms) => { const m = Math.max(Math.round(Math.abs(ms) / 60000), 0), hh = Math.floor(m / 60), mm = m % 60; return hh >= 24 ? `${Math.floor(hh / 24)} d ${hh % 24} h` : hh ? `${hh} h ${String(mm).padStart(2, '0')} min` : `${mm} min`; };
  const NOME_MIN = ['de', 'da', 'do', 'dos', 'das', 'e'];
  const bonito = (n) => String(n || '').toLowerCase().split(' ').filter(Boolean).map((w, i) => (i && NOME_MIN.includes(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
  const primeiro = (n) => bonito(String(n || '').trim().split(/\s+/)[0] || '');
  const soDigitos = (s) => String(s || '').replace(/\D/g, '');
  const tel55 = (t) => { const d = soDigitos(t); return d.startsWith('55') && d.length >= 12 ? d : d.length === 10 || d.length === 11 ? '55' + d : d; };
  const telBonito = (t) => { const d = soDigitos(t).replace(/^55(?=\d{10,11}$)/, ''); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : String(t || ''); };

  /* ---------- estado (só em memória) ---------- */
  const S = { sessao: lerLS(K_SESSAO), linhas: [], vistos: null, filtro: 'abertas', busca: '', sel: null, ag: null, rascunho: {}, carregando: false, ultimoOk: 0, opcoes: null, novosNaoVistos: 0, modo: null, visao: 'pedidos', ind: { per: 'hoje', origem: 'real', de: '', ate: '', linhas: null, em: 0, carregando: false, erro: false } };
  const ROT_FILA = { novo: 'Nova', em_contato: 'Em contato', resolvido: 'Resolvida', descartado: 'Descartada' };
  // Situação detalhada para o gráfico: "aguardando_equipe" sozinho misturava pedidos abertos com os que a equipe já encerrou (a aba "Abertas" só conta os abertos).
  const situacaoDetalhe = (r) => {
    if (r.situacao === 'marcado') return r.agendado_em ? 'Agendado pela equipe' : r.tipo === 'marcacao' ? 'Marcado pelo paciente' : 'Marcado';
    if (r.situacao === 'cancelado') return 'Cancelado'; if (r.situacao === 'vencido') return 'Prazo encerrado';
    if (r.situacao === 'aguardando_equipe' || r.situacao === 'aviso_equipe') {
      const q = r.situacao === 'aviso_equipe' ? 'Quer WhatsApp' : 'Aguardando a equipe';
      return r.fila === 'novo' ? q + ' · nova' : r.fila === 'em_contato' ? q + ' · em contato' : r.fila === 'resolvido' ? 'Encerrada pela equipe, sem horário' : r.fila === 'descartado' ? 'Descartada pela equipe' : q;
    }
    return ROT_SIT[r.situacao] || r.situacao;
  };
  const ROT_SIT = { aguardando_equipe: 'Aguardando a equipe', aviso_equipe: 'Quer WhatsApp', marcado: 'Marcado', cancelado: 'Cancelado', vencido: 'Prazo encerrado' };

  /* ---------- sessão e chamadas ao banco ---------- */
  function msgErro(e) {
    const t = String((e && e.message) || '');
    if (e && e.code === '42501') return 'Sua conta não tem acesso à equipe.';
    if (/pedido_cancelado_pelo_paciente/.test(t)) return 'O paciente cancelou este pedido: não dá para agendar.';
    if (/data_fora_do_prazo/.test(t)) return 'A data está fora do prazo permitido.';
    if (/dados_invalidos/.test(t)) return 'Data ou hora inválida.';
    if (/sem_agendamento_da_equipe/.test(t)) return 'Este pedido não tem agendamento feito pela equipe.';
    if (e && e.status === 0) return 'Sem conexão com a internet. Tente de novo.';
    return 'Não foi possível concluir agora. Tente de novo.';
  }
  // Toda chamada tem prazo: sem isso, uma conexão pendurada deixava "carregando" ligado para sempre e a lista e os indicadores paravam de atualizar.
  const HTTP_PRAZO_MS = 25e3;
  async function http(url, init) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    if (ac) setTimeout(() => ac.abort(), HTTP_PRAZO_MS);   // se a resposta já terminou, abortar não faz nada
    try { return await fetch(url, ac ? Object.assign({}, init, { signal: ac.signal }) : init); } catch { const e = new Error('rede'); e.status = 0; throw e; }
  }
  async function entrar(email, senha) {
    const r = await http(`${SB}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: senha }) });
    if (!r.ok) { const e = new Error('login'); e.status = r.status; throw e; }
    guardarSessao(await r.json(), email);
  }
  function guardarSessao(d, email) {
    S.sessao = { access: d.access_token, refresh: d.refresh_token, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000, email: email || (S.sessao && S.sessao.email) || (d.user && d.user.email) || '' };
    gravarLS(K_SESSAO, S.sessao);
  }
  let renovando = null;
  function renovar() {
    if (!S.sessao || !S.sessao.refresh) return Promise.reject(Object.assign(new Error('sem sessão'), { status: 401 }));
    if (renovando) return renovando;
    renovando = (async () => {
      // Outra aba pode ter renovado agora há pouco: o código de renovação é de uso único, então usa-se o que ela já gravou.
      const g = lerLS(K_SESSAO);
      if (g && g.refresh && g.refresh !== S.sessao.refresh && g.exp > S.sessao.exp) { S.sessao = g; return; }
      const r = await http(`${SB}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: S.sessao.refresh }) });
      if (!r.ok) {
        // Só desconecta quando o servidor recusa o login guardado (400/401/403). Falha do servidor (5xx) ou excesso de pedidos (429): mantém o login e tenta de novo depois.
        const e = new Error(r.status === 400 || r.status === 401 || r.status === 403 ? 'sessão expirou' : 'renovação adiada');
        e.status = r.status === 400 || r.status === 401 || r.status === 403 ? 401 : (r.status || 503);
        if (e.status === 401) { const g2 = lerLS(K_SESSAO); if (g2 && g2.refresh && g2.refresh !== S.sessao.refresh) { S.sessao = g2; return; } }   // outra aba renovou no meio do caminho
        throw e;
      }
      guardarSessao(await r.json());
    })().finally(() => { renovando = null; });
    return renovando;
  }
  async function rpc(nome, args, tentou) {
    if (!S.sessao) throw Object.assign(new Error('sem sessão'), { status: 401 });
    if (Date.now() > S.sessao.exp - 60e3) { try { await renovar(); } catch (e) { if (e.status === 401 || Date.now() > S.sessao.exp) throw e; } }   // renovação adiada (rede/servidor) mas o login ainda vale: segue
    const r = await http(`${SB}/rest/v1/rpc/${nome}`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + S.sessao.access, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) });
    if (r.status === 401 && !tentou) { await renovar(); return rpc(nome, args, true); }
    const txt = await r.text(); let d = null; try { d = JSON.parse(txt); } catch { /* corpo vazio */ }
    if (!r.ok) throw Object.assign(new Error((d && (d.message || d.hint)) || 'HTTP ' + r.status), { status: r.status, code: d && d.code });
    return d;
  }
  function sair(motivo) {
    S.sessao = null; gravarLS(K_SESSAO, null); S.linhas = []; S.ind.linhas = null; S.ind.em = 0; S.visao = 'pedidos'; S.vistos = null; S.sel = null; S.ag = null; S.rascunho = {};
    $('#app').hidden = true; $('#ficha').hidden = true; $('#fundoFicha').hidden = true; $('#modal').hidden = true; document.title = tituloBase();
    mostrarLogin(motivo);
  }
  function mostrarLogin(motivo) {
    $('#telaLogin').hidden = false; $('#app').hidden = true; $('#lgSenha').value = '';
    modoLogin('entrar', '', motivo);
  }

  /* ---------- esqueci a senha (e-mail com link; a senha nova é gravada pelo próprio Supabase Auth) ---------- */
  const urlDoPainel = () => { const u = new URL('./', location.href); u.hash = ''; u.search = ''; return u.toString(); };
  function modoLogin(m, info, erro) {
    $('#formLogin').hidden = m !== 'entrar'; $('#formEsqueci').hidden = m !== 'esqueci'; $('#formNova').hidden = m !== 'nova';
    const i = $('#lgInfo'), e = $('#lgErro'); i.hidden = !info; i.textContent = info || ''; e.hidden = !erro; e.textContent = erro || '';
    const alvo = m === 'entrar' ? '#lgEmail' : m === 'esqueci' ? '#esqEmail' : '#novaSenha'; setTimeout(() => { const f = $(alvo); if (f) f.focus(); }, 0);
  }
  async function pedirLink(email) {
    // O Supabase responde igual exista ou não a conta (não revela quem tem cadastro). O link volta para esta página.
    const r = await http(`${SB}/auth/v1/recover?redirect_to=${encodeURIComponent(urlDoPainel())}`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
    if (!r.ok) { const e = new Error('recover'); e.status = r.status; throw e; }
  }
  async function gravarSenhaNova(token, senha) {
    const r = await http(`${SB}/auth/v1/user`, { method: 'PUT', headers: { apikey: KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: senha }) });
    let d = null; try { d = await r.json(); } catch { /* sem corpo */ }
    if (!r.ok) { const e = new Error((d && (d.msg || d.message)) || 'senha'); e.status = r.status; e.codigo = d && (d.error_code || d.code); throw e; }
    return d || {};
  }
  const msgSenha = (e) => e.status === 0 ? 'Sem conexão com a internet.' : e.codigo === 'weak_password' ? 'Senha fraca. Use pelo menos 8 caracteres, com letras e números.' : e.codigo === 'same_password' ? 'A senha nova precisa ser diferente da anterior.' : e.status === 401 || e.status === 403 ? 'O link venceu ou já foi usado. Peça outro em "Esqueci a senha".' : 'Não foi possível salvar a senha. Tente de novo.';
  let recup = null, cooldown = 0;
  $('#btEsqueci').addEventListener('click', () => { $('#esqEmail').value = $('#lgEmail').value; modoLogin('esqueci'); });
  $('#esqVoltar').addEventListener('click', () => modoLogin('entrar'));
  $('#formEsqueci').addEventListener('submit', async (ev) => {
    ev.preventDefault(); const b = $('#esqEnviar'), email = $('#esqEmail').value.trim(); if (!email || Date.now() < cooldown) return;
    b.disabled = true; b.textContent = 'Enviando…';
    try { await pedirLink(email); cooldown = Date.now() + 60e3; $('#lgEmail').value = email; modoLogin('entrar', 'Se este e-mail tiver conta, enviamos um link para criar a senha nova. Confira a caixa de entrada e o spam. O link vale por pouco tempo.'); }
    catch (x) { modoLogin('esqueci', '', x.status === 429 ? 'Muitos pedidos seguidos. Espere alguns minutos e tente de novo.' : x.status === 0 ? 'Sem conexão com a internet.' : 'Não foi possível enviar agora. Tente de novo em instantes.'); }
    finally { b.disabled = false; b.textContent = 'Enviar o link'; }
  });
  $('#formNova').addEventListener('submit', async (ev) => {
    ev.preventDefault(); const a = $('#novaSenha').value, b2 = $('#novaSenha2').value, bt = $('#novaSalvar');
    if (a.length < 8 || !/[A-Za-z]/.test(a) || !/\d/.test(a)) { modoLogin('nova', '', 'Use pelo menos 8 caracteres, com letras e números.'); return; }
    if (a !== b2) { modoLogin('nova', '', 'As duas senhas não são iguais.'); return; }
    bt.disabled = true; bt.textContent = 'Salvando…';
    try { const u = await gravarSenhaNova(recup, a); recup = null; $('#novaSenha').value = ''; $('#novaSenha2').value = ''; if (u.email) $('#lgEmail').value = u.email; modoLogin('entrar', 'Senha alterada. Entre com a senha nova.'); }
    catch (x) { modoLogin('nova', '', msgSenha(x)); }
    finally { bt.disabled = false; bt.textContent = 'Salvar a senha nova'; }
  });

  /* ---------- avisos ---------- */
  function toast(txt, tipo) { const t = h('div', { class: 'toast ' + (tipo || '') }, txt); $('#toasts').append(t); setTimeout(() => t.remove(), tipo === 'ruim' ? 7000 : 4500); }
  function beep() {
    try { const c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = 0.06; o.start(); o.stop(c.currentTime + 0.18); setTimeout(() => c.close(), 400); } catch { /* sem som */ }
  }

  /* ---------- classificação ---------- */
  const aberta = (r) => (r.situacao === 'aguardando_equipe' || r.situacao === 'aviso_equipe') && (r.fila === 'novo' || r.fila === 'em_contato');
  const restante = (r) => (r.vence_em ? Date.parse(r.vence_em) - Date.now() : null);
  const vencendo = (r) => aberta(r) && r.vence_em && restante(r) < 3 * 3600e3;
  const agendadaEquipe = (r) => r.situacao === 'marcado' && !!r.agendado_em;
  /* WhatsApp do paciente: o site registra quando ele ABRIU o WhatsApp e quando disse "Sim, enviei" (dados.whatsapp, devolvido pelo banco no campo "whatsapp").
     "Sim, enviei" é só a declaração do paciente: quem confere depois é o Klingo, quando o paciente aparece como marcado. undefined = o banco ainda não devolve o campo (não dá para saber). */
  const zapDe = (r) => (r.whatsapp === undefined ? undefined : r.whatsapp && typeof r.whatsapp === 'object' ? r.whatsapp : {});
  const semEnvio = (r) => { const z = zapDe(r); return z !== undefined && r.tipo === 'pre_marcacao' && r.situacao === 'aguardando_equipe' && aberta(r) && !z.enviadoEm; };
  const avisoZapMs = () => (Number(S.modo && S.modo.whatsapp_aviso_horas) || 6) * 3600e3;   // "Avisar quando faltar" das Configurações
  const semEnvioPerto = (r) => semEnvio(r) && !!r.vence_em && restante(r) < avisoZapMs();
  const temDadoZap = () => S.linhas.some((r) => zapDe(r) !== undefined);
  function textoZap(r) {
    const z = zapDe(r); if (z === undefined || r.tipo !== 'pre_marcacao') return null;
    if (z.enviadoEm) return `Paciente informou que enviou, às ${dataHoraDe(z.enviadoEm)}${z.abertoEm ? ` (abriu o WhatsApp às ${dataHoraDe(z.abertoEm)})` : ''}. É só a declaração dele: a conferência é feita depois pelo Klingo, quando ele aparecer como marcado.`;
    if (z.abertoEm) return `Abriu o WhatsApp às ${dataHoraDe(z.abertoEm)}, mas não informou que enviou a mensagem.`;
    return 'Não abriu o WhatsApp pelo site e não informou envio. Vale chamar o paciente.';
  }
  const nomePedido = (r) => r.nome_paciente || 'Sem nome';
  const respNome = (r) => r.responsavel || r.nome_paciente || '';
  const consultaDe = (r) => r.consulta || 'Consulta';
  // O banco guarda o motivo como a mensagem escrita para o paciente. Para a equipe mostramos um rótulo curto; texto que não reconhecemos aparece como veio.
  const MOTIVOS_EQUIPE = [
    [/primeira consulta|atendimento recente seu com esta m[eé]dic|primeiro agendamento [eé] feito pela equipe/i, 'Primeira consulta com esta médica: o primeiro agendamento é feito pela equipe (WhatsApp)'],
    [/atendido nesta especialidade h[aá] pouco tempo/i, 'Retorno recente na mesma especialidade: a equipe confirma'],
    [/regra da cl[ií]nica/i, 'Regra da clínica: o agendamento é feito pela equipe'],
    [/agendada apenas pela equipe|s[oó] a equipe agenda/i, 'Consulta que só a equipe agenda'],
    [/n[aã]o tem cadastro na cl[ií]nica|ainda n[aã]o tem cadastro/i, 'Paciente sem cadastro na clínica'],
    // CPF: cada caso diz o que fazer (antes um rótulo só escondia se faltava, se estava repetido ou se não batia). Texto de função recebe o pedido.
    [/^Falta o CPF/i, (r) => (r && r.tipo_ident === 'filho' ? 'Falta o CPF da criança no cadastro: pedir ao responsável (ele informa em Meus dados ou pelo WhatsApp)' : 'Falta o CPF no cadastro: pedir ao paciente (ele informa em Meus dados ou pelo WhatsApp)')],
    [/aparece em mais de um cadastro|tamb[eé]m est[aá] cadastrado para/i, 'CPF repetido no cadastro: cada pessoa precisa do próprio CPF (pedir o CPF correto)'],
    [/usa o CPF do respons[aá]vel/i, 'A criança usa o CPF do responsável: pedir o CPF próprio dela'],
    [/n[aã]o batem com o cadastro da cl[ií]nica/i, 'CPF ou nascimento não batem com o cadastro da clínica: conferir com o responsável'],
    [/cpf/i, 'Problema com o CPF no cadastro: a equipe confere'],
    [/conv[eê]nio ou plano|conv[eê]nio n[aã]o est[aá] dispon|plano do seu conv[eê]nio/i, 'Convênio/plano: a equipe confere'],
    [/confirma[cç][aã]o do hor[aá]rio n[aã]o chegou|n[aã]o conseguimos confirmar se o hor[aá]rio/i, 'Não deu para confirmar se o horário foi marcado: conferir no Klingo'],
  ];
  const motivoEquipe = (txt, r) => { if (!txt) return txt; const m = MOTIVOS_EQUIPE.find(([re]) => re.test(txt)); return m ? (typeof m[1] === 'function' ? m[1](r) : m[1]) : txt; };
  // O item de CPF que o responsável precisa resolver, lido do motivo (pedidos antigos não têm "pendências"). Vazio se o motivo não é de CPF.
  const cpfDoMotivo = (r) => {
    const m = String(r.motivo || ''), c = r.tipo_ident === 'filho', n = primeiro(r.nome_paciente) || 'a criança';
    if (/^Falta o CPF/i.test(m)) return c ? `CPF de ${n}` : 'Seu CPF';
    if (/aparece em mais de um cadastro|tamb[eé]m est[aá] cadastrado para/i.test(m)) return c ? `CPF próprio de ${n} (o cadastrado está repetido)` : 'Seu CPF próprio (o cadastrado está repetido)';
    if (/usa o CPF do respons[aá]vel/i.test(m)) return `CPF próprio de ${n} (hoje usa o do responsável)`;
    if (/n[aã]o batem com o cadastro da cl[ií]nica/i.test(m)) return c ? `CPF e data de nascimento de ${n} (não batem com a clínica)` : 'Seu CPF e data de nascimento (não batem com a clínica)';
    return '';
  };
  const pagtoDe = (r) => (r.pagamento === 'convenio' ? ['Convênio', r.convenio ? 'plano: ' + r.convenio : '', r.plano ? 'produto: ' + r.plano : ''].filter(Boolean).join(' · ') : r.pagamento === 'particular' ? 'Particular' : (r.pagamento || 'Pagamento a confirmar'));
  const prefDe = (r) => { const d = (r.dias || []).map((x) => diaPref(x)), p = periodoPref(r.periodo); return { dias: d, periodo: p, txt: [d.length ? d.join(', ') : '', p ? { manha: 'manhã', tarde: 'tarde', noite: 'noite' }[p] : ''].filter(Boolean).join(' · ') }; };
  const FILTROS = {
    abertas: (r) => aberta(r), novas: (r) => aberta(r) && r.fila === 'novo', contato: (r) => aberta(r) && r.fila === 'em_contato', vencendo: (r) => vencendo(r), semenvio: (r) => semEnvio(r),
    agendadas: (r) => r.situacao === 'marcado', hoje: (r) => r.situacao === 'marcado' && r.horario_data === hojeBahia(), agendadashoje: (r) => agendadaEquipe(r) && diaDe(r.agendado_em) === hojeBahia(),
    encerradas: (r) => !aberta(r) && r.situacao !== 'marcado', todas: () => true
  };
  const ABAS = [['abertas', 'Abertas'], ['agendadas', 'Agendadas'], ['encerradas', 'Encerradas'], ['todas', 'Todas']];
  function ordenar(l, filtro) {
    const c = l.slice();
    if (['abertas', 'novas', 'contato', 'vencendo', 'semenvio'].includes(filtro)) c.sort((a, b) => (a.vence_em ? Date.parse(a.vence_em) : 9e15) - (b.vence_em ? Date.parse(b.vence_em) : 9e15) || Date.parse(a.criado_em) - Date.parse(b.criado_em));
    else if (filtro === 'agendadas' || filtro === 'hoje') c.sort((a, b) => String(a.horario_data || '9') + String(a.horario_hora || '').padStart(5, '0') < String(b.horario_data || '9') + String(b.horario_hora || '').padStart(5, '0') ? -1 : 1);
    else c.sort((a, b) => Date.parse(b.atualizado_em) - Date.parse(a.atualizado_em));
    return c;
  }

  /* ---------- carregar a lista ---------- */
  async function carregar(silencioso) {
    if (S.carregando || !S.sessao) return; S.carregando = true;
    try {
      const l = await rpc('pre_marcacao_listar', { p: { dias: 30 } });
      if (!Array.isArray(l)) throw new Error('resposta');
      const novas = [];
      if (S.vistos) for (const r of l) if (!S.vistos.has(r.id) && aberta(r) && r.fila === 'novo') novas.push(r);
      S.vistos = new Set(l.map((r) => r.id)); S.linhas = l; S.ultimoOk = Date.now();
      if (novas.length) { S.novosNaoVistos += novas.length; toast(novas.length === 1 ? `Nova pré-marcação: ${nomePedido(novas[0])}` : `${novas.length} novas pré-marcações`, 'ok'); if ($('#chkSom').checked) beep(); }
      $('#aviso').hidden = true; desenharTudo(); lerModo();
    } catch (e) {
      if (e && e.code === '42501') { sair('Esta conta não tem acesso à equipe. Entre com outra conta.'); }
      else if (e && e.status === 401) { sair('A sessão expirou. Entre de novo.'); }
      else { const a = $('#aviso'); a.hidden = false; a.textContent = S.ultimoOk ? `Sem atualizar desde as ${horaDe(S.ultimoOk)}. ${msgErro(e)}` : msgErro(e); if (!silencioso) toast(msgErro(e), 'ruim'); }
    } finally { S.carregando = false; }
  }

  /* ---------- desenho: resumo, abas, lista ---------- */
  function desenharTudo() {
    $('#atualizadoEm').textContent = S.ultimoOk ? 'Atualizado às ' + horaDe(S.ultimoOk) : '';
    $('#quem').textContent = S.sessao ? S.sessao.email : '';
    const nNovas = S.linhas.filter(FILTROS.novas).length;
    document.title = (nNovas ? `(${nNovas}) ` : '') + tituloBase();
    desenharResumo(); desenharAbas(); desenharLista(); atualizarFichaSePreciso();
  }
  function desenharResumo() {
    const c = (f) => S.linhas.filter(FILTROS[f]).length;
    const card = (f, rot, alerta) => h('button', { class: 'num' + (alerta && c(f) ? ' alerta' : '') + (S.filtro === f ? ' sel' : ''), type: 'button', 'aria-pressed': String(S.filtro === f), onclick: () => { S.filtro = f; desenharTudo(); } }, h('b', {}, c(f)), h('span', {}, rot));
    $('#resumo').replaceChildren(...[card('novas', 'Novas (ninguém atendeu)', false), card('contato', 'Em contato'), card('vencendo', 'Vencendo em 3 h', true), temDadoZap() ? card('semenvio', 'Sem envio do paciente', true) : null, card('agendadashoje', 'Agendadas por vocês hoje'), card('hoje', 'Consultas hoje')].filter(Boolean));
  }
  function desenharAbas() {
    $('#abas').replaceChildren(...ABAS.map(([f, rot]) => h('button', { class: 'aba', type: 'button', role: 'tab', 'aria-selected': String(S.filtro === f), onclick: () => { S.filtro = f; desenharTudo(); } }, rot, h('small', {}, S.linhas.filter(FILTROS[f]).length))));
  }
  function casaBusca(r) {
    const q = norm(S.busca); if (!q) return true; const dq = soDigitos(S.busca);
    return norm([r.nome_paciente, r.responsavel, r.protocolo, r.consulta, r.convenio, r.medico].join(' ')).includes(q) || (dq.length >= 4 && soDigitos(r.telefone).includes(dq));
  }
  function desenharLista() {
    const l = ordenar(S.linhas.filter(FILTROS[S.filtro] || FILTROS.todas).filter(casaBusca), S.filtro);
    $('#vazio').hidden = l.length > 0;
    $('#lista').replaceChildren(...l.map((r) => h('li', {}, itemLista(r))));
  }
  function tagPrazo(r) {
    if (!aberta(r) || !r.vence_em) return null; const ms = restante(r);
    return h('span', { class: 'tag ' + (ms <= 0 ? 'vm' : ms < 3 * 3600e3 ? 'am' : '') }, ms <= 0 ? `Prazo vencido há ${dur(ms)}` : `Vence em ${dur(ms)}`);
  }
  function itemLista(r) {
    const urg = vencendo(r) || semEnvioPerto(r), cls = ['item', urg ? 'urgente' : aberta(r) && r.fila === 'novo' ? 'novo' : aberta(r) ? 'contato' : r.situacao === 'marcado' ? 'marcado' : 'fechado', S.sel === r.id ? 'sel-item' : ''].join(' ');
    const p = prefDe(r), quando = r.horario_data ? `${dataCurta(r.horario_data)} às ${r.horario_hora}` : '';
    return h('button', { class: cls, type: 'button', onclick: () => abrirFicha(r.id), 'data-id': r.id },
      h('div', { class: 'l1' }, h('span', { class: 'nome' }, nomePedido(r), r.responsavel ? h('small', { class: 'mudo' }, ` (resp.: ${primeiro(r.responsavel)})`) : null), h('span', { class: 'proto' }, r.protocolo)),
      h('div', { class: 'l2' }, [consultaDe(r), pagtoDe(r), p.txt ? 'prefere ' + p.txt : '', r.medico ? 'médico(a): ' + r.medico : ''].filter(Boolean).join(' · ')),
      h('div', { class: 'l3' },
        h('span', { class: 'tag ' + (r.fila === 'novo' ? 'az' : r.fila === 'em_contato' ? 'am' : r.fila === 'resolvido' ? 'vd' : '') }, ROT_FILA[r.fila] || r.fila),
        h('span', { class: 'tag ' + (r.situacao === 'marcado' ? 'vd' : r.situacao === 'cancelado' || r.situacao === 'vencido' ? 'vm' : '') }, ROT_SIT[r.situacao] || r.situacao || '—'),
        tagPrazo(r), semEnvioPerto(r) ? h('span', { class: 'tag vm' }, 'Sem envio do paciente') : null, (r.pendencias || []).length && aberta(r) ? h('span', { class: 'tag am' }, `${r.pendencias.length} pendência(s)`) : null,
        r.situacao === 'marcado' && quando ? h('span', { class: 'tag vd' }, `${agendadaEquipe(r) ? 'Agendado pela equipe' : r.klingo ? 'Marcado no Klingo' : 'Horário'}: ${quando}`) : null,
        aberta(r) && quando ? h('span', { class: 'tag' }, `Pediu ${quando}`) : null,
        h('span', { class: 'tag' }, 'Chegou ' + dataHoraDe(r.criado_em))));
  }

  /* ---------- ficha do pedido ---------- */
  const achar = (id) => S.linhas.find((r) => r.id === id);
  let ultimoFoco = null;
  function abrirFicha(id) {
    ultimoFoco = document.activeElement; S.sel = id; S.ag = null; S.rascunho = {}; S.novosNaoVistos = 0;
    $('#ficha').hidden = false; $('#fundoFicha').hidden = false; document.body.style.overflow = 'hidden';
    desenharFicha(); desenharLista();
    const f = $('#ficha').querySelector('[data-foco]'); if (f) f.focus();
  }
  function fecharFicha() {
    S.sel = null; S.ag = null; $('#ficha').hidden = true; $('#fundoFicha').hidden = true; document.body.style.overflow = '';
    desenharLista(); if (ultimoFoco && document.contains(ultimoFoco)) ultimoFoco.focus();
  }
  let versaoFicha = null;
  function atualizarFichaSePreciso() {
    if (!S.sel) return; const r = achar(S.sel);
    if (!r) { fecharFicha(); toast('Este pedido saiu da lista.', ''); return; }
    if (versaoFicha && r.atualizado_em !== versaoFicha) {
      const sujo = S.rascunho.obs !== undefined && S.rascunho.obs !== (r.obs || '');   // há anotação digitada e não salva: não apaga, só avisa
      if (!sujo) desenharFicha();
      else { const b = $('#ficha').querySelector('#bannerMudou'); if (b) b.hidden = false; }
    }
  }
  const dlLinha = (rot, val) => (val === null || val === undefined || val === '' ? null : [h('dt', {}, rot), h('dd', {}, val)]);
  function desenharFicha() {
    const r = achar(S.sel); if (!r) return; const el = $('#ficha'), topo = el.scrollTop; versaoFicha = r.atualizado_em;
    const p = prefDe(r), tel = tel55(r.telefone);
    el.replaceChildren(
      h('div', { class: 'ficha-topo' }, h('h2', { id: 'fichaTit' }, nomePedido(r)), h('button', { class: 'bt sec', type: 'button', 'data-foco': '', onclick: fecharFicha, 'aria-label': 'Fechar a ficha' }, 'Fechar ✕')),
      h('div', { id: 'bannerMudou', class: 'box-aviso', style: 'margin:12px 14px 0', hidden: true }, 'Este pedido foi atualizado por outra pessoa. ', h('button', { class: 'bt peq', type: 'button', onclick: () => { delete S.rascunho.obs; desenharFicha(); } }, 'Recarregar a ficha (perde a anotação não salva)')),
      h('div', { class: 'atalhos' }, h('button', { class: 'chip', type: 'button', onclick: () => irPara('blocoAgenda') }, '📅 Agendar ↓'), h('button', { class: 'chip', type: 'button', onclick: () => irPara('blocoWhats') }, '💬 WhatsApp ↓'), h('button', { class: 'chip', type: 'button', onclick: () => irPara('obs') }, '📝 Anotações ↓')),
      h('div', { class: 'bloco' }, h('h3', {}, 'Quem pediu'), h('dl', { class: 'dl' },
        dlLinha('Paciente', nomePedido(r) + (r.tipo_ident === 'filho' ? ' (criança)' : '')), dlLinha('Responsável', r.responsavel),
        dlLinha('WhatsApp / telefone', r.telefone ? h('span', {}, telBonito(r.telefone), ' ', h('button', { class: 'bt peq', type: 'button', onclick: () => copiar(tel, 'Telefone copiado') }, 'Copiar')) : 'Não informado'),
        dlLinha('E-mail', r.email), dlLinha('Nascimento', r.nascimento), dlLinha('Protocolo', r.protocolo), dlLinha('Chegou em', dataHoraDe(r.criado_em)))),
      h('div', { class: 'bloco' }, h('h3', {}, 'O que pediu'), h('dl', { class: 'dl' },
        dlLinha('Consulta', r.consulta || 'Não informada (a paciente não escolheu)'), dlLinha('Pagamento', r.pagamento === 'nao_sei' ? 'Não sabe informar' : r.pagamento ? pagtoDe(r) : 'Não informado'), dlLinha('Carteirinha', r.pagamento === 'convenio' ? (r.carteirinha ? 'Enviou a foto' : 'Ainda não enviou') : null),
        dlLinha('Médico(a) de interesse', r.medico), dlLinha('Preferência', p.txt ? 'Dias: ' + (p.dias.join(', ') || 'qualquer') + ' · Período: ' + (p.periodo || 'qualquer') : null),
        dlLinha('Horário que escolheu', r.horario_data && !agendadaEquipe(r) ? `${dataLonga(r.horario_data)} às ${r.horario_hora}${r.klingo && r.klingo.hora2 ? ' e ' + r.klingo.hora2 + ' (1ª consulta: 2 horários seguidos)' : ''}${r.horario_local ? ' · ' + r.horario_local : ''}` : null),
        dlLinha('O que falta o paciente informar', (r.pendencias || []).length ? r.pendencias.join('; ') : null), dlLinha('Motivo', motivoEquipe(r.motivo, r)),
        dlLinha('Prazo', aberta(r) && r.vence_em ? (restante(r) <= 0 ? `Venceu há ${dur(restante(r))}` : `Vence em ${dur(restante(r))} (${dataHoraDe(r.vence_em)})`) : null), dlLinha('WhatsApp do paciente', textoZap(r)))),
      blocoAtendimento(r), blocoAgenda(r), blocoWhats(r), blocoHistorico(r));
    el.scrollTop = topo;
  }
  const irPara = (id) => { const e = document.getElementById(id); if (e) e.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  function copiar(txt, aviso) {
    const ok = () => toast(aviso || 'Copiado', 'ok');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(ok, () => toast('Não consegui copiar. Selecione o texto e copie.', 'ruim'));
    else { const t = h('textarea', {}, txt); document.body.append(t); t.select(); try { document.execCommand('copy'); ok(); } catch { toast('Não consegui copiar.', 'ruim'); } t.remove(); }
  }

  /* ---------- atendimento (fila + anotações) ---------- */
  async function mudarFila(r, fila, obs) {
    try { await rpc('pre_marcacao_atender', { p_id: r.id, p_fila: fila, p_obs: obs === undefined ? null : obs }); delete S.rascunho.obs; toast(obs !== undefined && fila === r.fila ? 'Anotação salva' : 'Situação: ' + ROT_FILA[fila], 'ok'); await carregar(); }
    catch (e) { toast(msgErro(e), 'ruim'); }
  }
  function blocoAtendimento(r) {
    const ta = h('textarea', { id: 'obs', 'aria-label': 'Anotações internas', maxlength: '2000', oninput: (e) => { S.rascunho.obs = e.target.value; } });
    ta.value = S.rascunho.obs !== undefined ? S.rascunho.obs : (r.obs || '');
    const filas = ['novo', 'em_contato', 'resolvido', 'descartado'];
    return h('div', { class: 'bloco' }, h('h3', {}, 'Atendimento'),
      r.atendido_por_nome && r.fila !== 'novo' ? h('p', { class: 'mudo peq', style: 'margin:0 0 8px' }, `${ROT_FILA[r.fila]} por ${r.atendido_por_nome}${r.atendido_em ? ' às ' + dataHoraDe(r.atendido_em) : ''}`) : null,
      h('div', { class: 'chips', role: 'group', 'aria-label': 'Situação do atendimento' }, filas.map((f) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(r.fila === f), onclick: () => mudarFila(r, f, S.rascunho.obs !== undefined && S.rascunho.obs !== (r.obs || '') ? S.rascunho.obs : undefined) }, ROT_FILA[f]))),
      h('p', { class: 'mudo peq', style: 'margin:0 0 6px' }, '"Resolvida" ou "Descartada" avisam o paciente na tela dele ("Atendido pela equipe" / "Encerrado pela equipe"). Para confirmar um horário, use "Agendar" logo abaixo.'),
      h('label', { for: 'obs' }, 'Anotações internas (o paciente não vê)'), ta,
      h('div', { class: 'acoes' }, h('button', { class: 'bt', type: 'button', onclick: () => mudarFila(r, r.fila, ta.value) }, 'Salvar anotação')));
  }

  /* ---------- agenda: horários livres e agendamento ---------- */
  const pid = (procId) => Number(String(procId || '').replace(/^c-/, ''));
  async function carregarOpcoes() {
    if (S.opcoes && Date.now() - S.opcoes.t < 300e3) return S.opcoes.r;
    let r = { ok: false, convenios: [], consultasNaApi: null };
    try { const resp = await fetch(SB + '/functions/v1/teste-opcoes-klingo', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + KEY }, body: '{}' }), d = await resp.json(); if (d && d.ok) r = { ok: true, convenios: d.convenios || [], consultasNaApi: d.consultasNaApi || null }; } catch { /* segue sem a lista */ }
    if (r.ok) S.opcoes = { t: Date.now(), r }; return r;
  }
  function iniciarAg(r) {
    const p = prefDe(r);
    S.ag = { id: r.id, procId: r.proc_id || '', pagador: r.pagador || 'Particular', janelas: 0, slots: [], estado: '', motivo: '', carregando: false, erro: '', medico: '', periodo: '', dias: new Set(), escolhidos: [], falha: null, busca: 0, pref: p, manual: { data: '', hora: '', medico: r.medico || '', local: '' } };
  }
  const chaveSlot = (s) => `${s.data}|${s.hora}|${norm(s.medico)}`;
  const mapaOcupados = (idAtual) => { const m = new Map(); for (const x of S.linhas) if (x.id !== idAtual && agendadaEquipe(x) && x.horario_data) m.set(`${x.horario_data}|${String(x.horario_hora).slice(0, 5)}|${norm(x.medico)}`, x); return m; };
  async function buscarAgenda(r, mais) {
    const ag = S.ag; if (!ag || ag.carregando) return;
    if (!ag.procId) { ag.estado = 'fora_do_escopo'; ag.motivo = 'Este pedido não tem uma consulta escolhida. Escolha a consulta acima ou registre o horário à mão.'; desenharAgenda(r); return; }
    ag.carregando = true; ag.erro = ''; desenharAgenda(r);
    try {
      const op = await carregarOpcoes();
      if (op.consultasNaApi && !op.consultasNaApi.includes(pid(ag.procId))) { ag.estado = 'fora_do_escopo'; ag.motivo = 'A agenda online não oferece esta consulta: só a equipe agenda. Registre o horário à mão (abaixo) depois de marcar no Klingo.'; ag.slots = []; return; }
      const ini = mais ? ag.janelas : 0, fim = Math.min(ini + 1, JANELA_MAX);
      if (!mais) { ag.slots = []; ag.janelas = 0; }
      const rs = await Promise.all(Array.from({ length: fim - ini + 1 }, (_, i) => fetch(SB + '/functions/v1/teste-agenda-klingo', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + KEY }, body: JSON.stringify({ consulta: pid(ag.procId), pagador: ag.pagador, janela: ini + i, semFiltro: true }) }).then((x) => x.json())));
      const ruim = rs.find((x) => !x || !x.ok);
      if (ruim) { ag.estado = ruim && ruim.estado === 'limite' ? 'limite' : 'indisponivel'; ag.motivo = ''; return; }
      const sem = rs.find((x) => x.estado === 'fora_do_escopo' || x.estado === 'sem_plano');
      if (sem) { ag.estado = sem.estado; ag.motivo = sem.motivo || ''; ag.slots = []; return; }
      const vistos = new Set(ag.slots.map(chaveSlot));
      for (const x of rs) for (const hh of x.horarios || []) {
        const s = { data: hh.data, hora: hh.hora, medico: bonito(hh.profissional || 'Médico(a)'), medicoId: String(hh.profissionalId || ''), unidade: hh.unidade ? bonito(hh.unidade) : '' };
        if (!vistos.has(chaveSlot(s))) { vistos.add(chaveSlot(s)); ag.slots.push(s); }
      }
      ag.slots.sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora)); ag.janelas = fim + 1;
      ag.estado = ag.slots.length ? 'com_horarios' : 'sem_horarios'; ag.motivo = '';
      if (!mais && !ag.medico && r.medico) { const m = ag.slots.find((s) => norm(s.medico) === norm(r.medico)); if (m) ag.medico = m.medico; }
    } catch { ag.estado = 'indisponivel'; }
    finally { ag.carregando = false; if (S.ag === ag && S.sel === r.id) desenharAgenda(r); }
  }
  function slotsFiltrados(ag) {
    return ag.slots.filter((s) => (!ag.medico || s.medico === ag.medico) && (!ag.periodo || periodoDe(s.hora) === ag.periodo) && (!ag.dias.size || ag.dias.has(dowDe(s.data))));
  }
  const combina = (ag, s) => { const p = ag.pref; return (!p.dias.length || p.dias.includes(DOW_ASCII[dowDe(s.data)])) && (!p.periodo || p.periodo === periodoDe(s.hora)) && (p.dias.length || p.periodo); };
  const DOW_ASCII = DOW.map((d) => semAcento(d));
  function blocoAgenda(r) {
    if (!S.ag || S.ag.id !== r.id) { iniciarAg(r); }
    const caixa = h('div', { class: 'bloco', id: 'blocoAgenda' }); desenharAgendaEm(caixa, r);
    if (S.ag && S.ag.estado === '' && !S.ag.carregando && S.ag.procId && r.situacao !== 'cancelado') setTimeout(() => { if (S.ag && S.ag.id === r.id && S.ag.estado === '' && !S.ag.carregando) buscarAgenda(r); }, 0);
    return caixa;
  }
  function desenharAgenda(r) { const c = $('#blocoAgenda'); if (c) desenharAgendaEm(c, achar(r.id) || r); }
  const marcouPelaEquipe = (r) => { const x = (r.historico || []).slice().reverse().find((e) => e.acao === 'marcou_klingo'); return x && x.por && x.por !== 'paciente' ? x.por : ''; };
  function textoAgendado(r) { return `${dataLonga(r.horario_data)} às ${r.horario_hora}${r.medico ? ' · ' + r.medico : ''}${r.horario_local ? ' · ' + r.horario_local : ''}`; }
  /* "Usar este horário": em PRODUÇÃO escolhe o horário NA LISTA do Klingo (assim o botão "Marcar este horário no Klingo" lança a vaga de verdade).
     Preencher "à mão" só grava no painel e NÃO lança no Klingo; por isso só serve no ambiente de teste ou quando o horário não está na lista. */
  async function usarHorarioDoPedido(r) {
    const ag = S.ag; if (!ag) return;
    const pedido = { data: r.horario_data, hora: String(r.horario_hora).slice(0, 5), medico: r.medico || '' }, k = chaveSlot(pedido), acha = () => ag.slots.find((x) => chaveSlot(x) === k);
    const preencherAMao = () => { ag.escolhidos = [k]; ag.manual = { data: pedido.data, hora: pedido.hora, medico: pedido.medico, local: r.horario_local || '' }; desenharAgenda(r); toast('Preenchi o horário à mão, logo abaixo. Confira e registre.'); };
    if (!ehProducao()) { preencherAMao(); return; }
    const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
    if (ag.procId && ag.carregando) for (let i = 0; i < 50 && ag.carregando; i++) await espera(100);
    if (ag.procId && !ag.slots.length && !ag.carregando) await buscarAgenda(r);
    for (let i = 0; i < 6 && !acha() && ag.estado === 'com_horarios' && ag.janelas <= JANELA_MAX; i++) { const antes = ag.janelas; await buscarAgenda(r, true); if (ag.janelas === antes) break; }
    if (S.ag !== ag || S.sel !== r.id) return;
    const s = acha();
    if (s) { ag.medico = s.medico; ag.escolhidos = [k]; desenharAgenda(r); toast('Horário escolhido na agenda do Klingo. Toque em "Marcar este horário no Klingo".', 'ok'); return; }
    if (ag.estado === 'com_horarios' || ag.estado === 'sem_horarios') { desenharAgenda(r); toast('Este horário não está livre na agenda do Klingo (já ocupado ou fora da agenda). Escolha outro na lista.', 'ruim'); return; }
    desenharAgenda(r); toast('Não consegui consultar a agenda do Klingo agora. Toque em "Atualizar horários" e tente de novo. (O registro à mão NÃO lança a vaga no Klingo.)', 'ruim');
  }
  function desenharAgendaEm(caixa, r) {
    const ag = S.ag, filhos = [h('h3', {}, 'Agendar sem sair do painel')];
    if (S.ag && S.ag.falha) filhos.push(h('div', { class: 'box-ruim', role: 'alert' }, h('b', {}, S.ag.falha.titulo), h('div', {}, S.ag.falha.texto), h('div', { class: 'acoes', style: 'margin-top:6px' }, h('button', { class: 'bt peq', type: 'button', onclick: () => { S.ag.falha = null; desenharAgenda(r); } }, 'Entendi'))));
    if (r.situacao === 'cancelado') { filhos.push(h('div', { class: 'box-ruim' }, r.klingo ? 'Esta marcação foi cancelada no Klingo. Não dá para agendar neste pedido.' : 'O paciente cancelou este pedido. Não dá para agendar.')); caixa.replaceChildren(...filhos); return; }
    if (r.klingo && r.klingo.estado === 'marcado' && r.situacao === 'marcado') {   // o paciente marcou DIRETO no Klingo: trocar o horário aqui desencontraria o painel e a agenda
      const porEq = marcouPelaEquipe(r);
      filhos.push(h('div', { class: 'box-ok' }, porEq ? `✅ Marcado no Klingo pela equipe (${porEq}): ` : '✅ Marcado no Klingo pelo paciente: ', h('b', {}, textoAgendado(r)), h('div', { class: 'peq' }, `${r.klingo.voucher2 ? 'Vouchers ' + r.klingo.voucher + ' e ' + r.klingo.voucher2 + ' (2 horários seguidos' + (r.klingo.hora2 ? ': o 2º às ' + String(r.klingo.hora2).slice(0, 5) : '') + ')' : 'Voucher ' + r.klingo.voucher}${r.klingo.remarcacoes ? ' · remarcado ' + r.klingo.remarcacoes + ' vez(es)' : ''}`)),
        h('div', { class: 'acoes' }, h('button', { class: 'bt perigo peq', type: 'button', onclick: () => modalCancelarKlingo(r) }, 'Cancelar no Klingo')),
        h('p', { class: 'mudo peq' }, porEq ? 'A equipe marcou esta vaga no Klingo. Para trocar o horário, cancele aqui (a vaga volta para a agenda) e agende outro.' : 'O paciente marcou direto na agenda do Klingo. Para trocar o horário, cancele aqui (a vaga volta para a agenda e ele pode marcar outra) ou peça que remarque pelo site.'));
      caixa.replaceChildren(...filhos); return;
    }
    if (agendadaEquipe(r)) {
      filhos.push(h('div', { class: 'box-ok' }, '✅ Agendado pela equipe: ', h('b', {}, textoAgendado(r)), h('div', { class: 'peq' }, `por ${(r.historico || []).slice().reverse().find((x) => x.acao === 'agendou')?.por || 'equipe'} em ${dataHoraDe(r.agendado_em)}`)),
        h('div', { class: 'acoes', style: 'margin:0 0 8px' }, h('button', { class: 'bt perigo peq', type: 'button', onclick: () => modalDesfazer(r) }, 'Desfazer agendamento'), h('span', { class: 'mudo peq', style: 'align-self:center' }, 'Para trocar o horário, escolha outro abaixo e confirme: ele substitui este.')));
    } else if (r.situacao === 'marcado') filhos.push(h('div', { class: 'box-aviso' }, 'O paciente já marcou um horário pelo site. Agendar aqui substitui esse horário.'));
    else if (r.situacao === 'vencido') filhos.push(h('div', { class: 'box-aviso' }, 'O prazo deste pedido já encerrou. Se agendar, o pedido volta a valer como marcado.'));
    if (r.horario_data && !agendadaEquipe(r) && r.situacao !== 'marcado') filhos.push(h('div', { class: 'box-aviso' }, `O paciente pediu ${dataLonga(r.horario_data)} às ${r.horario_hora}${r.medico ? ' com ' + r.medico : ''}. `, h('button', { class: 'bt peq', type: 'button', onclick: () => usarHorarioDoPedido(r) }, 'Usar este horário')));
    // filtros
    const medicos = [...new Set(ag.slots.map((s) => s.medico))].sort();
    const consOpts = CONSULTAS.slice(); if (ag.procId && !consOpts.some((c) => c[0] === ag.procId)) consOpts.unshift([ag.procId, 'Consulta ' + ag.procId]);
    const convOpts = ['Particular', ...((S.opcoes && S.opcoes.r.convenios) || [])]; if (ag.pagador && !convOpts.some((c) => norm(c) === norm(ag.pagador))) convOpts.push(ag.pagador);
    const sel = (id, val, opcoes, onch) => { const s = h('select', { id, onchange: (e) => onch(e.target.value) }, opcoes.map(([v, t]) => h('option', { value: v }, t))); s.value = val; return s; };
    filhos.push(h('div', { class: 'filtros-ag' },
      h('label', {}, 'Consulta', sel('agCons', ag.procId, [['', 'Escolher…'], ...consOpts], (v) => { ag.procId = v; ag.estado = ''; ag.slots = []; ag.medico = ''; ag.escolhidos = []; buscarAgenda(r); })),
      h('label', {}, 'Convênio / pagador', sel('agPag', ag.pagador, convOpts.map((c) => [c, c]), (v) => { ag.pagador = v; ag.estado = ''; ag.slots = []; ag.medico = ''; ag.escolhidos = []; buscarAgenda(r); })),
      h('label', {}, 'Médico(a)', sel('agMed', ag.medico, [['', 'Todos(as)'], ...medicos.map((m) => [m, m])], (v) => { ag.medico = v; desenharAgenda(r); })),
      h('label', {}, 'Período', sel('agPer', ag.periodo, [['', 'Qualquer'], ['manha', 'Manhã'], ['tarde', 'Tarde'], ['noite', 'Noite']], (v) => { ag.periodo = v; desenharAgenda(r); }))));
    filhos.push(h('div', { class: 'chips', role: 'group', 'aria-label': 'Dias da semana' }, DOW.map((d, i) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(ag.dias.has(i)), onclick: () => { ag.dias.has(i) ? ag.dias.delete(i) : ag.dias.add(i); desenharAgenda(r); } }, d)),
      ag.pref.dias.length ? h('button', { class: 'chip', type: 'button', onclick: () => { ag.dias = new Set(DOW_ASCII.map((d, i) => (ag.pref.dias.includes(d) ? i : -1)).filter((i) => i >= 0)); if (ag.pref.periodo) ag.periodo = ag.pref.periodo; desenharAgenda(r); } }, '★ Só o que o paciente pediu') : null,
      ag.dias.size || ag.periodo || ag.medico ? h('button', { class: 'chip', type: 'button', onclick: () => { ag.dias = new Set(); ag.periodo = ''; ag.medico = ''; desenharAgenda(r); } }, 'Limpar filtros') : null));
    // resultado
    const ocupados = mapaOcupados(r.id);
    if (ag.carregando) filhos.push(h('p', { class: 'mudo' }, 'Consultando os horários livres no Klingo…'));
    else if (ag.estado === 'com_horarios' || (ag.estado === 'sem_horarios' && ag.slots.length)) {
      const lista = slotsFiltrados(ag);
      if (!lista.length) filhos.push(h('p', { class: 'mudo' }, 'Nenhum horário com esses filtros. Tire algum filtro ou busque mais datas.'));
      const porDia = new Map(); for (const s of lista) { if (!porDia.has(s.data)) porDia.set(s.data, []); porDia.get(s.data).push(s); }
      for (const [data, hs] of porDia) filhos.push(h('div', { class: 'dia' }, dataLonga(data)), h('div', { class: 'horas' }, hs.map((s) => {
        const k = chaveSlot(s), on = ag.escolhidos.includes(k), usado = ocupados.get(k);
        return h('button', { class: 'hora' + (combina(ag, s) ? ' pref' : '') + (usado ? ' ocupado' : ''), type: 'button', 'aria-pressed': String(on), title: usado ? `Já agendado aqui para ${nomePedido(usado)}` : '', onclick: () => { if (on) ag.escolhidos = ag.escolhidos.filter((x) => x !== k); else if (ag.escolhidos.length < 3) ag.escolhidos.push(k); else toast('Escolha no máximo 3 horários.'); desenharAgenda(r); } }, h('b', {}, s.hora), h('small', {}, primeiro(s.medico)));
      })));
      filhos.push(h('p', { class: 'mudo peq' }, `Horários livres até ${dataCurta(ag.slots[ag.slots.length - 1].data)} · fonte: Klingo (só leitura). ★ combina = bate com o que o paciente pediu.`));
    } else if (ag.estado) {
      const MSG = { fora_do_escopo: ag.motivo || 'Esta consulta só a equipe agenda.', sem_plano: 'Não consegui traduzir este convênio/plano para a agenda. Tente "Particular" ou registre à mão.', sem_horarios: 'Sem horários livres nos próximos 30 dias para este pagador.', limite: 'A agenda está muito ocupada agora. Tente de novo em instantes.', indisponivel: 'A agenda do Klingo não respondeu agora. Tente de novo.' };
      filhos.push(h('div', { class: ag.estado === 'sem_horarios' || ag.estado === 'fora_do_escopo' ? 'box-aviso' : 'box-ruim' }, MSG[ag.estado] || ag.motivo || 'Sem horários.'));
    }
    filhos.push(h('div', { class: 'acoes' },
      h('button', { class: 'bt', type: 'button', disabled: ag.carregando || !ag.procId, onclick: () => buscarAgenda(r) }, 'Atualizar horários'),
      ag.estado === 'com_horarios' && ag.janelas <= JANELA_MAX ? h('button', { class: 'bt', type: 'button', disabled: ag.carregando, onclick: () => buscarAgenda(r, true) }, 'Buscar mais 30 dias') : null));
    // ações com o(s) horário(s) escolhido(s)
    const escolhidos = ag.escolhidos.map((k) => ag.slots.find((s) => chaveSlot(s) === k)).filter(Boolean);
    if (escolhidos.length) filhos.push(h('div', { class: 'box-info' }, h('b', {}, escolhidos.length === 1 ? 'Horário escolhido: ' : 'Horários escolhidos: '), escolhidos.map((s) => `${dataCurta(s.data)} ${s.hora} (${primeiro(s.medico)})`).join(' · ')),
      h('div', { class: 'acoes' },
        h('button', { class: 'bt prim', type: 'button', disabled: escolhidos.length !== 1, onclick: () => confirmarAgendar(r, escolhidos[0]) }, ehProducao() ? 'Marcar este horário no Klingo' : 'Agendar este horário'),
        h('button', { class: 'bt', type: 'button', onclick: () => { S.rascunho.modelo = 'opcoes'; S.rascunho.slots = escolhidos; desenharFicha(); const w = $('#blocoWhats'); if (w) w.scrollIntoView({ block: 'center' }); } }, 'Mandar como opções no WhatsApp'),
        escolhidos.length > 1 ? h('span', { class: 'mudo peq', style: 'align-self:center' }, 'Para agendar, deixe só 1 horário marcado.') : null));
    // à mão
    const m = ag.manual, campo = (rot, tipo, chave, extra) => h('label', {}, rot, h('input', Object.assign({ type: tipo, value: m[chave], oninput: (e) => { m[chave] = e.target.value; } }, extra || {})));
    filhos.push(h('details', { class: 'manual-d', style: 'margin-top:10px', open: ag.estado === 'fora_do_escopo' || ag.estado === 'indisponivel' || ag.estado === 'sem_plano' || m.data ? true : null },
      h('summary', { style: 'cursor:pointer;font-weight:650;min-height:36px' }, 'Registrar um horário à mão (consulta só da equipe, ou já marcada no Klingo)'),
      h('div', { class: 'manual', style: 'margin-top:8px' }, campo('Data', 'date', 'data', { min: hojeBahia() }), campo('Hora', 'time', 'hora'), campo('Médico(a)', 'text', 'medico', { maxlength: '120', list: 'dlMedicos' }), campo('Local', 'text', 'local', { maxlength: '160', placeholder: 'ex.: Desenvoar' })),
      h('datalist', { id: 'dlMedicos' }, medicos.map((x) => h('option', { value: x }))),
      h('div', { class: 'acoes' }, h('button', { class: 'bt prim', type: 'button', onclick: () => { if (!/^\d{4}-\d{2}-\d{2}$/.test(m.data) || !/^\d{2}:\d{2}$/.test(m.hora)) { toast('Preencha a data e a hora.', 'ruim'); return; } confirmarAgendar(r, { data: m.data, hora: m.hora, medico: m.medico.trim(), unidade: m.local.trim(), manual: true }); } }, 'Registrar agendamento'))));
    caixa.replaceChildren(...filhos);
  }

  /* ---------- confirmar e gravar o agendamento ---------- */
  function abrirModal(titulo, corpo, botoes) {
    const m = $('#modal'), c = $('#modalC'); c.replaceChildren(h('h3', { id: 'modalTit' }, titulo), corpo, h('div', { class: 'acoes', style: 'justify-content:flex-end;margin-top:14px' }, botoes)); m.hidden = false;
    const b = c.querySelector('button'); if (b) b.focus();
  }
  const fecharModal = () => { $('#modal').hidden = true; };
  let avisouMudanca = '';
  /* Em PRODUÇÃO, um horário da lista do Klingo é MARCADO de verdade no Klingo (função pre-marcacao-klingo, ação agendar_equipe).
     "Registrar à mão" e o ambiente de TESTE só gravam aqui, como sempre. */
  const MSG_AGENDAR = {
    ambiente_teste: 'O ambiente de teste está ligado: nada é marcado no Klingo.', sessao: 'Sua sessão expirou ou você não tem permissão. Entre de novo.',
    paciente_nao_identificado: 'Não achei o cadastro deste paciente no aplicativo (pelo telefone e nome do pedido). Marque direto no Klingo e use "Registrar à mão".',
    paciente_ambiguo: 'Mais de um cadastro do aplicativo combina com este pedido. Marque direto no Klingo e use "Registrar à mão".',
    sem_cpf: 'Falta o CPF no cadastro do paciente. Marque direto no Klingo e use "Registrar à mão".', sem_cpf_proprio: 'A criança usa o CPF do responsável. Cadastre-a no Klingo, marque lá e use "Registrar à mão".',
    cpf_repetido: 'O CPF deste paciente aparece em mais de um cadastro do aplicativo. Marque direto no Klingo e use "Registrar à mão".',
    nao_confere: 'O CPF e a data de nascimento do cadastro não batem com o cadastro do Klingo. Confira os dados e marque direto no Klingo.',
    sem_cadastro_klingo: 'O paciente ainda não tem cadastro no Klingo. Cadastre-o lá, marque e use "Registrar à mão".', sem_cadastro_definitivo: 'O cadastro do paciente no Klingo precisa ser conferido pela recepção antes de marcar.',
    sessao_nao_confere: 'O Klingo abriu outro cadastro, não o do paciente. Marque direto no Klingo.',
    fora_do_escopo: 'Esta consulta só a equipe agenda: marque direto no Klingo e use "Registrar à mão".', convenio_inativo: 'Este convênio não está disponível para marcação agora.', plano_nao_resolvido: 'Não consegui usar este convênio/plano na agenda. Tente "Particular" ou marque direto no Klingo.',
    horario_ocupado: 'Este horário acabou de ser ocupado no Klingo. Atualizei a lista: escolha outro.', horario_passado: 'Este horário já passou.', ja_tem_marcacao_horario: 'O paciente já tem outra marcação neste mesmo horário no Klingo.',
    ja_marcado_klingo: 'Este pedido já tem uma marcação ativa no Klingo. Cancele antes de marcar outra.', pedido_cancelado: 'O paciente cancelou este pedido.', pedido_nao_encontrado: 'Não achei este pedido. Atualize o painel.',
    indisponivel: 'O Klingo não respondeu agora. Tente de novo.', limite: 'O Klingo está muito ocupado. Tente de novo em instantes.', limite_servidor: 'Muitas tentativas. Aguarde um pouco e tente de novo.', desligado: 'A marcação direta está desligada no servidor.',
    dados_invalidos: 'Dados do horário inválidos. Atualize os horários e tente de novo.',
    incerto: 'O Klingo não confirmou se a vaga foi marcada. Confira na agenda do Klingo ANTES de tentar de novo (para não marcar duas vezes).',
    erro: 'Não foi possível concluir. Confira na agenda do Klingo se o horário foi marcado ANTES de tentar de novo.', rede: 'A conexão caiu durante a marcação. Confira na agenda do Klingo se o horário foi marcado ANTES de tentar de novo.',
  };
  const INCERTOS = new Set(['incerto', 'erro', 'rede']);
  function avisarFalha(r, titulo, texto) {
    if (S.ag) S.ag.falha = { titulo, texto };
    abrirModal(titulo, h('div', {}, h('p', { class: 'box-ruim' }, texto)), [h('button', { class: 'bt prim', type: 'button', onclick: fecharModal }, 'Entendi')]);
    if (S.sel === r.id) desenharAgenda(r);
  }
  async function agendarNoKlingo(r, s) {
    const ag = S.ag; if (!ag) return;
    ag.falha = null;
    if (!s.medicoId) { fecharModal(); avisarFalha(r, 'NÃO foi marcado no Klingo', 'Este horário veio sem o código do médico. Toque em "Atualizar horários" e escolha de novo.'); return; }
    let d;
    try { d = await chamarKlingo({ acao: 'agendar_equipe', protocolo: r.protocolo, consulta: pid(ag.procId), pagador: ag.pagador, slot: { data: s.data, hora: s.hora, profissionalId: s.medicoId, unidade: s.unidade || '' } }); }
    catch (e) { d = { ok: false, motivo: e && e.status === 0 ? 'rede' : 'erro' }; }
    fecharModal();
    if (d.ok) {
      const where = `${dataLonga(s.data)} às ${s.hora}`;
      S.ag = null; S.rascunho.modelo = 'confirmacao'; delete S.rascunho.slots; await carregar();
      if (d.aviso === 'registro_pendente') { avisarFalha(r, 'Marcou no Klingo, mas o painel não registrou', `A vaga de ${where} FOI marcada no Klingo (voucher ${d.voucher}), mas o painel não conseguiu gravar o registro. NÃO marque de novo: avise a TI e confirme com o paciente.`); return; }
      toast(d.repetido ? `Esta vaga já estava marcada no Klingo para o paciente. Registro acertado (voucher ${d.voucher}).` : `Marcado no Klingo! Voucher ${d.voucher}. O paciente já pode ver o horário.`, 'ok');
      return;
    }
    const motivo = d.motivo || 'erro', texto = MSG_AGENDAR[motivo] || MSG_AGENDAR.erro + (d.mensagem ? ' (' + d.mensagem + ')' : '');
    avisarFalha(r, INCERTOS.has(motivo) ? 'NÃO SEI se marcou no Klingo' : 'NÃO foi marcado no Klingo', texto);
    if (motivo === 'horario_ocupado') { ag.escolhidos = []; buscarAgenda(r); }
  }
  async function confirmarAgendar(r, s) {
    const ocupado = mapaOcupados(r.id).get(chaveSlot({ data: s.data, hora: s.hora, medico: s.medico || '' })), aviso = [];
    const noKlingo = ehProducao() && !s.manual;
    if (ocupado) aviso.push(h('div', { class: 'box-ruim' }, `Atenção: este horário já foi agendado aqui para ${nomePedido(ocupado)}. Confirme só se for outra vaga.`));
    if (agendadaEquipe(r)) aviso.push(h('div', { class: 'box-aviso' }, `Este pedido já está agendado (${textoAgendado(r)}). O novo horário substitui o anterior.${noKlingo ? ' Se aquele foi marcado no Klingo, cancele-o lá.' : ''}`));
    const consRot = (CONSULTAS.find((c) => c[0] === (S.ag && S.ag.procId)) || [])[1] || consultaDe(r);
    const corpo = h('div', {}, h('p', {}, h('b', {}, nomePedido(r)), ' — ', noKlingo ? `${consRot} (${(S.ag && S.ag.pagador) || r.pagador || 'Particular'})` : consultaDe(r)),
      h('p', { style: 'font-size:18px;margin:6px 0' }, h('b', {}, `${dataLonga(s.data)} às ${s.hora}`), s.medico ? ` · ${s.medico}` : '', s.unidade ? ` · ${s.unidade}` : ''), aviso,
      h('p', { class: 'mudo peq' }, 'O paciente passa a ver este horário em "Acompanhar pedido" e o pedido sai da fila (resolvida).'),
      noKlingo ? h('p', { class: 'box-aviso' }, 'Será MARCADO AGORA no Klingo, de verdade, para o paciente deste pedido (cadastro achado pelo telefone e nome). Se não conseguir marcar, o motivo aparece aqui e nada é registrado.')
        : ehProducao() ? h('p', { class: 'box-ruim' }, 'Atenção: este registro à mão só grava no painel. A vaga NÃO é lançada no Klingo: lance no Klingo antes de confirmar com o paciente.') : h('p', { class: 'box-aviso' }, 'Este painel registra o agendamento no sistema de pré-marcação. A vaga no Klingo continua sendo lançada pela equipe.'));
    const ok = h('button', { class: 'bt prim', type: 'button', onclick: async () => {
      ok.disabled = true; ok.textContent = noKlingo ? 'Marcando no Klingo…' : 'Agendando…';
      try {
        const nova = await rpc('pre_marcacao_listar', { p: { dias: 30 } }), atual = (nova || []).find((x) => x.id === r.id);
        if (atual && atual.atualizado_em !== r.atualizado_em && avisouMudanca !== r.id + atual.atualizado_em) {
          avisouMudanca = r.id + atual.atualizado_em; S.linhas = nova; fecharModal(); desenharTudo();
          toast(`Este pedido mudou enquanto você olhava${atual.atendido_por_nome ? ' (' + atual.atendido_por_nome + ')' : ''}. Confira a ficha e confirme de novo.`, 'ruim'); return;
        }
        if (noKlingo) { await agendarNoKlingo(r, s); return; }
        await rpc('pre_marcacao_agendar', { p_id: r.id, p: { data: s.data, hora: s.hora, medico: s.medico || '', local: s.unidade || '' } });
        fecharModal(); toast('Agendado! O paciente já pode ver o horário.', 'ok');
        S.ag = null; S.rascunho.modelo = 'confirmacao'; delete S.rascunho.slots; await carregar();
      } catch (e) { ok.disabled = false; ok.textContent = noKlingo ? 'Marcar no Klingo' : 'Confirmar agendamento'; fecharModal(); toast(msgErro(e), 'ruim'); }
    } }, noKlingo ? 'Marcar no Klingo' : 'Confirmar agendamento');
    abrirModal(noKlingo ? 'Marcar no Klingo' : 'Confirmar agendamento', corpo, [h('button', { class: 'bt', type: 'button', onclick: fecharModal }, 'Voltar'), ok]);
  }
  function modalDesfazer(r) {
    const motivo = h('input', { type: 'text', maxlength: '200', placeholder: 'ex.: paciente pediu outro dia', 'aria-label': 'Motivo', style: 'width:100%' });
    const ok = h('button', { class: 'bt perigo', type: 'button', onclick: async () => {
      ok.disabled = true;
      try { await rpc('pre_marcacao_desagendar', { p_id: r.id, p_motivo: motivo.value }); fecharModal(); toast('Agendamento desfeito. O pedido voltou para "Em contato".', 'ok'); S.ag = null; await carregar(); }
      catch (e) { ok.disabled = false; fecharModal(); toast(msgErro(e), 'ruim'); }
    } }, 'Desfazer agendamento');
    abrirModal('Desfazer o agendamento?', h('div', {}, h('p', {}, textoAgendado(r)), h('p', { class: 'mudo peq' }, 'O paciente deixa de ver este horário e o pedido volta para "Em contato", com mais 24 h de prazo.'), h('label', {}, 'Motivo (opcional)', motivo)), [h('button', { class: 'bt', type: 'button', onclick: fecharModal }, 'Voltar'), ok]);
  }

  /* ---------- WhatsApp ---------- */
  function mensagem(r, modelo, slots) {
    const resp = primeiro(respNome(r)) || 'tudo bem', crianca = r.tipo_ident === 'filho' ? ` para ${primeiro(r.nome_paciente)}` : '', ab = 'CSI – Clínica de Saúde e Imagem';
    const hr = (s) => `• ${dataLonga(s.data)} às ${s.hora}${s.medico ? ' – ' + s.medico : ''}`;
    if (modelo === 'confirmacao') {
      const base = r.horario_data ? `${dataLonga(r.horario_data)} às ${r.horario_hora}` : '(data e hora)';
      return `Olá, ${resp}! Aqui é da ${ab}. Seu atendimento${crianca} está agendado:\n📅 ${base}\n🩺 ${consultaDe(r)}${r.medico ? ' com ' + r.medico : ''}${r.horario_local ? '\n📍 ' + r.horario_local : ''}\n\nChegue com 15 minutos de antecedência${r.pagamento === 'convenio' ? ' e traga documento com foto e a carteirinha do convênio' : ' e traga um documento com foto'}. Se não puder comparecer, avise com pelo menos 24 horas de antecedência, por favor.`;
    }
    if (modelo === 'opcoes') {
      const l = (slots || []).map(hr).join('\n') || '• (escolha horários na agenda acima)';
      return `Olá, ${resp}! Aqui é da ${ab}. Recebemos o seu pedido de ${consultaDe(r)}${crianca}. Temos estes horários:\n${l}\n\nQual você prefere? É só responder com o dia e a hora que eu já confirmo.`;
    }
    if (modelo === 'faltam') {
      const cpf = cpfDoMotivo(r), itens = (r.pendencias || []).slice(); if (cpf && !itens.some((x) => /cpf/i.test(x))) itens.unshift(cpf);
      const f = itens.map((x) => '• ' + x).join('\n') || '• (confirmar os dados do pedido)';
      const dica = cpf ? '\nSe preferir, pode nos mandar o CPF aqui mesmo, por este WhatsApp, que a equipe confirma o agendamento para você.' : '';
      return `Olá, ${resp}! Aqui é da ${ab}. Para concluir o agendamento${crianca} (${consultaDe(r)}), faltam estas informações:\n${f}\n\nPara completar, atualize em *Meus dados* e entre de novo no link de marcação${r.vence_em && restante(r) > 0 ? ' até ' + dataHoraDe(r.vence_em) : ' dentro do prazo de 24 horas'}: https://clinicacsiia.github.io/premarcacao/ ${dica}\nSe o prazo passar, o pedido é cancelado e será preciso fazer uma nova pré-marcação.`;
    }
    return `Olá, ${resp}! Aqui é da ${ab}. Recebemos o seu pedido ${r.protocolo} de ${consultaDe(r)}${crianca}. Vamos ajudar a concluir o agendamento. Podemos falar agora?`;
  }
  function blocoWhats(r) {
    const modelo = S.rascunho.modelo || (agendadaEquipe(r) ? 'confirmacao' : cpfDoMotivo(r) && aberta(r) ? 'faltam' : 'primeiro'), tel = tel55(r.telefone);   // problema de CPF: já abre em "Pedir o que falta"
    const area = h('textarea', { id: 'msgWhats', 'aria-label': 'Mensagem', style: 'min-height:150px' }); area.value = mensagem(r, modelo, S.rascunho.slots);
    const modelos = [['primeiro', 'Primeiro contato'], ['opcoes', 'Oferecer horários'], ['confirmacao', 'Confirmar agendamento'], ['faltam', 'Pedir o que falta']];
    const s = h('select', { id: 'modWhats', 'aria-label': 'Modelo da mensagem', onchange: (e) => { S.rascunho.modelo = e.target.value; area.value = mensagem(r, e.target.value, S.rascunho.slots); } }, modelos.map(([v, t]) => h('option', { value: v }, t))); s.value = modelo;
    return h('div', { class: 'bloco', id: 'blocoWhats' }, h('h3', {}, 'Mensagem de WhatsApp'),
      tel.length < 12 ? h('div', { class: 'box-aviso' }, 'Este pedido não tem um telefone válido. Copie a mensagem e envie por outro canal.') : null,
      h('div', { class: 'filtros-ag' }, h('label', {}, 'Modelo', s)), area,
      h('div', { class: 'acoes' },
        h('button', { class: 'bt prim', type: 'button', disabled: tel.length < 12, onclick: async () => { window.open(`https://wa.me/${tel}?text=${encodeURIComponent(area.value)}`, '_blank', 'noopener'); if (aberta(r) && r.fila === 'novo') await mudarFila(r, 'em_contato'); } }, 'Abrir no WhatsApp'),
        h('button', { class: 'bt', type: 'button', onclick: () => copiar(area.value, 'Mensagem copiada') }, 'Copiar mensagem')),
      h('p', { class: 'mudo peq' }, 'Ao abrir o WhatsApp, o pedido novo passa sozinho para "Em contato".'));
  }
  function blocoHistorico(r) {
    const hs = Array.isArray(r.historico) ? r.historico.slice().reverse() : [];
    return h('div', { class: 'bloco' }, h('h3', {}, 'Histórico do painel'), hs.length ? h('ul', { class: 'hist' }, hs.map((x) => h('li', {}, h('small', {}, `${dataHoraDe(x.em)} · ${x.por || 'equipe'}: `), x.texto))) : h('p', { class: 'mudo peq', style: 'margin:0' }, 'Nenhum agendamento feito por aqui ainda.'));
  }


  /* ---------- ambiente de teste x produção (só o administrador muda) ---------- */
  const ehProducao = () => !!S.modo && S.modo.teste === false;
  const tituloBase = () => `Painel da equipe · Pré-marcação (${ehProducao() ? 'PRODUÇÃO' : 'TESTE'})`;
  function aplicarModo() {
    const prod = ehProducao(), sub = $('#topoSub'), lg = $('#lgSub');
    if (sub) sub.textContent = prod ? 'Pré-marcação · PRODUÇÃO' : 'Pré-marcação · TESTE';
    if (lg) lg.replaceChildren('Pré-marcações e agendamento · ambiente de ', h('b', {}, prod ? 'PRODUÇÃO' : 'TESTE'));
    const nNovas = S.linhas.filter(FILTROS.novas).length; document.title = (nNovas ? `(${nNovas}) ` : '') + tituloBase();
  }
  async function lerModo() {
    try {
      const r = await http(`${SB}/rest/v1/rpc/pre_marcacao_modo`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' }, body: '{}' });
      if (!r.ok) return; const d = await r.json();
      if (d && typeof d.teste === 'boolean') { const mudou = !S.modo || S.modo.teste !== d.teste; S.modo = d; if (mudou) aplicarModo(); }
    } catch { /* sem rede: fica como está */ }
  }
  async function mudarModo(teste, botao) {
    try {
      const d = await rpc('pre_marcacao_modo_definir', { p_teste: teste });
      if (d && typeof d.teste === 'boolean') { S.modo = d; aplicarModo(); }
      fecharModal(); toast(teste ? 'Ambiente de teste LIGADO. Nada mais é marcado no Klingo.' : 'Ambiente de teste DESLIGADO. Os pacientes já marcam de verdade no Klingo.', 'ok');
    } catch (e) { if (botao) { botao.disabled = false; botao.textContent = teste ? 'Ligar o teste' : 'Desligar o teste agora'; } fecharModal(); toast(e && e.code === '42501' ? 'Só administradores podem mudar isso.' : msgErro(e), 'ruim'); }
  }
  function confirmarDesligarTeste() {
    const chk = h('input', { type: 'checkbox', id: 'chkEntendi' });
    const ok = h('button', { class: 'bt perigo', type: 'button', disabled: true, onclick: () => { ok.disabled = true; ok.textContent = 'Desligando…'; mudarModo(false, ok); } }, 'Desligar o teste agora');
    chk.addEventListener('change', () => { ok.disabled = !chk.checked; });
    abrirModal('Desligar o ambiente de teste?', h('div', {},
      h('p', {}, 'A partir de agora, quem entrar com o acesso rápido (celular + PIN) vai marcar, cancelar e remarcar DE VERDADE na agenda do Klingo.'),
      h('ul', { style: 'margin:6px 0 6px 18px;padding:0' }, h('li', {}, 'O CPF e o nascimento vêm do cadastro do acesso rápido.'), h('li', {}, 'Primeira consulta e retorno recente seguem as regras da clínica: nesses casos o pedido vira pré-marcação.'), h('li', {}, 'Quem não tem CPF ou cadastro na clínica faz pré-marcação para a equipe.'), h('li', {}, 'Ligar o teste de novo não apaga o que já foi marcado no Klingo.')),
      h('label', { style: 'display:flex;gap:8px;align-items:flex-start;margin-top:10px' }, chk, 'Entendi: as marcações dos pacientes passam a valer de verdade no Klingo.')),
      [h('button', { class: 'bt', type: 'button', onclick: fecharModal }, 'Voltar'), ok]);
  }
  function confirmarLigarTeste() {
    const ok = h('button', { class: 'bt prim', type: 'button', onclick: () => { ok.disabled = true; ok.textContent = 'Ligando…'; mudarModo(true, ok); } }, 'Ligar o teste');
    abrirModal('Ligar o ambiente de teste?', h('div', {}, h('p', {}, 'Os pacientes voltam a fazer só marcações de mentira (e pré-marcações). Nada mais é marcado no Klingo.'), h('p', { class: 'mudo peq' }, 'O que já foi marcado de verdade continua na agenda do Klingo e pode ser cancelado aqui na ficha do pedido.')), [h('button', { class: 'bt', type: 'button', onclick: fecharModal }, 'Voltar'), ok]);
  }
  /* ---------- WhatsApp da clínica e prazos do envio (só o administrador muda; o site lê ao abrir) ---------- */
  const zapBonito = (n) => { const d = String(n || '').replace(/\D/g, '').replace(/^55/, ''); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : d; };
  function blocoWhatsapp(m, admin) {
    const num = h('input', { type: 'tel', inputmode: 'tel', id: 'cfgZapNum', maxlength: 20, placeholder: '(71) 99999-9999', value: zapBonito(m.whatsapp || '5571999803806'), 'aria-label': 'WhatsApp da clínica' }),
      prazo = h('input', { type: 'number', id: 'cfgZapPrazo', min: 1, max: 168, value: m.prazo_pre_horas || 24, 'aria-label': 'Prazo de envio em horas' }),
      aviso = h('input', { type: 'number', id: 'cfgZapAviso', min: 1, max: 72, value: m.whatsapp_aviso_horas || 6, 'aria-label': 'Avisar quando faltar, em horas' }),
      msg = h('p', { class: 'mudo peq', id: 'cfgZapMsg', role: 'status', style: 'margin:6px 0 0' });
    [num, prazo, aviso].forEach((i) => { i.disabled = !admin; });
    const salvar = h('button', { class: 'bt prim', type: 'button', id: 'cfgZapSalvar', disabled: !admin, onclick: async () => {
      const dig = num.value.replace(/\D/g, ''), p = Number(prazo.value), a = Number(aviso.value);
      if (!/^(55)?\d{10,11}$/.test(dig) || dig.length < 10) { msg.textContent = 'Número inválido. Use DDD + número, por exemplo (71) 99999-9999.'; return; }
      if (!Number.isInteger(p) || p < 1 || p > 168) { msg.textContent = 'O prazo de envio deve ficar entre 1 e 168 horas.'; return; }
      if (!Number.isInteger(a) || a < 1 || a > 72 || a >= p) { msg.textContent = 'O aviso de prazo chegando deve ser menor que o prazo (entre 1 e 72 horas).'; return; }
      salvar.disabled = true; msg.textContent = 'Salvando…';
      try {
        const d = await rpc('pre_marcacao_whatsapp_definir', { p_numero: dig, p_prazo_horas: p, p_aviso_horas: a });
        if (d && typeof d.teste === 'boolean') S.modo = d;
        msg.textContent = 'Salvo. Os pacientes passam a ver o novo número e os novos prazos ao abrir o site.'; toast('WhatsApp e prazos salvos.', 'ok');
      } catch (e) { msg.textContent = e && e.code === '42501' ? 'Só administradores podem mudar isso.' : e && e.code === '22023' ? 'Algum valor não foi aceito. Confira o número e os prazos.' : msgErro(e); }
      salvar.disabled = false;
    } }, 'Salvar');
    const campo = (rot, el, dica) => h('label', { style: 'display:block;margin:8px 0 0;font-weight:600' }, rot, h('div', {}, el), dica ? h('small', { class: 'mudo', style: 'font-weight:400' }, dica) : null);
    return h('div', { class: 'bloco', id: 'cfgWhatsapp', style: 'margin-top:12px' }, h('h3', {}, 'WhatsApp da clínica (confirmação da pré-marcação)'),
      h('p', { class: 'mudo peq', style: 'margin:0' }, 'É para este número que o paciente envia a mensagem pronta ao concluir a pré-marcação.'),
      campo('Número do WhatsApp', num, 'Com DDD. O 55 do Brasil é colocado sozinho.'), campo('Prazo para o paciente enviar (horas)', prazo), campo('Avisar o paciente quando faltar (horas)', aviso, 'O site destaca o pedido quando faltar este tempo para o prazo acabar.'),
      admin ? h('div', { class: 'acoes', style: 'margin-top:10px' }, salvar) : h('p', { class: 'mudo peq' }, 'Só administradores podem alterar estes valores.'), msg);
  }
  async function abrirConfiguracoes() {
    await lerModo(); let papel = ''; try { papel = String((await rpc('papel_atual', {})) || ''); } catch { /* segue sem saber: o banco confere de novo ao mudar */ }
    const m = S.modo || { teste: true, antecedencia_horas: 24, cancelamento_horas: 24, max_remarcacoes: 2, prazo_pre_horas: 24, whatsapp: '5571999803806', whatsapp_aviso_horas: 6 }, prod = m.teste === false, admin = papel === 'admin';
    const estado = prod
      ? h('div', { class: 'box-ruim' }, h('b', {}, 'PRODUÇÃO: o ambiente de teste está DESLIGADO.'), h('p', { style: 'margin:6px 0 0' }, 'Quem entra com o acesso rápido marca, cancela e remarca de verdade na agenda do Klingo. Se faltar algo (CPF, cadastro na clínica, convênio sem plano) ou a regra da clínica pedir a equipe, o pedido vira pré-marcação.'))
      : h('div', { class: 'box-aviso' }, h('b', {}, 'TESTE: o ambiente de teste está LIGADO.'), h('p', { style: 'margin:6px 0 0' }, 'Os pacientes só fazem marcações de mentira (guardadas no aparelho deles) e pré-marcações. Nada é marcado nem cancelado no Klingo.'));
    const acao = admin
      ? h('div', { class: 'acoes', style: 'margin-top:10px' }, prod ? h('button', { class: 'bt prim', type: 'button', onclick: confirmarLigarTeste }, 'Ligar o ambiente de teste') : h('button', { class: 'bt perigo', type: 'button', onclick: confirmarDesligarTeste }, 'Desligar o ambiente de teste (marcar no Klingo)'))
      : h('p', { class: 'mudo peq' }, papel ? 'Só administradores podem ligar ou desligar o ambiente de teste. A sua conta é de atendente.' : 'Não foi possível confirmar o seu papel agora. Só administradores podem mudar isso.');
    abrirModal('Configurações', h('div', {}, estado, blocoWhatsapp(m, admin),
      h('p', { class: 'mudo peq' }, `Regras da marcação direta: antecedência mínima de ${m.antecedencia_horas} h; cancelar ou remarcar até ${m.cancelamento_horas} h antes; até ${m.max_remarcacoes} remarcações por pedido; as regras de "primeira consulta" e "retorno recente" da clínica valem.`), acao),
      [h('button', { class: 'bt', type: 'button', onclick: fecharModal }, 'Fechar')]);
  }

  /* ---------- aba "Primeira consulta": médicas que só atendem paciente novo depois de a atendente confirmar ---------- */
  async function abrirPrimeiraConsulta() {
    let cfg, papel = '';
    try { [cfg, papel] = await Promise.all([rpc('primeira_consulta_config_ler', {}), rpc('papel_atual', {}).catch(() => '')]); }
    catch (e) { toast(msgErro(e), 'ruim'); return; }
    const admin = String(papel || '') === 'admin';
    let medicas = (cfg.medicas || []).slice();
    // Limite de primeiras consultas por DIA ou por TURNO (manhã/tarde), por médica (vazio = sem limite). No banco: N = por dia; {max: N, por: 'turno'} = por turno. Só aparece se o banco já tem o SQL do limite (o ler devolve `limites`).
    const temLimite = cfg.limites && typeof cfg.limites === 'object';
    const limites = {}, porTurno = {};   // limites[nome] = máximo; porTurno[nome] = true quando o limite vale por turno
    if (temLimite) for (const [k, v] of Object.entries(cfg.limites)) { const obj = v && typeof v === 'object', max = obj ? Number(v.max) : Number(v); if (max >= 1) { limites[k.toLowerCase()] = max; porTurno[k.toLowerCase()] = obj && v.por === 'turno'; } }
    const chkLigado = h('input', { type: 'checkbox' }); chkLigado.checked = cfg.ligado === true; chkLigado.disabled = !admin;
    const inDias = h('input', { type: 'number', min: '1', max: '3650', value: String(cfg.dias || 90), style: 'width:80px', disabled: !admin });
    const inNome = h('input', { type: 'text', placeholder: 'Nome da médica, como no Klingo', maxlength: '120', style: 'flex:1;min-width:0', disabled: !admin });
    const ul = h('ul', { style: 'list-style:none;margin:8px 0;padding:0' });
    const desenhar = () => {
      ul.replaceChildren(...(medicas.length ? medicas.map((n, i) => h('li', { style: 'display:flex;gap:8px;align-items:center;padding:4px 0;border-bottom:1px solid #e5e7eb' }, h('span', { style: 'flex:1' }, n),
        temLimite ? h('span', { class: 'mudo peq', style: 'display:flex;gap:4px;align-items:center;white-space:nowrap' }, 'Máx. 1ª vez',
          h('input', { type: 'number', min: '1', max: '999', step: '1', placeholder: 'sem limite', 'aria-label': 'Máximo de primeiras consultas com ' + n, 'data-limite': n, style: 'width:78px', disabled: !admin, value: limites[n.toLowerCase()] ? String(limites[n.toLowerCase()]) : '',
            oninput: (e) => { const v = parseInt(e.target.value, 10); const k = n.toLowerCase(); if (v >= 1) limites[k] = Math.min(v, 999); else delete limites[k]; } }),
          h('select', { 'aria-label': 'Limite por dia ou por turno com ' + n, 'data-por': n, disabled: !admin, style: 'padding:6px 4px',
            onchange: (e) => { porTurno[n.toLowerCase()] = e.target.value === 'turno'; } },
            h('option', { value: 'dia', selected: !porTurno[n.toLowerCase()] }, 'por dia'),
            h('option', { value: 'turno', selected: !!porTurno[n.toLowerCase()] }, 'por turno'))) : null,
        admin ? h('button', { class: 'bt sec', type: 'button', onclick: () => { medicas.splice(i, 1); desenhar(); } }, 'Tirar') : null)) : [h('li', { class: 'mudo peq' }, 'Nenhuma médica na lista.')]));
    };
    const adicionar = () => { const n = inNome.value.replace(/[;\s]+/g, ' ').trim(); if (!n) return; if (!medicas.some((x) => x.toLowerCase() === n.toLowerCase())) medicas.push(n); inNome.value = ''; desenhar(); };
    inNome.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); adicionar(); } });
    desenhar();
    const salvar = h('button', { class: 'bt prim', type: 'button', onclick: async () => {
      adicionar(); const dias = parseInt(inDias.value, 10);
      if (!(dias >= 1 && dias <= 3650)) { toast('Informe os dias entre 1 e 3650.', 'ruim'); return; }
      salvar.disabled = true; salvar.textContent = 'Salvando…';
      try {
        await rpc('primeira_consulta_config_gravar', { p_ligado: chkLigado.checked, p_medicas: medicas, p_dias: dias });
        if (temLimite) { const out = {}; for (const n of medicas) { const k = n.toLowerCase(); if (limites[k] >= 1) out[n] = porTurno[k] ? { max: limites[k], por: 'turno' } : limites[k]; } await rpc('primeira_consulta_limites_gravar', { p_limites: out }); }   // só as médicas que continuam na lista
        fecharModal(); toast('Regra de primeira consulta salva. Vale na próxima marcação.', 'ok');
      }
      catch (e) { salvar.disabled = false; salvar.textContent = 'Salvar'; toast(e && e.code === '42501' ? 'Só administradores podem mudar isso.' : msgErro(e), 'ruim'); }
    } }, 'Salvar');
    abrirModal('Primeira consulta com médica específica', h('div', {},
      h('p', {}, 'Para as médicas desta lista, o paciente só marca sozinho se já foi ', h('b', {}, 'atendido por ela'), ' (consulta confirmada no relatório do Klingo) nos últimos dias abaixo. Vale para o próprio paciente ou para o filho que será atendido. Senão, o pedido vira ', h('b', {}, 'pré-marcação'), ' e a equipe confirma.'),
      h('label', { style: 'display:flex;gap:8px;align-items:center;margin:8px 0' }, chkLigado, 'Regra ligada (desligada: todos marcam normalmente)'),
      h('label', { style: 'display:flex;gap:8px;align-items:center;margin:8px 0' }, 'Olhar os últimos ', inDias, ' dias'),
      h('p', { style: 'margin:10px 0 0' }, h('b', {}, 'Médicas com esta regra')), ul,
      admin ? h('div', { style: 'display:flex;gap:8px' }, inNome, h('button', { class: 'bt sec', type: 'button', onclick: adicionar }, 'Adicionar')) : h('p', { class: 'mudo peq' }, 'Só administradores podem alterar. Você pode ver a lista.'),
      temLimite ? h('p', { class: 'mudo peq' }, h('b', {}, 'Máx. 1ª vez: '), 'quantas pessoas que nunca foram atendidas pela médica podem marcar pelo site ', h('b', {}, 'por dia'), ' (ex.: 2 no mesmo dia) ou ', h('b', {}, 'por turno'), ' (ex.: 2 de manhã e 2 à tarde; manhã é antes das 12h). Ao chegar no limite, aquele dia (ou aquele turno) some do calendário para quem é primeira vez com ela; cancelando, a vaga volta. Quem já foi atendido por ela não é limitado. Conta só o que foi marcado pelo site: o que a recepção marca direto no Klingo não entra na conta.') : null,
      h('p', { class: 'mudo peq' }, 'O histórico vem do relatório do Klingo, atualizado a cada 10 minutos. Quem a atendente liberou manualmente antes continua passando. Só vale para consulta.')),
      [h('button', { class: 'bt', type: 'button', onclick: fecharModal }, 'Fechar'), admin ? salvar : null].filter(Boolean));
  }

  /* ---------- cancelar no Klingo o que o paciente marcou de verdade ---------- */
  const MSG_KLINGO = { prazo_cancelamento: 'Não foi possível cancelar: o horário é muito próximo.', incerto: 'Não deu para confirmar o cancelamento. Confira no Klingo antes de tentar de novo.', sessao: 'Sua sessão expirou. Entre de novo.', sem_cpf: 'Falta o CPF no cadastro: cancele direto no Klingo.', voucher_nao_encontrado: 'Esta marcação não foi encontrada no Klingo. Confira lá.', indisponivel: 'O Klingo não respondeu agora. Tente de novo.', limite: 'O Klingo está muito ocupado. Tente de novo em instantes.', limite_servidor: 'Muitas tentativas. Aguarde um pouco.', desligado: 'A marcação direta está desligada no servidor.', nao_confere: 'O cadastro do paciente não confere no Klingo: cancele direto lá.', sem_cadastro_klingo: 'O paciente não foi achado no Klingo: cancele direto lá.' };
  async function chamarKlingo(corpo) {
    if (Date.now() > S.sessao.exp - 60e3) await renovar();
    const r = await http(`${SB}/functions/v1/pre-marcacao-klingo`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + S.sessao.access, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    let d = null; try { d = await r.json(); } catch { /* corpo vazio */ }
    return d || { ok: false, motivo: 'erro' };
  }
  function modalCancelarKlingo(r) {
    const ok = h('button', { class: 'bt perigo', type: 'button', onclick: async () => {
      ok.disabled = true; ok.textContent = 'Cancelando…';
      try {
        const d = await chamarKlingo({ acao: 'cancelar_equipe', protocolo: r.protocolo }); fecharModal();
        if (d.ok) { toast(d.ja_estava ? 'A marcação já não estava ativa no Klingo. Registro acertado.' : 'Cancelado no Klingo. O horário voltou para a agenda.', 'ok'); S.ag = null; await carregar(); }
        else toast(MSG_KLINGO[d.motivo] || 'Não foi possível cancelar agora. Tente de novo.', 'ruim');
      } catch (e) { fecharModal(); toast(e && e.status === 401 ? 'Sua sessão expirou. Entre de novo.' : 'Sem conexão com a internet. Tente de novo.', 'ruim'); }
    } }, 'Cancelar no Klingo');
    abrirModal('Cancelar a marcação no Klingo?', h('div', {}, h('p', {}, h('b', {}, nomePedido(r)), ' — ', consultaDe(r)), h('p', {}, textoAgendado(r)), h('p', { class: 'mudo peq' }, 'A vaga é cancelada DE VERDADE no Klingo e volta para a agenda. O paciente passa a ver o pedido como cancelado.')), [h('button', { class: 'bt', type: 'button', onclick: fecharModal }, 'Voltar'), ok]);
  }


  /* ---------- aba "Indicadores": painel único com números e gráficos calculados a partir dos pedidos (só leitura; nada é gravado) ---------- */
  const PERIODOS = [['hoje', 'Hoje'], ['ontem', 'Ontem'], ['fds', 'Fim de semana'], ['custom', 'Escolher datas']];   // fim de semana = sábado e domingo mais recentes; "Escolher datas" = início e fim digitados
  // Os indicadores olham só pedidos reais (tudo que não é de teste); não há mais filtro de origem na tela.
  const IND_MAX_DIAS = 179;   // o banco devolve até 180 dias: datas mais antigas que isso não têm dados
  const TIPOS = [['pre_marcacao', 'Pré-marcação', 'var(--s1)'], ['marcacao', 'Marcação direta', 'var(--s2)'], ['contato_whatsapp', 'Quer WhatsApp', 'var(--s3)']];
  const IND_LIMITE = 500;   // a função do banco devolve no máximo 500 pedidos
  const somaDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const mediana = (a) => { if (!a.length) return null; const o = a.slice().sort((x, y) => x - y), m = o.length >> 1; return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2; };
  const pct = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '—');
  const horaCheia = (ts) => Number(new Date(ts).toLocaleString('pt-BR', { hour: '2-digit', hour12: false, timeZone: 'America/Bahia' })) % 24;
  const diasDoPeriodo = (n, fim) => Array.from({ length: n }, (_, i) => somaDias(fim, i - n + 1));
  const entreDias = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
  function intervalo(per, hoje, de, ate) {
    let ini, fim, rotAnt = 'período anterior';
    if (per === 'hoje') { ini = fim = hoje; rotAnt = 'ontem'; }
    else if (per === 'ontem') { ini = fim = somaDias(hoje, -1); rotAnt = 'anteontem'; }
    else if (per === 'fds') { ini = somaDias(hoje, -((dowDe(hoje) + 1) % 7)); fim = somaDias(ini, 1) > hoje ? hoje : somaDias(ini, 1); rotAnt = 'fim de semana anterior'; }   // sábado mais recente até o domingo seguinte (ou até hoje, se o fim de semana ainda não acabou)
    else { const min = somaDias(hoje, -IND_MAX_DIAS); fim = ate && ate <= hoje ? ate : hoje; ini = de && de <= fim ? de : fim; if (ini < min) ini = min; if (fim < ini) fim = ini; }
    const n = entreDias(ini, fim) + 1, pIni = per === 'fds' ? somaDias(ini, -7) : somaDias(ini, -n), pFim = per === 'fds' ? somaDias(pIni, n - 1) : somaDias(ini, -1);
    return { n, ini, fim, pIni, pFim, rotAnt, parcial: n === 1 && fim === hoje };   // um único dia que ainda não acabou: só mostra o número anterior, sem seta
  }
  function diasParaBuscar(per, hoje, de, ate) {   // quantos dias pedir ao banco: o período, o anterior (para comparar) e pelo menos 30 (agenda e gráfico dos últimos dias)
    const v = intervalo(per, hoje, de, ate), preciso = entreDias(v.pIni, hoje) + 2;
    return { dias: Math.min(180, Math.max(30, preciso)), comparar: preciso <= 180 };
  }
  const chaveNome = (x) => semAcento(String(x)).toLowerCase().replace(/\s+/g, ' ').trim();   // "ALEXANDRE  Magno" e "Alexandre Magno" são a mesma coisa
  const nomeBonito = (x) => {   // TUDO MAIÚSCULO (ou tudo minúsculo) vira "Nome Próprio"; o que já está misturado fica como está
    const t = String(x || '').replace(/\s+/g, ' ').trim();
    return t !== t.toUpperCase() && t !== t.toLowerCase() ? t : t.toLowerCase().split(' ').map((w, i) => (i && /^(de|da|do|das|dos|e)$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
  };
  function contar(l, f) {
    const m = new Map();   // agrupa sem diferenciar maiúscula/minúscula, acento ou espaço sobrando
    for (const r of l) for (const k of [].concat(f(r))) if (k) { const c = chaveNome(k), e = m.get(c) || { rot: k, n: 0 }; e.n++; m.set(c, e); }
    return [...m.values()].map((e) => [e.rot, e.n]).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'pt-BR'));
  }
  // A 1ª consulta com as médicas da lista "primeira_consulta_medicas" ocupa DOIS horários seguidos e gera dois vouchers no Klingo (klingo.voucher e klingo.voucher2); o painel tem um pedido só.
  const vouchersDe = (r) => (r.klingo ? (r.klingo.voucher ? 1 : 0) + (r.klingo.voucher2 ? 1 : 0) : 0);
  const sabeVoucher2 = (r) => !!r.klingo && Object.prototype.hasOwnProperty.call(r.klingo, 'voucher2');   // banco antigo não manda o campo
  // Por que a pré-marcação não virou horário. O banco guarda o motivo como a mensagem escrita para o paciente (cada pedido tem um só);
  // aqui ele vira uma causa curta e diz quem precisa resolver: o paciente (completar o que falta) ou a equipe (regra da clínica).
  const CAUSAS = [
    ['primeira', 'Primeira consulta com médica da lista: a equipe agenda', 'Equipe', /primeira consulta|primeiro agendamento [eé] feito pela equipe/i],
    ['retorno', 'Retorno recente (já atendido há pouco tempo)', 'Equipe', /atendido nesta especialidade h[aá] pouco tempo/i],
    ['equipe', 'Consulta que só a equipe agenda', 'Equipe', /agendada apenas pela equipe|s[oó] a equipe agenda/i],
    ['convenio', 'Convênio sem plano no Klingo ou não liberado pelo site', 'Equipe', /sem plano cadastrado|n[aã]o est[aá] liberado para marca[cç][aã]o|plano e o produto informados/i],
    ['semhora', 'Sem horário livre (antecedência ou próximos 45 dias)', 'Equipe', /n[aã]o h[aá] hor[aá]rios? livres?|a menos de \d+ horas|n[aã]o podem ser marcados pelo site/i],
    ['cpf', 'Problema de CPF ou nascimento no cadastro', 'Paciente', /cpf/i],
    ['foto', 'Falta a foto da carteirinha', 'Paciente', /foto da carteirinha/i],
    ['produto', 'Falta o produto do plano', 'Paciente', /produto do plano/i]
  ], CAUSA_OUTRA = ['outro', 'Outro motivo ou sem motivo informado', '—'];
  const causaDe = (r) => { const achar = (t) => (t ? CAUSAS.find((c) => c[3].test(t)) : null); return achar(String(r.motivo || '')) || achar((r.pendencias || []).join('; ')) || CAUSA_OUTRA; };
  function causasDaPre(pre) {
    const m = new Map();
    for (const r of pre) {
      const c = causaDe(r), e = m.get(c[0]) || { rot: c[1], quem: c[2], total: 0, marcou: 0, vencido: 0, cancelado: 0, aberto: 0 };
      e.total++;
      if (r.situacao === 'marcado') e.marcou++; else if (r.situacao === 'vencido') e.vencido++; else if (r.situacao === 'cancelado') e.cancelado++; else e.aberto++;
      m.set(c[0], e);
    }
    return [...m.values()].sort((a, b) => b.total - b.marcou - (a.total - a.marcou) || b.total - a.total);
  }
  function metricas(l) {
    const pre = l.filter((r) => r.tipo === 'pre_marcacao'), equipe = l.filter((r) => r.tipo !== 'marcacao');
    const esperas = equipe.filter((r) => r.atendido_em).map((r) => Date.parse(r.atendido_em) - Date.parse(r.criado_em)).filter((x) => x >= 0);
    return {
      vouchers: l.filter((r) => r.tipo === 'marcacao' && r.situacao === 'marcado').reduce((n, r) => n + vouchersDe(r), 0), voucher2Ok: l.some(sabeVoucher2),
      total: l.length, pre: pre.length, diretas: l.filter((r) => r.tipo === 'marcacao' && r.situacao === 'marcado').length, whats: l.filter((r) => r.tipo === 'contato_whatsapp').length,
      // Pessoas e horários do cartão "Pessoas com horário marcado": uma marcação direta que a equipe também registrou no painel (tem agendado_em) é UMA pessoa, não duas.
      pessoas: l.filter((r) => r.situacao === 'marcado' && (r.tipo === 'marcacao' || agendadaEquipe(r))).length,
      horarios: (l.some(sabeVoucher2) ? l.filter((r) => r.tipo === 'marcacao' && r.situacao === 'marcado').reduce((n, r) => n + vouchersDe(r), 0) : l.filter((r) => r.tipo === 'marcacao' && r.situacao === 'marcado').length) + l.filter((r) => agendadaEquipe(r) && r.tipo !== 'marcacao').length,
      primeiras: l.filter((r) => r.tipo === 'marcacao' && r.situacao === 'marcado' && r.klingo && r.klingo.voucher2).length,
      agendadasEquipe: l.filter(agendadaEquipe).length, preMarcadas: pre.filter((r) => r.situacao === 'marcado').length, cancelados: l.filter((r) => r.situacao === 'cancelado').length, vencidos: l.filter((r) => r.situacao === 'vencido').length,
      zap: pre.some((r) => zapDe(r) !== undefined) ? { informou: pre.filter((r) => (zapDe(r) || {}).enviadoEm).length, abriu: pre.filter((r) => { const z = zapDe(r) || {}; return z.abertoEm && !z.enviadoEm; }).length, nada: pre.filter((r) => { const z = zapDe(r); return z && !z.abertoEm && !z.enviadoEm; }).length } : null,
      equipe: equipe.length, atendidos: equipe.filter((r) => r.atendido_em).length, esperaMediana: mediana(esperas), comEspera: esperas.length
    };
  }
  function calcIndicadores(linhas, per, origem, hoje, de, ate) {
    const todas = linhas || [], ok = (r) => r.origem !== 'teste';   // só pedidos reais (tudo que não é de teste)
    const base = todas.filter(ok), v = intervalo(per, hoje, de, ate), busca = diasParaBuscar(per, hoje, de, ate);
    const noIntervalo = (l, a, b) => l.filter((r) => { const d = diaDe(r.criado_em); return d >= a && d <= b; });
    const l = noIntervalo(base, v.ini, v.fim), m = metricas(l), ant = busca.comparar ? metricas(noIntervalo(base, v.pIni, v.pFim)) : null;
    // pedidos por dia (ou por semana): para períodos curtos (menos de 7 dias) mostra os 14 dias até a data final
    const nC = v.n < 7 ? 14 : v.n, dd = diasDoPeriodo(nC, v.fim), tam = nC <= 31 ? 1 : 7, buckets = [];
    for (let e = dd.length; e > 0; e -= tam) buckets.unshift({ dias: dd.slice(Math.max(0, e - tam), e), n: { pre_marcacao: 0, marcacao: 0, contato_whatsapp: 0 } });
    const idx = new Map(); buckets.forEach((b, i) => b.dias.forEach((d) => idx.set(d, i)));
    for (const r of noIntervalo(base, dd[0], v.fim)) { const b = buckets[idx.get(diaDe(r.criado_em))]; if (b) b.n[b.n[r.tipo] === undefined ? 'pre_marcacao' : r.tipo]++; }
    const horas = new Array(24).fill(0), semana = new Array(7).fill(0);
    for (const r of l) { horas[horaCheia(r.criado_em)]++; semana[dowDe(diaDe(r.criado_em))]++; }
    // consultas marcadas nos próximos 7 dias (pedidos reais, de qualquer data)
    const prox = diasDoPeriodo(7, somaDias(hoje, 6)).map((d) => ({ d, n: base.filter((r) => r.situacao === 'marcado' && r.horario_data === d).length }));
    const rotPer = { manha: 'Manhã', tarde: 'Tarde', noite: 'Noite' };
    return {
      iv: v, busca, m, ant, tam, buckets, nC, horas, semana, prox, truncado: todas.length >= IND_LIMITE,
      agora: { prox7: prox.reduce((a, x) => a + x.n, 0) },
      causas: causasDaPre(l.filter((r) => r.tipo === 'pre_marcacao')),
      porSituacao: contar(l, situacaoDetalhe), porConsulta: contar(l, (r) => r.consulta || 'Consulta (sem nome)'), porPagador: contar(l, (r) => r.pagador || 'Particular'),
      porMedico: contar(l, (r) => nomeBonito(r.medico)), porAtendente: contar(l, (r) => r.atendido_por_nome), porPendencia: contar(l, (r) => r.pendencias || []),
      porQuem: contar(l, (r) => (r.tipo_ident === 'filho' ? 'Filho(a) / dependente' : r.tipo_ident === 'proprio' ? 'A própria pessoa' : '')),
      porPeriodoPref: contar(l, (r) => rotPer[periodoPref(r.periodo)] || ''), porDiaPref: contar(l, (r) => (r.dias || []).map((x) => { const i = DOW_ASCII.indexOf(diaPref(x)); return i >= 0 ? DOW[i] : ''; }))
    };
  }
  async function carregarIndicadores(silencioso) {
    const I = S.ind; if (I.carregando || !S.sessao) return; I.carregando = true; I.erro = false;
    const per = I.per, chave = per + I.de + I.ate, { dias } = diasParaBuscar(per, hojeBahia(), I.de, I.ate);
    if (!silencioso && !I.linhas) desenharIndicadores();
    try {
      const l = await rpc('pre_marcacao_listar', { p: { dias } });
      if (!Array.isArray(l)) throw new Error('resposta');
      if (chave === I.per + I.de + I.ate) { I.linhas = l; I.em = Date.now(); }
    } catch (e) {
      if (e && e.code === '42501') { sair('Esta conta não tem acesso à equipe. Entre com outra conta.'); return; }
      if (e && e.status === 401) { sair('A sessão expirou. Entre de novo.'); return; }
      I.erro = msgErro(e); if (!silencioso) toast(I.erro, 'ruim');
    } finally { I.carregando = false; if (S.visao === 'indic') { desenharIndicadores(); if (chave !== I.per + I.de + I.ate) carregarIndicadores(true); } }
  }
  function desenharVisoes() {
    $('#paginaPedidos').hidden = S.visao !== 'pedidos'; $('#indicadores').hidden = S.visao !== 'indic';
    const bi = $('#btIndic'); bi.textContent = S.visao === 'indic' ? '📋 Pedidos' : '📊 Indicadores'; bi.setAttribute('aria-pressed', String(S.visao === 'indic'));
  }
  function irParaVisao(k, filtro) {
    if (filtro) S.filtro = filtro;
    if (S.visao === k) { if (filtro) desenharTudo(); return; } if (S.sel) fecharFicha();
    S.visao = k; desenharVisoes(); dicaViz.hidden = true; window.scrollTo(0, 0);
    if (k === 'indic') { desenharIndicadores(); carregarIndicadores(!!S.ind.linhas); } else desenharTudo();
  }
  /* dica ao passar o mouse (ou tocar) em uma barra: texto em data-dica */
  const dicaViz = h('div', { class: 'dica-viz', role: 'tooltip', hidden: true }); document.body.append(dicaViz);
  function mostrarDica(el) {
    dicaViz.textContent = el.dataset.dica; dicaViz.hidden = false;
    const a = el.getBoundingClientRect(), t = dicaViz.getBoundingClientRect();
    dicaViz.style.left = Math.max(8, Math.min(innerWidth - t.width - 8, a.left + a.width / 2 - t.width / 2)) + 'px';
    dicaViz.style.top = (a.top - t.height - 8 < 8 ? a.bottom + 8 : a.top - t.height - 8) + 'px';
  }
  $('#indicadores').addEventListener('pointerover', (e) => { const a = e.target.closest('[data-dica]'); if (a) mostrarDica(a); else dicaViz.hidden = true; });
  $('#indicadores').addEventListener('pointerleave', () => { dicaViz.hidden = true; });
  window.addEventListener('scroll', () => { dicaViz.hidden = true; }, { passive: true });

  const nf = (n) => String(n);
  function deltaTxt(atual, ant, o) {   // o: { boa: 'alta'|'baixa'|null, fmt, rot, parcial, pp }
    if (ant === null || ant === undefined || atual === null || atual === undefined) return null;
    const fmt = o.fmt || nf, base = `${o.rot}: ${fmt(ant)}`;
    if (o.parcial) return h('small', { class: 'delta' }, base);
    if (atual === ant) return h('small', { class: 'delta' }, `= ${base}`);
    const sobe = atual > ant, dif = o.pp ? `${Math.abs(Math.round(atual - ant))} pp` : ant ? Math.round((100 * Math.abs(atual - ant)) / ant) + '%' : 'novo';
    const tom = !o.boa ? '' : sobe === (o.boa === 'alta') ? ' bom' : ' ruim';
    return h('small', { class: 'delta' + tom }, `${sobe ? '▲' : '▼'} ${dif} · ${base}`);
  }
  const kpi = (rot, valor, dica, o) => h(o && o.onclick ? 'button' : 'div', { class: 'kpi' + (o && o.tom ? ' ' + o.tom : '') + (o && o.heroi ? ' heroi' : ''), type: o && o.onclick ? 'button' : null, onclick: o && o.onclick }, h('b', {}, valor), h('span', {}, rot), dica ? h('small', {}, dica) : null, o && o.delta);
  function tabelaDet(cab, linhas) {
    return h('details', { class: 'tab-det' }, h('summary', {}, 'Ver em tabela'), h('div', { class: 'tab-rolagem' }, h('table', {}, h('thead', {}, h('tr', {}, cab.map((c) => h('th', {}, c)))), h('tbody', {}, linhas.map((r) => h('tr', {}, r.map((c) => h('td', {}, String(c)))))))));
  }
  function ranking(titulo, itens, vazio, larg) {
    const topo = itens.slice(0, 8), max = topo.length ? topo[0][1] : 1, soma = itens.reduce((a, [, n]) => a + n, 0);
    return h('section', { class: 'bloco ' + (larg || 'w4') }, h('h3', {}, titulo),
      topo.length ? h('ul', { class: 'rank' }, topo.map(([rot, n]) => h('li', { 'data-dica': `${rot}\n${n} (${pct(n, soma)})` }, h('span', { class: 'rank-rot' }, rot), h('span', { class: 'rank-n' }, `${n} · ${pct(n, soma)}`), h('span', { class: 'rank-barra', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(3, Math.round((100 * n) / max))}%` })))))
        : h('p', { class: 'mudo peq' }, vazio || 'Sem dados neste período.'),
      itens.length > topo.length ? h('p', { class: 'mudo peq' }, `Mostrando os ${topo.length} primeiros de ${itens.length}.`) : null);
  }
  /* colunas de uma série (uma cor) ou empilhada por tipo */
  function colunas(itens, max, empilhado) {   // itens: [{ rot, n: número | {tipo: n}, dica }]
    const tot = (n) => (typeof n === 'number' ? n : n.pre_marcacao + n.marcacao + n.contato_whatsapp);
    return itens.map((it) => h('div', { class: 'col', 'data-dica': it.dica },
      h('div', { class: 'pilha', style: `height:${(100 * tot(it.n)) / max}%` }, empilhado ? TIPOS.map(([k, , cor]) => (it.n[k] ? h('i', { style: `flex:${it.n[k]};background:${cor}` }) : null)) : (it.n ? h('i', { style: 'flex:1;background:var(--s1)' }) : null))));
  }
  const dm = (iso) => iso.slice(8) + '/' + iso.slice(5, 7);
  function graficoDias(c) {
    const tot = (b) => b.n.marcacao + b.n.pre_marcacao + b.n.contato_whatsapp, max = Math.max(1, ...c.buckets.map(tot));
    const rot = (b) => (c.tam === 1 ? dm(b.dias[0]) : `sem. de ${dm(b.dias[0])}`);
    const itens = c.buckets.map((b) => ({ rot: rot(b), n: b.n, dica: `${c.tam === 1 ? dataLonga(b.dias[0]) : rot(b)}\n` + tot(b) + ' pedido(s)' + TIPOS.filter(([k]) => b.n[k]).map(([k, t]) => `\n${t}: ${b.n[k]}`).join('') }));
    return h('section', { class: 'bloco w8' }, h('h3', {}, c.tam === 1 ? `Pedidos por dia · ${c.nC} dias até ${dm(c.iv.fim)}` : 'Pedidos por semana'),
      h('div', { class: 'grafico', role: 'img', 'aria-label': `Pedidos por ${c.tam === 1 ? 'dia' : 'semana'}: no máximo ${max}` }, colunas(itens, max, true)),
      h('div', { class: 'eixo' }, h('span', {}, itens[0].rot), h('span', {}, `máx. ${max}`), h('span', {}, itens[itens.length - 1].rot)),
      h('div', { class: 'legenda' }, TIPOS.map(([, t, cor]) => h('span', {}, h('i', { style: `background:${cor}` }), t))),
      tabelaDet(['Período', ...TIPOS.map(([, t]) => t), 'Total'], c.buckets.map((b) => [rot(b), ...TIPOS.map(([k]) => b.n[k]), tot(b)])));
  }
  function graficoHoras(c) {
    const max = Math.max(1, ...c.horas), pico = c.horas.indexOf(Math.max(...c.horas)), total = c.horas.reduce((a, b) => a + b, 0);
    return h('section', { class: 'bloco w4' }, h('h3', {}, 'Que horas os pedidos chegam'),
      h('div', { class: 'grafico', role: 'img', 'aria-label': total ? `Mais pedidos por volta das ${pico} h` : 'Sem pedidos' }, colunas(c.horas.map((n, i) => ({ n, dica: `${String(i).padStart(2, '0')} h\n${n} pedido(s)` })), max)),
      h('div', { class: 'eixo' }, h('span', {}, '0 h'), h('span', {}, total ? `pico: ${String(pico).padStart(2, '0')} h (${c.horas[pico]})` : ''), h('span', {}, '23 h')),
      tabelaDet(['Hora', 'Pedidos'], c.horas.map((n, i) => [`${String(i).padStart(2, '0')} h`, n]).filter((x) => x[1])));
  }
  function graficoSemana(c) {
    const max = Math.max(1, ...c.semana);
    return h('section', { class: 'bloco w4' }, h('h3', {}, 'Pedidos por dia da semana'),
      h('div', { class: 'grafico', role: 'img', 'aria-label': 'Pedidos por dia da semana' }, colunas(c.semana.map((n, i) => ({ n, dica: `${DOW[i]}\n${n} pedido(s)` })), max)),
      h('div', { class: 'eixo rotulos' }, DOW.map((d) => h('span', {}, d))), tabelaDet(['Dia', 'Pedidos'], c.semana.map((n, i) => [DOW[i], n])));
  }
  function graficoAgenda(c) {
    const max = Math.max(1, ...c.prox.map((x) => x.n));
    return h('section', { class: 'bloco w4' }, h('h3', {}, 'Consultas marcadas · próximos 7 dias'),
      h('div', { class: 'grafico', role: 'img', 'aria-label': `${c.agora.prox7} consulta(s) marcada(s) nos próximos 7 dias` }, colunas(c.prox.map((x) => ({ n: x.n, dica: `${dataLonga(x.d)}\n${x.n} consulta(s)` })), max)),
      h('div', { class: 'eixo rotulos' }, c.prox.map((x) => h('span', {}, dm(x.d)))), tabelaDet(['Dia', 'Consultas'], c.prox.map((x) => [dataLonga(x.d), x.n])));
  }
  function blocoCausas(c) {
    const l = c.causas, pre = c.m.pre, marcou = c.m.preMarcadas, nao = pre - marcou, pl = (n, s, p) => n + ' ' + (n === 1 ? s : p);
    const de = (q) => l.filter((e) => e.quem === q).reduce((n, e) => n + e.total - e.marcou, 0), pac = de('Paciente'), eq = de('Equipe'), outros = nao - pac - eq;
    return h('section', { class: 'bloco w12' }, h('h3', {}, 'Por que a pré-marcação não virou horário'),
      !pre ? h('p', { class: 'mudo peq' }, 'Nenhuma pré-marcação neste período.') : [
        h('p', { class: 'resumo-causas' }, `De ${pl(pre, 'pré-marcação', 'pré-marcações')}, ${marcou} ${marcou === 1 ? 'virou horário' : 'viraram horário'} (${pct(marcou, pre)}) e ${nao} ainda não. `,
          nao ? `Dos que não viraram: ${pac} dependiam do paciente completar o que falta e ${eq} dependiam da equipe${outros ? `; ${outros} sem motivo claro` : ''}.` : ''),
        h('div', { class: 'tab-rolagem causas' }, h('table', { class: 'tab-causas' },
          h('thead', {}, h('tr', {}, ['Motivo', 'Quem resolve', 'Pedidos', 'Viraram horário', 'Não viraram', 'Como terminaram os que não viraram'].map((x) => h('th', {}, x)))),
          h('tbody', {}, l.map((e) => {
            const fim = [e.vencido ? pl(e.vencido, 'vencido', 'vencidos') : '', e.cancelado ? pl(e.cancelado, 'cancelado', 'cancelados') : '', e.aberto ? pl(e.aberto, 'aberto', 'abertos') : ''].filter(Boolean).join(' · ');
            return h('tr', {}, h('td', {}, e.rot), h('td', {}, e.quem), h('td', {}, String(e.total)), h('td', {}, `${e.marcou} (${pct(e.marcou, e.total)})`), h('td', {}, String(e.total - e.marcou)), h('td', {}, fim || '—'));
          })))),
        h('p', { class: 'mudo peq' }, 'Cada pedido conta uma vez, pelo motivo principal que o sistema guardou. "Abertos" ainda estão dentro do prazo ou aguardando a equipe.')]);
  }
  function desenharIndicadores() {
    const caixa = $('#indicadores'), I = S.ind;
    const opc = (lista, atual, onch, rot) => h('div', { class: 'chips', role: 'group', 'aria-label': rot }, lista.map(([v, t]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(atual === v), onclick: () => onch(v) }, t)));
    const hoje = hojeBahia(), recarregar = () => { I.linhas = null; desenharIndicadores(); carregarIndicadores(false); };
    const escolher = (v) => { if (I.per === v) return; I.per = v; if (v === 'custom' && !I.de) { I.de = somaDias(hoje, -6); I.ate = hoje; } recarregar(); };
    const campo = (rot, id, valor, aoMudar) => h('label', { class: 'indic-data' }, rot, h('input', { type: 'date', id, value: valor, min: somaDias(hoje, -IND_MAX_DIAS), max: hoje, onchange: (e) => { if (e.target.value) aoMudar(e.target.value); } }));
    const mudouData = (campoMudado, v) => { I[campoMudado] = v; if (I.de > I.ate) { if (campoMudado === 'de') I.ate = v; else I.de = v; } recarregar(); };   // início depois do fim: o outro lado acompanha
    const barra = h('div', { class: 'indic-barra' },
      h('div', {}, h('b', { class: 'peq mudo' }, 'Período'), opc(PERIODOS, I.per, escolher, 'Período')),
      I.per === 'custom' ? h('div', { class: 'indic-datas' }, campo('De', 'indDe', I.de, (v) => mudouData('de', v)), campo('até', 'indAte', I.ate, (v) => mudouData('ate', v))) : null);
    const partes = [barra];
    if (I.erro) partes.push(h('p', { class: 'aviso' }, I.linhas ? `Sem atualizar. ${I.erro}` : I.erro));
    if (!I.linhas) { partes.push(h('p', { class: 'vazio' }, I.erro ? 'Não foi possível carregar os indicadores.' : 'Carregando os indicadores…')); caixa.replaceChildren(...partes); return; }
    let c; try { c = calcIndicadores(I.linhas, I.per, I.origem, hojeBahia(), I.de, I.ate); } catch (e) { console.error(e); partes.push(h('p', { class: 'aviso' }, 'Não foi possível montar os indicadores com estes dados. Tente "Atualizar"; se continuar, avise quem cuida do painel.')); caixa.replaceChildren(...partes); return; }
    const m = c.m, a = c.ant, v = c.iv;
    const d = (atual, ant, o) => deltaTxt(atual, ant, Object.assign({ rot: v.rotAnt, parcial: v.parcial }, o));
    const conv = m.pre ? (100 * m.preMarcadas) / m.pre : null, convAnt = a && a.pre ? (100 * a.preMarcadas) / a.pre : null;
    if (!m.total && !(a && a.total)) { partes.push(h('p', { class: 'vazio' }, 'Nenhum pedido neste período.')); }
    else partes.push(h('section', { class: 'w12' }, h('div', { class: 'kpis grande' },
      kpi('Pedidos recebidos', m.total, `${m.pre} pré-marcação(ões) · ${m.diretas} marcação(ões) direta(s) · ${m.whats} de WhatsApp`, { heroi: true, delta: d(m.total, a && a.total, { boa: null }) }),
      kpi('Pessoas com horário marcado', m.pessoas, `${m.horarios} horários ocupados na agenda` + (m.voucher2Ok ? ` · ${m.primeiras} de 1ª consulta (ocupa 2 horários)` : ''), { tom: 'ok', delta: d(m.pessoas, a && a.pessoas, { boa: 'alta' }) }),
      kpi('Marcadas pelo paciente', m.diretas, 'Direto pelo site' + (m.voucher2Ok ? ` · ${m.vouchers} horários` : ''), { tom: 'ok', delta: d(m.diretas, a && a.diretas, { boa: 'alta' }) }),
      kpi('Agendadas pela equipe', m.agendadasEquipe, 'Registradas no painel · 1 horário cada', { tom: 'ok', delta: d(m.agendadasEquipe, a && a.agendadasEquipe, { boa: 'alta' }) }),
      kpi('Pré-marcações que viraram horário', conv === null ? '—' : Math.round(conv) + '%', `${m.preMarcadas} de ${m.pre}`, { delta: conv === null ? null : d(Math.round(conv), convAnt === null ? null : Math.round(convAnt), { boa: 'alta', pp: true, fmt: (x) => x + '%' }) }))));
    partes.push(h('div', { class: 'causas-caixa w12' }, blocoCausas(c)));   // logo abaixo dos cartões; separado para os gráficos seguirem como estavam
    partes.push(h('div', { class: 'dash w12' }, graficoDias(c), graficoAgenda(c), graficoHoras(c), graficoSemana(c),
      ranking('Situação dos pedidos', c.porSituacao), ranking('Tipos de consulta mais pedidos', c.porConsulta), ranking('Convênio / forma de pagamento', c.porPagador),
      ranking('Médicas(os) mais procurados', c.porMedico, 'Nenhum pedido com médico(a) escolhido(a).'), ranking('Atendimentos por pessoa da equipe', c.porAtendente, 'Nenhum pedido atendido ainda.'), ranking('Quem será atendido', c.porQuem),
      ranking('Período preferido', c.porPeriodoPref, 'Ninguém indicou preferência.'), ranking('Dia da semana preferido', c.porDiaPref, 'Ninguém indicou preferência.'), ranking('Pendências mais comuns', c.porPendencia, 'Nenhuma pendência no período.')));
    partes.push(h('p', { class: 'mudo peq' }, `Dados dos pedidos de ${v.n === 1 ? dataLonga(v.ini) : dataLonga(v.ini) + ' a ' + dataLonga(v.fim)}${I.em ? ' · atualizado às ' + horaDe(I.em) : ''}. As setas comparam com ${v.rotAnt}${a ? '' : ' (indisponível: passa de 180 dias)'}; O gráfico de consultas dos próximos 7 dias olha todos os pedidos reais, de qualquer data. ` + (c.truncado ? `Atenção: o painel recebe no máximo ${IND_LIMITE} pedidos por vez, então os números podem estar incompletos. ` : '')));
    caixa.replaceChildren(...partes);
  }

  /* ---------- inicialização ---------- */
  function mostrarApp() {
    $('#telaLogin').hidden = true; $('#app').hidden = false; 
    S.visao = 'pedidos'; desenharVisoes(); carregar();
  }
  $('#formLogin').addEventListener('submit', async (e) => {
    e.preventDefault(); const b = $('#lgEntrar'), er = $('#lgErro'); er.hidden = true; $('#lgInfo').hidden = true; b.disabled = true; b.textContent = 'Entrando…';
    try { await entrar($('#lgEmail').value.trim(), $('#lgSenha').value); mostrarApp(); }
    catch (x) { er.hidden = false; er.textContent = x.status === 429 ? 'Muitas tentativas. Espere um pouco e tente de novo.' : x.status === 0 ? 'Sem conexão com a internet.' : 'E-mail ou senha incorretos.'; }
    finally { b.disabled = false; b.textContent = 'Entrar'; $('#lgSenha').value = ''; }
  });
  $('#btSair').addEventListener('click', () => sair(''));
  $('#btConfig').addEventListener('click', abrirConfiguracoes);
  $('#btPrimeira').addEventListener('click', abrirPrimeiraConsulta);
  $('#btIndic').addEventListener('click', () => irParaVisao(S.visao === 'indic' ? 'pedidos' : 'indic'));
  $('#btAtualizar').addEventListener('click', () => { carregar(); if (S.visao === 'indic') carregarIndicadores(false); });
  $('#fundoFicha').addEventListener('click', fecharFicha);
  $('#busca').addEventListener('input', (e) => { S.busca = e.target.value; desenharLista(); });
  $('#chkSom').checked = lerLS(K_SOM) === true;
  $('#chkSom').addEventListener('change', (e) => { gravarLS(K_SOM, e.target.checked); if (e.target.checked) beep(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!$('#modal').hidden) fecharModal(); else if (S.sel) fecharFicha(); } });
  $('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) fecharModal(); });
  // Login que fica: outra aba renovou ou saiu -> esta acompanha. E pede ao navegador para não apagar o armazenamento do painel.
  window.addEventListener('storage', (e) => {
    if (e.key !== K_SESSAO) return;
    const n = lerLS(K_SESSAO);
    if (n && n.access) S.sessao = n; else if (S.sessao) sair('');
  });
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch { /* sem suporte: segue */ }
  const recarregarTudo = () => { if (!S.sessao) return; carregar(true); if (S.visao === 'indic') carregarIndicadores(true); };   // voltar para a aba ou a internet voltar: atualiza a lista E os indicadores já
  document.addEventListener('visibilitychange', () => { if (!document.hidden) recarregarTudo(); });
  window.addEventListener('online', recarregarTudo);
  setInterval(() => {
    if (!S.sessao) return;
    if (!document.hidden) { carregar(true); if (S.visao === 'indic' && Date.now() - S.ind.em > 60e3) carregarIndicadores(true); }
  }, POLL_MS);
  const frag = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (frag.get('type') === 'recovery' && frag.get('access_token')) {   // veio do link do e-mail: pede a senha nova (o token sai da barra de endereço na hora)
    recup = frag.get('access_token'); history.replaceState(null, '', location.pathname + location.search);
    S.sessao = null; gravarLS(K_SESSAO, null); $('#telaLogin').hidden = false; modoLogin('nova');
  } else if (frag.get('error')) {
    history.replaceState(null, '', location.pathname + location.search);
    mostrarLogin(frag.get('error_code') === 'otp_expired' ? 'O link venceu ou já foi usado. Peça outro em "Esqueci a senha".' : 'Não foi possível validar o link. Peça outro em "Esqueci a senha".');
  } else if (S.sessao) { mostrarApp(); } else mostrarLogin('');
  lerModo();
})();
