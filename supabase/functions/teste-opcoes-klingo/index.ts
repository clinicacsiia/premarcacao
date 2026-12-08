// FLUXOGRAMA: entrada (POST {} vindo do site da clínica) -> validação (origem, limite por IP)
//   -> processamento (convênios = klingo_plano_map sem "nao_atende", sem Particular/Teste e só os que a gestão mantém ativos (convenio_ativo); consultas = klingo_especialidade.liberada_api)
//   -> persistência (NENHUMA) -> saída ({ok, convenios: [nome], consultasNaApi: [id], consultadoEm})
// Versão 1.0 — 29/11/2026 / Mudança: função NOVA, só de leitura, do ambiente de testes (/painel/testedowebchat/): a lista de convênios aceitos e das consultas que a API oferece
//   passa a vir do banco a cada abertura (antes era uma foto fixa em agenda-real.js, de 24/11/2026, que não acompanhava o painel Convênios).
//   Não chama o Klingo, não grava, não devolve dado de paciente. Mesma regra do chat real: convênio desativado ou suspenso some da lista.
// Versão 1.1 — 08/12/2026 / Mudança: inclui em consultasNaApi as consultas extras da config pre_marcacao_consultas_extra (cardio, gastro e ortopediatra). Rollback: apagar essa config.
// (A versão 1.0 foi trazida do Supabase para o repositório em 08/12/2026.)
import { createClient } from "jsr:@supabase/supabase-js@2";

const ORIGENS = ["https://clinicacsiia.github.io"];
const LIMITE_POR_MIN = 60, CACHE_S = 30;
const clienteIp = (req: Request) => {   // o cliente pode escrever o começo de x-forwarded-for; vale o IP que a plataforma informa ou o ÚLTIMO item
  const direto = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip");
  if (direto) return direto.trim();
  const xs = (req.headers.get("x-forwarded-for") ?? "?").split(",");
  return xs[xs.length - 1].trim();
};
const podar = <V>(m: Map<string, V>, max: number) => { if (m.size > max) m.clear(); };
const porIp = new Map<string, number[]>();
let cache: { t: number; corpo: Record<string, unknown> } | null = null;

const cors = (origem: string | null) => ({
  "Access-Control-Allow-Origin": origem && ORIGENS.includes(origem) ? origem : ORIGENS[0], "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS",
});

Deno.serve(async (req: Request) => {
  const origem = req.headers.get("origin");
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors(origem), "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origem) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!origem || !ORIGENS.includes(origem)) return json({ error: "Origem não permitida" }, 403);

  const ip = clienteIp(req), agora = Date.now();
  const marcas = (porIp.get(ip) ?? []).filter((t) => t > agora - 60_000);
  if (marcas.length >= LIMITE_POR_MIN) return json({ ok: false, motivo: "muitas_consultas" }, 429);
  marcas.push(agora); podar(porIp, 5000); porIp.set(ip, marcas);

  if (cache && agora - cache.t < CACHE_S * 1000) return json({ ...cache.corpo, cache: true });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);   // só leitura (select e função STABLE)
  const [{ data: mapa, error: e1 }, { data: esps, error: e2 }] = await Promise.all([
    sb.from("klingo_plano_map").select("operadora").neq("origem", "nao_atende"),
    sb.from("klingo_especialidade").select("procedimentos").eq("liberada_api", true),
  ]);
  if (e1 || e2 || !Array.isArray(mapa) || !Array.isArray(esps)) return json({ ok: false, motivo: "indisponivel" });

  const nomes = [...new Set((mapa as Array<{ operadora: string | null }>).map((m) => String(m.operadora ?? "").trim()).filter((o) => o && !/^(teste|particular)$/i.test(o)))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const ativos = await Promise.all(nomes.map(async (o) => { const { data, error } = await sb.rpc("convenio_ativo", { p_operadora: o }); return error ? null : data === true; }));
  if (ativos.some((a) => a === null)) return json({ ok: false, motivo: "indisponivel" });   // na dúvida não mostra lista errada
  const { data: cf } = await sb.from("config").select("valor").eq("chave", "pre_marcacao_consultas_extra").maybeSingle();   // consultas extras só da pré-marcação
  let extras: number[] = [];
  try { extras = Object.keys(JSON.parse(String((cf as { valor?: string } | null)?.valor ?? "{}")) as Record<string, unknown>).map(Number).filter((n) => Number.isInteger(n) && n > 0); } catch { /* config inválida: sem extras */ }
  const consultasNaApi = [...new Set([...(esps as Array<{ procedimentos: number[] | null }>).flatMap((e) => e.procedimentos ?? []), ...extras])].sort((a, b) => a - b);

  const corpo = { ok: true, convenios: nomes.filter((_, i) => ativos[i]), consultasNaApi, consultadoEm: new Date().toISOString() };
  cache = { t: agora, corpo };
  return json(corpo);
});
