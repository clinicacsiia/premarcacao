const { JSDOM } = require('jsdom'), fs = require('fs'), assert = require('node:assert/strict');
const HTML = fs.readFileSync(__dirname + '/../acesso/index.html', 'utf8');
const SCRIPT = [...HTML.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).sort((a, b) => b.length - a.length)[0];
const BODY = HTML.replace(/<script[\s\S]*?<\/script>/g, '');
const CPF1 = '52998224725', CPF2 = '11144477735';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function pagina(resposta) {
  const dom = new JSDOM(BODY, { runScripts: 'dangerously', url: 'https://clinicacsiia.github.io/premarcacao/acesso/' }), w = dom.window, chamadas = [];
  w.fetch = async (url, init) => { const nome = String(url).split('/').pop(), corpo = init && init.body ? JSON.parse(init.body) : null; chamadas.push([nome, corpo]); const r = typeof resposta === 'function' ? resposta(nome, corpo) : (resposta || {}); return { ok: true, json: async () => r }; };
  w.AbortController = AbortController; w.scrollTo = () => {}; const el = w.document.createElement('script'); el.textContent = SCRIPT; w.document.body.appendChild(el); await espera(80);
  return { w, chamadas, ev: (c) => w.eval(c), texto: () => w.document.getElementById('app').textContent.replace(/\s+/g, ' '), clicar: (sel) => w.document.querySelector(sel).click() };
}
const montar = (p) => p.ev(`S.view='c3c';S.falta=[];S.d={filhos:[{nome:'Ana Souza',nascimento:'2020-01-01'},{nome:'Bruno Souza',nascimento:'2022-02-02'}],cpf:'${CPF1}',confiavel:null};S.dx={eu:{},f:[]};render()`);
let n = 0; const t = async (nome, f) => { try { await f(); n++; console.log('ok  -', nome); } catch (e) { console.log('FALHOU -', nome, '\n  ', e.stack.split('\n').slice(0, 3).join('\n')); process.exitCode = 1; } };
(async () => {
  await t('passo novo: pede sexo e mãe de cada pessoa, CPF opcional dos filhos e avisa que sem CPF vira pré-marcação', async () => {
    const p = await pagina(); montar(p); const x = p.texto();
    assert.match(x, /Seu cadastro na clínica/); assert.match(x, /Sexo/); assert.match(x, /Nome da mãe/); assert.match(x, /Ana Souza/); assert.match(x, /Bruno Souza/);
    assert.match(x, /fica como pré-marcação/); assert.match(x, /Cada pessoa precisa do próprio CPF/); assert.equal(p.w.document.querySelectorAll('input[data-fcp]').length, 2);
    assert.ok(!/se a criança não tiver, o do responsável/i.test(x), 'não sugere mais o CPF do responsável');
  });
  await t('CPF do filho igual ao do responsável: recusa e explica', async () => {
    const p = await pagina(); montar(p); p.w.document.querySelector('input[data-fcp="0"]').value = CPF1; p.clicar('[data-act="c3c"]');
    assert.match(p.texto(), /Este CPF já é de você/); assert.equal(p.ev('S.view'), 'c3c');
  });
  await t('dois irmãos com o mesmo CPF: recusa', async () => {
    const p = await pagina(); montar(p); p.w.document.querySelector('input[data-fcp="0"]').value = CPF2; p.w.document.querySelector('input[data-fcp="1"]').value = CPF2; p.clicar('[data-act="c3c"]');
    assert.match(p.texto(), /Este CPF já é de Ana/); assert.equal(p.ev('S.view'), 'c3c');
  });
  await t('CPF do filho inválido: recusa', async () => {
    const p = await pagina(); montar(p); p.w.document.querySelector('input[data-fcp="1"]').value = '12345678900'; p.clicar('[data-act="c3c"]');
    assert.match(p.texto(), /O CPF de Bruno não confere/);
  });
  await t('tudo em branco continua (pular é permitido) e vai ao número de confiança', async () => {
    const p = await pagina(); montar(p); p.clicar('[data-act="c3c"]'); assert.equal(p.ev('S.view'), 'c4');
  });
  await t('mãe sem sexo: pede o sexo; mãe curta: recusa', async () => {
    const p = await pagina(); montar(p); p.w.document.querySelector('input[data-mae="eu"]').value = 'Maria Souza'; p.clicar('[data-act="c3c"]'); assert.match(p.texto(), /Escolha o sexo de você/);
    p.clicar('[data-act="sx"][data-pk="eu"][data-v="F"]'); assert.equal(p.w.document.querySelector('input[data-mae="eu"]').value, 'Maria Souza', 'o que foi digitado não se perde ao escolher o sexo');
    p.w.document.querySelector('input[data-mae="eu"]').value = 'Al'; p.clicar('[data-act="c3c"]'); assert.match(p.texto(), /Confira o nome da mãe/);
  });
  await t('com tudo preenchido: segue, guardando CPF do filho (só números) e sexo/mãe à parte do cadastro', async () => {
    const p = await pagina(); montar(p);
    p.clicar('[data-act="sx"][data-pk="0"][data-v="M"]'); p.w.document.querySelector('input[data-mae="0"]').value = 'Maria Souza'; p.w.document.querySelector('input[data-fcp="0"]').value = '111.444.777-35'; p.clicar('[data-act="c3c"]');
    assert.equal(p.ev('S.view'), 'c4'); assert.equal(p.ev('S.d.filhos[0].cpf'), CPF2); assert.equal(p.ev('JSON.stringify(S.d.filhos[0])').includes('sexo'), false, 'sexo/mãe não entram no pacote do cadastro');
    assert.equal(p.ev('S.dx.f[0].sexo'), 'M'); assert.equal(p.ev('S.dx.f[0].mae'), 'Maria Souza');
  });
  await t('depois de criar a conta: guarda sexo e mãe de quem foi informado (filho achado por nome + nascimento)', async () => {
    const p = await pagina({ ok: true }); p.ev(`S.dev='tok';S.perfil={nome:'Eu Mesmo',filhos:[{id:'f-1',nome:'Ana Souza',nascimento:'2020-01-01'},{id:'f-2',nome:'Bruno Souza',nascimento:'2022-02-02'}]}`);
    await p.w.eval(`salvarDadosPosCadastro({eu:{sexo:'F',mae:'Maria'},f:[{sexo:'M',mae:'Clara'},{}]},[{nome:'Ana Souza',nascimento:'2020-01-01'},{nome:'Bruno Souza',nascimento:'2022-02-02'}])`);
    const sv = p.chamadas.filter((c) => c[0] === 'app_pessoa_dados_salvar').map((c) => c[1]);
    assert.deepEqual(sv.map((x) => [x.p_pessoa, x.p_sexo, x.p_mae]), [['eu', 'F', 'Maria'], ['f-1', 'M', 'Clara']]); assert.ok(sv.every((x) => x.p_token === 'tok'));
  });
  await t('o passo novo entra no fluxo: depois dos filhos (ou do CPF) vem "Seu cadastro na clínica", antes do número de confiança', async () => {
    const p = await pagina(); p.ev(`S.porta=null;S.d={filhos:[],telefone:'71999990000',nome:'Eu Mesmo',nascimento:'1990-05-05',confiavel:null}`);
    await p.w.eval('depoisFilhos()'); assert.equal(p.ev('S.view'), 'c3c');
    p.ev(`S.view='c3';S.porta={obrigatorio:true}`); const p2 = await pagina((nome) => (nome === 'app_pre_cadastro' ? { ok: true, situacao: 'novo', falta: [{ pessoa: 'eu' }] } : {})); p2.ev(`S.porta={obrigatorio:true};S.d={filhos:[],telefone:'71999990000',nome:'Eu Mesmo',nascimento:'1990-05-05',confiavel:null}`);
    await p2.w.eval('depoisFilhos()'); assert.equal(p2.ev('S.view'), 'c3b');
  });
  await t('?ir=dados: depois do PIN abre Meus dados (usado pelo "atualizar o cadastro" da marcação)', async () => {
    const dom = new JSDOM(BODY, { runScripts: 'dangerously', url: 'https://clinicacsiia.github.io/premarcacao/acesso/?ir=dados' }), w = dom.window;
    w.fetch = async () => ({ ok: true, json: async () => ({}) }); w.AbortController = AbortController; w.scrollTo = () => {}; const el = w.document.createElement('script'); el.textContent = SCRIPT; w.document.body.appendChild(el); await espera(80);
    w.eval(`S.dev='tok';S.unlocked=true;S.perfil={nome:'Eu',nascimento:'1990-01-01',telefone:'71999990000',cpf_salvo:true,cpf_mascara:'x',filhos:[],confiaveis:[],marcacoes:[],confiam_em_mim:[]};S.pend=[];S.evento=null;S.soHome=false`);
    await w.eval('concluirEntrada()'); assert.equal(w.eval('S.view'), 'dados');
  });
  const perfil = (extra = {}, filho = {}) => ({ nome: 'Eu Mesmo', nascimento: '1990-05-05', telefone: '71999990000', email: null, cpf_salvo: true, cpf_mascara: '***.***.***-25', sexo: null, mae: null, cpf_repetido_com: null, filhos: [{ id: 'f-1', nome: 'Ana Souza', nascimento: '2020-01-01', cpf_salvo: true, cpf_mascara: '***.***.***-25', sexo: null, mae: null, cpf_repetido_com: null, ...filho }], confiaveis: [], marcacoes: [], confiam_em_mim: [], ...extra });
  await t('Meus dados: avisa CPF repetido (com quem), CPF ausente da criança e dados da clínica não informados', async () => {
    const p = await pagina(); p.ev(`S.dev='tok';S.unlocked=true;S.perfil=${JSON.stringify(perfil({ cpf_repetido_com: 'Ana' }, { cpf_repetido_com: 'Eu' }))};S.pend=[];S.view='dados';render()`); const x = p.texto();
    assert.match(x, /Este CPF também está cadastrado para Ana/); assert.match(x, /Este CPF também está cadastrado para Eu/); assert.match(x, /Cadastro na clínica/); assert.match(x, /Sexo: não informado · Mãe: não informada/);
    p.ev(`S.perfil=${JSON.stringify(perfil({}, { cpf_salvo: false, cpf_mascara: null }))};render()`); assert.match(p.texto(), /Sem o CPF, a marcação fica como pré-marcação/);
  });
  await t('Meus dados: folha de sexo e mãe salva pelo servidor e mostra erro dele', async () => {
    const p = await pagina((nome) => (nome === 'app_pessoa_dados_salvar' ? { ok: true, perfil: perfil({ sexo: 'F', mae: 'Maria' }) } : {}));
    p.ev(`S.dev='tok';S.unlocked=true;S.perfil=${JSON.stringify(perfil())};S.pend=[];S.view='dados';render()`);
    p.w.document.querySelector('[data-act="sheet"][data-t="dados"][data-p="eu"]').click(); assert.match(p.texto(), /Cadastro na clínica/);
    p.clicar('[data-act="sdados"]'); assert.match(p.texto(), /Escolha o sexo/);
    p.clicar('[data-act="sxs"][data-v="F"]'); p.w.document.getElementById('maen').value = 'Maria'; p.clicar('[data-act="sdados"]'); await espera(80);
    const c = p.chamadas.find((x) => x[0] === 'app_pessoa_dados_salvar')[1]; assert.deepEqual({ ...c }, { p_token: 'tok', p_pessoa: 'eu', p_sexo: 'F', p_mae: 'Maria' });
    assert.match(p.texto(), /Sexo: feminino · Mãe: Maria/);
  });
  await t('folha do CPF: texto novo, sem sugerir o CPF do responsável; servidor recusa CPF repetido e a mensagem aparece', async () => {
    const p = await pagina((nome) => (nome === 'app_pessoa_cpf_salvar' ? { ok: false, erro: 'cpf_repetido', mensagem: 'Este CPF já está cadastrado para Eu. Cada pessoa precisa do próprio CPF.' } : {}));
    p.ev(`S.dev='tok';S.unlocked=true;S.perfil=${JSON.stringify(perfil({}, { cpf_salvo: false }))};S.pend=[];S.view='dados';render()`);
    p.w.document.querySelector('[data-act="sheet"][data-t="cpf"][data-p="f-1"]').click(); const x = p.texto();
    assert.match(x, /Cada pessoa precisa do próprio CPF/); assert.ok(!/ou do responsável, se ela não tiver/.test(x));
    p.w.document.getElementById('cpfn').value = CPF1; p.clicar('[data-act="scpf"]'); await espera(80); assert.match(p.texto(), /Este CPF já está cadastrado para Eu/);
  });
  await t('filho: recusa nascimento anterior ao do responsável, futuro e acima da idade pediátrica; aceita criança', async () => {
    const p = await pagina(); const ano = new Date().getFullYear();
    const r = (nasc) => p.ev(`filhoNascErro(${JSON.stringify(nasc)},'1997-05-05')`);
    assert.match(r('1977-05-11'), /anterior à sua/);            // o "filho" de 49 anos do relatório
    assert.match(r('1997-05-05'), /anterior à sua/);            // mesmo dia: também não
    assert.match(r(`${ano - 25}-01-01`), /menos de 18 anos/);   // mais novo que o responsável, mas já adulto
    assert.equal(r(`${ano - 5}-01-01`), '');
    p.ev(`S.view='c3';S.temFilhos=true;S.d={filhos:[],telefone:'71999990000',nome:'Eu Mesmo',nascimento:'1997-05-05',confiavel:null};render()`);
    p.w.document.getElementById('fnome').value = 'Filho Alisson'; p.w.document.getElementById('fnasc').value = '11/05/1977'; p.clicar('[data-act="addf"]');
    assert.match(p.texto(), /anterior à sua/); assert.equal(p.ev('S.d.filhos.length'), 0, 'não entra na lista');
    p.w.document.getElementById('fnasc').value = `15/03/${ano - 4}`; p.clicar('[data-act="addf"]'); assert.equal(p.ev('S.d.filhos.length'), 1);
  });
  await t('Meus dados: botão diz "Voltar ao início" (não "ao chat") e a faixa de teste aparece', async () => {
    const p = await pagina(); p.ev(`S.dev='tok';S.unlocked=true;S.perfil=${JSON.stringify(perfil({}, {}))};S.pend=[];S.view='dados';render()`);
    assert.match(p.texto(), /← Voltar ao início/); assert.ok(!/Voltar ao chat/.test(p.texto())); assert.match(p.w.document.getElementById('faixaTeste').textContent, /AMBIENTE DE TESTE/);
  });
  await t('Meus dados: nascimento do filho existente aparece com a idade (para a pessoa notar um cadastro errado)', async () => {
    const p = await pagina(); p.ev(`S.dev='tok';S.unlocked=true;S.perfil=${JSON.stringify(perfil({}, {}))};S.pend=[];S.view='dados';render()`);
    assert.match(p.texto(), /\d{2}\/\d{2}\/\d{4} · (menos de 1 ano|\d+ anos?)/);
  });
  console.log(`\n${n} testes do cadastro passaram`); process.exit(process.exitCode || 0);
})().catch((e) => { console.log('ERRO', e.stack); process.exit(1); });
