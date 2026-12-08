const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = readFileSync(__dirname+'/../marcacao.js','utf8');
const integration = readFileSync(__dirname+'/../integracao-simulada.js','utf8');
const settle = async () => { for(let i=0;i<12;i++) await Promise.resolve(); };
function ui(catalogo) {
  class El {
    constructor(tag, txt='') { this.tag=tag; this.nodeType=1; this.txt=txt; this.children=[]; this.attrs={}; this.events={}; this.style={setProperty(){}}; this.classList={add(){},remove(){}}; this.value=''; }
    setAttribute(k,v){this.attrs[k]=v;if(k==='hidden') this.hidden=true;}
    addEventListener(k,v){this.events[k]=v;}
    append(...xs){xs.forEach(x=>{x.parentNode=this;this.children.push(x);});}
    replaceChildren(...xs){this.children=[];this.append(...xs);}
    focus(){}
    get textContent(){return this.txt+this.children.map(x=>x.textContent).join(' ');}
    set textContent(s){this.txt=String(s);this.children=[];}
  }
  const timers=new Map(); let seq=0; let saves=0; let bookingCalls=0; let opened=0;
  const body=new El('body');
  const walk=(e,p)=>p(e)?e:e.children.map(x=>walk(x,p)).find(Boolean);
  const get=(id)=>walk(body,e=>e.attrs.id===id);
  const param={prazo_pre_horas:24,exigir_carteirinha:true};
  const S={catalogo,config:()=>param,solicitacoes:()=>[],modo:async()=>({}),modoReal:()=>false,whatsappLink:()=>'https://example.test/',marcar:()=>{bookingCalls++;}};
  const window={CSI_SIM:S,open(){opened++;throw Error('unexpected external action');}};
  const ctx=vm.createContext({window,document:{body,createElement:t=>new El(t),createTextNode:s=>new El('text',s),getElementById:get,addEventListener(){},get hidden(){return false;}},AbortController,addEventListener(){},setTimeout:(cb,ms)=>{timers.set(++seq,{cb,ms});return seq;},clearTimeout:id=>timers.delete(id),setInterval(){return 0;},clearInterval(){},localStorage:{getItem:()=>null,setItem:()=>{saves++;},removeItem(){}},confirm:()=>true});
  const anchor='  window.CSI_MARCACAO = { abrir, acompanhar, configuracoes, avisarRetorno };';
  assert(source.includes(anchor));
  vm.runInContext(source.replace(anchor,anchor+'\n  window.testHook = { TELAS, state: () => st, irPara, blocoWhats };'),ctx);
  window.CSI_MARCACAO.abrir({nome:'Pessoa de teste',tipo:'proprio',telefone:'0000',email:'teste@example.test'});
  const hook=window.testHook;
  const click=(name)=>{const el=walk(body,e=>e.tag==='button'&&e.textContent.includes(name));assert(el,name);el.events.click();};
  const advance=()=>{click('Particular');click('Continuar');};
  return {hook,body,get,click,advance,walk,timers,counters:()=>({saves,bookingCalls,opened})};
}
const item=(id,nome)=>({id,nome,tipo:'consulta',ativo:true,naApi:true,detalhe:''});
test('consulta demorada: timeout, preserva pagamento, volta ou tenta novamente',async()=>{
  let attempts=0;let firstSignal;let firstResolve;
  const u=ui(({signal,exigirAoVivo})=>{assert.equal(exigirAoVivo,true);if(++attempts===1){firstSignal=signal;return new Promise(r=>firstResolve=r);}return Promise.resolve([item('c-20','Pediatria')]);});
  u.advance();await settle();
  assert.match(u.body.textContent,/Buscando as consultas/);
  const timer=[...u.timers.values()].find(t=>t.ms===10000);assert(timer);
  timer.cb();await settle();assert(firstSignal.aborted);
  assert.match(u.body.textContent,/Suas escolhas foram mantidas/);
  assert.equal(u.hook.state().pagto,'particular');
  assert.equal(u.get('marcContinuar').textContent,'Tentar novamente');
  u.click('Tentar novamente');await settle();
  assert.match(u.body.textContent,/Pediatria/);
  firstResolve([item('c-21','Resultado antigo')]);await settle();
  assert.doesNotMatch(u.body.textContent,/Resultado antigo/);
  assert.equal(attempts,2);
});
test('erro de rede mostra mensagem; sair da etapa cancela a busca seguinte',async()=>{
  let signal;let reject;let attempt=0;
  const u=ui(o=>{signal=o.signal;if(++attempt===1)return Promise.reject(Error('offline')); return new Promise((_,r)=>reject=r);});
  u.advance();await settle();assert.match(u.body.textContent,/Não foi possível carregar/);
  u.click('Tentar novamente');await settle();u.click('Voltar');await settle();
  assert(signal.aborted);reject(Error('resposta anterior'));await settle();
  assert.match(u.body.textContent,/Como será o pagamento/);
  assert.doesNotMatch(u.body.textContent,/Não foi possível carregar/);
});
test('resumos deixam pedido, envio e confirmação separados',()=>{
  const u=ui(async()=>[]);
  const st=u.hook.state();
  Object.assign(st,{pagto:'particular',procNome:'Consulta',medicoNome:'Profissional',semHorario:'Agendada pela equipe'});
  st.pre.periodo='qualquer';
  u.hook.irPara('resumo');
  assert.equal(u.get('marcConfirmar').textContent,'Abrir WhatsApp para enviar');
  assert.match(u.body.textContent,/Mensagem ainda não enviada/);
  assert.match(u.body.textContent,/registra a pré-marcação/);
  assert.match(u.body.textContent,/aguarde a confirmação da clínica/);
  const x={protocolo:'T-1',dados:{whatsapp:{enviadoEm:'2026-12-08'}}};
  assert.match(u.hook.blocoWhats(x).textContent,/Você informou que enviou/);
  assert.match(u.hook.blocoWhats(x).textContent,/O horário ainda não está confirmado/);
  st.semHorario='';u.hook.irPara('resumo');
  assert.equal(u.get('marcConfirmar').textContent,'Confirmar marcação');
  assert.equal(u.counters().opened,0);
  assert.equal(u.counters().bookingCalls,0);
});
test('integração propaga sinal, falha honesta e mantém compatibilidade dos demais chamadores',async()=>{
  const opcoes=integration.slice(integration.indexOf('  let opcoesCache'),integration.indexOf('  // Sem a lista'));
  const catalogo=integration.slice(integration.indexOf('  async function catalogo('),integration.indexOf('  // Médicas com horário real'));
  let ok=false, received;
  const s=vm.createContext({FN_OPCOES:'https://example.test/',CHAVE_PUB:'fake',CATALOGO:[item('c-42','Consulta')],pid:x=>Number(x.slice(2)),config:()=>({exames_inativos:[]}),fetch:async(_url,o)=>{received=o.signal;return {ok,json:async()=>({ok:true,convenios:['Convênio'],consultasNaApi:[42]})};}});
  vm.runInContext(opcoes+catalogo+'\nthis.catalogo = catalogo;',s);
  const ctl=new AbortController();
  await assert.rejects(s.catalogo({signal:ctl.signal,exigirAoVivo:true}),/catalogo_indisponivel/);
  assert.equal(received,ctl.signal);
  assert.equal((await s.catalogo())[0].naApi,true);
  ok=true;assert.equal((await s.catalogo({exigirAoVivo:true}))[0].naApi,true);
});
