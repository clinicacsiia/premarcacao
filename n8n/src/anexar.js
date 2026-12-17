// Junta a resposta da chamada externa ao diário e devolve o estado para o motor rodar de novo.
const m = $("Motor").item.json;
const req = m.req;
const j = $input.item.json;
let r;
if (req.alvo === "espera") r = {};
else {
  const bruto = j.body !== undefined ? j.body : j.data;
  const msg = String((j.error && j.error.message) || j.error || "");
  if (j.error !== undefined && j.statusCode === undefined && bruto === undefined) r = { erro: /time|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(msg) ? "timeout" : "rede" };
  else {
    const hd = j.headers || {};
    r = { status: Number(j.statusCode === undefined ? 200 : j.statusCode), texto: typeof bruto === "string" ? bruto : (bruto === undefined || bruto === null ? "" : JSON.stringify(bruto)), tipo: hd["content-type"] || null };
  }
}
const e = m.estado;
return { json: { prog: e.prog, entrada: e.entrada, t0: e.t0, cfg: e.cfg, cors_origem: e.cors_origem, diario: [...e.diario, { sig: req.sig, r }] } };
