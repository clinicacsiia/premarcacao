// FLUXOGRAMA: entrada (POST JSON {"mensagem": "dúvida do paciente", "conversa_id"?: uuid, "gerar"?: boolean} com o login da equipe no cabeçalho Authorization)
//   -> validação (login obrigatório; tamanho da mensagem; o PAPEL admin/atendente é conferido DENTRO do banco por kb_buscar, com o login de quem chamou)
//   -> processamento (1. busca no banco as respostas APROVADAS e dentro da validade mais parecidas; 2. se há chave do Claude, pede um rascunho
//      feito SÓ com essas respostas, ou "SEM_RESPOSTA"; sem chave ou com erro, devolve a melhor resposta aprovada como está)
//   -> persistência (nenhuma: esta função só lê; o que a atendente faz com a sugestão é gravado depois por kb_feedback, pela tela)
//   -> saída (JSON: {ok, modo: "gerada" | "trecho" | "sem_resposta", sugestao, fontes[{id, pergunta, score, confianca}]}); nunca devolve erro do modelo, chave nem dado de paciente; a mensagem do paciente NÃO vai para log
// Versão 1.0 — 18/12/2026 / Mudança: função NOVA (base de dúvidas com RAG). Precisa do SQL supabase/base-duvidas-rag.sql.
// Publicar com verify_jwt=true. Secrets: ANTHROPIC_API_KEY (opcional: sem ela só devolve a resposta aprovada mais parecida) e RAG_MODELO (opcional, padrão claude-opus-5-5).
import { createClient } from "jsr:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk";
import { confianca, lerPedido, lerSugestao, montarPedido, SISTEMA, type Trecho } from "./logica.ts";

const ORIGENS = ["https://clinicacsiia.github.io"];
const MAX_CORPO = 4 * 1024;
const cors = (origem: string | null): Record<string, string> => ({
  ...(origem && ORIGENS.includes(origem) ? { "Access-Control-Allow-Origin": origem, Vary: "Origin" } : {}),
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
});
const resp = (status: number, corpo: Record<string, unknown>, origem: string | null) =>
  new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json", ...cors(origem) } });

async function rascunho(mensagem: string, trechos: Trecho[]): Promise<string | null> {
  const chave = Deno.env.get("ANTHROPIC_API_KEY");
  if (!chave) return null;
  const client = new Anthropic({ apiKey: chave, timeout: 25_000, maxRetries: 1 });
  const r = await client.beta.messages.create({
    model: Deno.env.get("RAG_MODELO") || "claude-opus-5-5",
    max_tokens: 1200,
    output_config: { effort: "low" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SISTEMA,
    messages: [{ role: "user", content: montarPedido(mensagem, trechos) }],
  });
  if (r.stop_reason === "refusal") return null;
  const texto = r.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
  return lerSugestao(texto);
}

Deno.serve(async (req) => {
  const origem = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origem) });
  if (req.method !== "POST") return resp(405, { ok: false, erro: "Use POST." }, origem);
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+/.test(auth)) return resp(401, { ok: false, erro: "Entre com o login da equipe." }, origem);

  const texto = await req.text();
  if (texto.length > MAX_CORPO) return resp(413, { ok: false, erro: "Pedido grande demais." }, origem);
  let corpo: unknown;
  try { corpo = JSON.parse(texto); } catch { return resp(400, { ok: false, erro: "JSON inválido." }, origem); }
  const p = lerPedido(corpo);
  if ("erro" in p) return resp(400, { ok: false, erro: p.erro }, origem);

  // Chama o banco COM o login de quem pediu: o papel (admin/atendente ativo) é conferido lá dentro.
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data, error } = await sb.rpc("kb_buscar", { p_texto: p.mensagem, p_limite: 4 });
  if (error) {
    const semAcesso = error.code === "42501";
    return resp(semAcesso ? 403 : 500, { ok: false, erro: semAcesso ? "Sem acesso." : "Não foi possível buscar agora." }, origem);
  }
  const trechos = (Array.isArray(data) ? data : []) as Trecho[];
  const fontes = trechos.map((t) => ({ id: t.id, pergunta: t.pergunta, score: t.score, confianca: confianca(t.score) }));
  if (!trechos.length) return resp(200, { ok: true, modo: "sem_resposta", sugestao: null, fontes: [] }, origem);

  if (p.gerar) {
    try {
      const sugestao = await rascunho(p.mensagem, trechos);
      if (Deno.env.get("ANTHROPIC_API_KEY")) {
        return resp(200, sugestao ? { ok: true, modo: "gerada", sugestao, fontes } : { ok: true, modo: "sem_resposta", sugestao: null, fontes }, origem);
      }
    } catch (_e) { /* sem rede, limite ou erro do modelo: cai no trecho aprovado abaixo (sem log do erro: pode conter trecho da mensagem) */ }
  }
  // Sem chave ou com falha: a melhor resposta APROVADA, palavra por palavra (a atendente confere se serve).
  return resp(200, { ok: true, modo: "trecho", sugestao: trechos[0].resposta, fontes }, origem);
});
