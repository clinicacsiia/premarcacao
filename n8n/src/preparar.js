// ===== CONFIGURAÇÃO (edite só aqui) =====
const CFG = {
  SB_URL: "https://nrvuynjwcgwpjdptkiay.supabase.co",   // projeto Supabase "webchat-atendimento" (o banco continua lá)
  ORIGENS: ["https://clinicacsiia.github.io"],            // quem pode chamar (o site da clínica)
};
const MAPA = { "Webhook marcação (pre-marcacao-klingo)": "klingo", "Webhook horários (teste-agenda-klingo)": "agenda", "Webhook opções (teste-opcoes-klingo)": "opcoes", "Webhook planos (teste-planos-klingo)": "planos" };
// ========================================
const sd = $getWorkflowStaticData("global");
const w = $input.first().json;
const prog = MAPA[$prevNode.name] || "klingo";
const hd = w.headers || {};
const origem = hd["origin"] || null;
const xs = String(hd["x-forwarded-for"] || "").split(",");
const ip = String(hd["cf-connecting-ip"] || hd["x-real-ip"] || xs[xs.length - 1] || "desconhecido").trim();   // o começo de x-forwarded-for pode ser escrito pelo cliente: vale o IP da plataforma ou o ÚLTIMO item
const corpo = w.body === undefined ? null : w.body;
let tamanho = 0; try { tamanho = JSON.stringify(corpo).length; } catch (e) { tamanho = 0; }
const origemOk = !!origem && CFG.ORIGENS.includes(origem);
const cors_origem = origemOk ? origem : CFG.ORIGENS[0];
const base = { prog, entrada: { origem, ip, authorization: hd["authorization"] || null, corpo, tamanho }, diario: [], t0: Date.now(), cfg: CFG, cors_origem };
const pronto = (status, resp) => [{ json: { done: true, status, corpo: resp, cors_origem } }];

if (origemOk && prog !== "klingo") {
  // limite por IP (a memória do n8n guarda as marcas): agenda 20/min; opções e planos 60/min
  const limite = prog === "agenda" ? 20 : 60, agora = Date.now();
  sd.rl = sd.rl || {};
  if (Object.keys(sd.rl).length > 5000) sd.rl = {};
  const k = prog + "|" + ip, marcas = (sd.rl[k] || []).filter((t) => t > agora - 60000);
  if (marcas.length >= limite) return pronto(429, prog === "agenda" ? { ok: false, estado: "limite", motivo: "muitas_consultas" } : { ok: false, motivo: "muitas_consultas" });
  marcas.push(agora); sd.rl[k] = marcas;
  // cache curto (agenda 15 s, opções 30 s), igual ao das funções originais
  let chave = null;
  if (prog === "opcoes") chave = "opcoes";
  else if (prog === "agenda") {
    const c = corpo && typeof corpo === "object" ? corpo : {};
    const consulta = Number(c.consulta), pagador = String(c.pagador == null ? "" : c.pagador).trim().slice(0, 80);
    const janela = Math.min(Math.max(Number.isInteger(c.janela) ? Number(c.janela) : 0, 0), 12);
    if (Number.isInteger(consulta) && consulta > 0 && pagador && !/[\r\n]/.test(pagador)) chave = `${consulta}|${pagador.toLowerCase()}|${janela}|${c.semFiltro === true ? "sf" : ""}`;
  }
  const e = chave && sd.cache ? sd.cache[chave] : null;
  if (e && agora - e.t < e.ttl * 1000) return pronto(200, { ...e.corpo, cache: true });
}
return [{ json: base }];
