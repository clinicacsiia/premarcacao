// ====== INFRA n8n: o "motor" roda de novo a cada volta do laço (replay); cada chamada externa vira uma entrada no diário ======
const assinar = (req) => {
  const s = JSON.stringify(req.corpo === undefined ? null : req.corpo); let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${req.alvo}|${req.metodo || ""}|${String(req.url || req.ms || "").slice(0, 200)}|${h}`;
};
// Devolve a resposta já guardada no diário; se for uma chamada nova, registra o pedido em `pend` e fica esperando para sempre
// (o n8n faz a chamada e roda o motor de novo). Não lança exceção de propósito: os `catch` do código portado não podem engolir a suspensão.
function io(req) {
  req.sig = assinar(req);
  if (cursor < diario.length) {
    const e = diario[cursor++];
    if (e.sig !== req.sig) { divergiu = true; sinal(); return new Promise(() => {}); }
    return Promise.resolve(e.r);
  }
  pend = req; sinal();
  return new Promise(() => {});
}
const espera = (ms) => io({ alvo: "espera", metodo: "WAIT", ms: Math.min(Math.max(Number(ms) || 0, 0), 5000) });

class Resp {
  constructor(status, texto, tipo) { this.status = status; this.ok = status >= 200 && status < 300; this._t = texto; this.headers = { get: (k) => (String(k).toLowerCase() === "content-type" ? (tipo || null) : null) }; }
  async text() { return this._t; }
}
// "fetch" do Klingo: o n8n faz a chamada de verdade (nó HTTP com a credencial X-APP-TOKEN)
const fetchIO = async (url, init = {}) => {
  const h = init.headers || {};
  const sessao = /^Bearer (.+)$/.exec(String(h.Authorization || ""))?.[1];
  const r = await io({ alvo: "klingo", metodo: init.method || "GET", url, corpo: init.body ? JSON.parse(init.body) : undefined, sessao });
  if (r.erro) { const e = new Error(r.erro); e.name = r.erro === "timeout" ? "TimeoutError" : "Error"; throw e; }
  return new Resp(r.status, r.texto, r.tipo);
};

// ---- mini cliente do Supabase (PostgREST) com a mesma interface que o código usa: rpc, from().select/eq/is/or/gte/limit/maybeSingle/insert/update/delete, auth.getUser
const SB_REST = () => cfg.SB_URL + "/rest/v1";
function lerSb(r) {
  if (r.erro) return { data: null, error: { code: "REDE", message: String(r.erro) } };
  let j = null;
  try { j = r.texto ? JSON.parse(r.texto) : null; } catch { j = r.texto; }
  if (r.status >= 400) return { data: null, error: { code: String((j && j.code) || r.status), message: String((j && j.message) || "erro"), details: (j && j.details) || null, hint: (j && j.hint) || null } };
  return { data: j, error: null };
}
class Consulta {
  constructor(t) { this.t = t; this.f = []; this.m = "GET"; this.cols = "*"; this.corpo = undefined; this.lim = null; this.cnt = false; this.ret = false; this.retCols = "*"; }
  select(c = "*", o = {}) { const cols = String(c).replace(/\s+/g, ""); if (this.m === "GET") { this.cols = cols; if (o && o.head) this.cnt = true; } else { this.ret = true; this.retCols = cols; } return this; }
  eq(c, v) { this.f.push([c, "eq", v]); return this; }
  neq(c, v) { this.f.push([c, "neq", v]); return this; }
  is(c, v) { this.f.push([c, "is", v]); return this; }
  gte(c, v) { this.f.push([c, "gte", v]); return this; }
  or(s) { this.f.push(["or", null, s]); return this; }
  limit(n) { this.lim = n; return this; }
  insert(r) { this.m = "POST"; this.corpo = r; return this; }
  update(r) { this.m = "PATCH"; this.corpo = r; return this; }
  delete() { this.m = "DELETE"; return this; }
  maybeSingle() { this.um = true; return this._exec(); }
  then(res, rej) { return this._exec().then(res, rej); }
  async _exec() {
    const qs = [];
    for (const [c, op, v] of this.f) qs.push(c === "or" ? "or=" + encodeURIComponent("(" + v + ")") : `${encodeURIComponent(c)}=${op}.${encodeURIComponent(String(v))}`);
    const headers = { Accept: "application/json" };
    if (this.m === "GET") {
      qs.push("select=" + encodeURIComponent(this.cols));
      const lim = this.cnt ? 1000 : this.um ? 2 : this.lim;   // contagem: lê até 1000 linhas e conta (os limites usados aqui são bem menores)
      if (lim) qs.push("limit=" + lim);
    } else {
      headers.Prefer = this.m === "POST" ? "return=minimal" : (this.ret ? "return=representation" : "return=minimal");
      if (this.ret && this.m !== "POST") qs.push("select=" + encodeURIComponent(this.retCols));
    }
    const r = lerSb(await io({ alvo: "sb", metodo: this.m, url: `${SB_REST()}/${this.t}${qs.length ? "?" + qs.join("&") : ""}`, corpo: this.corpo, headers }));
    if (r.error) return { data: null, error: r.error, count: null };
    if (this.m === "GET") {
      const rows = Array.isArray(r.data) ? r.data : [];
      if (this.cnt) return { data: null, error: null, count: rows.length };
      if (this.um) return rows.length > 1 ? { data: null, error: { code: "PGRST116", message: "mais de uma linha" } } : { data: rows[0] ?? null, error: null };
      return { data: rows, error: null };
    }
    return { data: this.ret ? (Array.isArray(r.data) ? r.data : []) : null, error: null };
  }
}
const criarSb = () => ({
  rpc: async (n, a) => lerSb(await io({ alvo: "sb", metodo: "POST", url: `${SB_REST()}/rpc/${n}`, corpo: a ?? {}, headers: { Accept: "application/json" } })),
  from: (t) => new Consulta(t),
  auth: { getUser: async (jwt) => {
    const r = await io({ alvo: "auth", metodo: "GET", url: cfg.SB_URL + "/auth/v1/user", sessao: jwt });
    if (r.erro || r.status >= 400) return { data: { user: null }, error: { message: "auth" } };
    try { return { data: { user: JSON.parse(r.texto) }, error: null }; } catch { return { data: { user: null }, error: { message: "auth" } }; }
  } },
});
