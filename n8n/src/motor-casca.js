// MOTOR: roda a lógica da função de servidor (portada) do começo; as chamadas já feitas vêm do diário. Na primeira chamada nova, pede ao n8n que a faça.
const estado = $input.first().json;
if (estado.done) return [{ json: estado }];
const sd = $getWorkflowStaticData("global");
const MAX_VOLTAS = 150;
const __r = await (async (DateNativo) => {
  const T0 = estado.t0, cfg = estado.cfg, diario = estado.diario || [], prog = estado.prog;
  class Date extends DateNativo { constructor(...a) { if (a.length === 0) super(T0); else super(...a); } static now() { return T0; } }   // o "agora" é o mesmo em todas as voltas
  const AbortSignal = { timeout: () => undefined };   // o tempo limite é do nó HTTP
  let cursor = 0, pend = null, divergiu = false, sinal;
  const parou = new Promise((res) => { sinal = res; });
  /*@INFRA@*/
  /*@API@*/
  /*@INDEX@*/
  /*@PROGRAMAS@*/
  const fim = tratar(prog, estado.entrada).then((r) => ({ r }), (e) => ({ e }));
  const x = await Promise.race([fim, parou.then(() => ({ susp: true }))]);
  return { x, pend, divergiu };
})(Date);
const falha = (motivo) => [{ json: { done: true, status: 500, corpo: { ok: false, motivo, mensagem: "Não foi possível concluir agora." }, cors_origem: estado.cors_origem } }];
if (__r.divergiu) return falha("erro");
if (__r.x.susp) {
  if ((estado.diario || []).length >= MAX_VOLTAS) return falha("erro");
  return [{ json: { done: false, req: __r.pend, estado } }];
}
if (__r.x.e) return falha("erro");
const r = __r.x.r;
if (r.guardar && r.status === 200) {   // cache curto (agenda 15 s, opções 30 s)
  try {
    if (JSON.stringify(r.corpo).length < 300000) { sd.cache = sd.cache || {}; if (Object.keys(sd.cache).length > 200) sd.cache = {}; sd.cache[r.guardar.chave] = { t: Date.now(), ttl: r.guardar.ttl, corpo: r.corpo }; }
  } catch (e) { /* sem cache */ }
}
return [{ json: { done: true, status: r.status, corpo: r.corpo, cors_origem: estado.cors_origem } }];
