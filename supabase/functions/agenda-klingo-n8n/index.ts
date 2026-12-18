// FLUXOGRAMA: entrada (POST {consulta: id do procedimento, pagador: "Particular" | operadora, janela?: 0..12, max?: 1..200} vindo do n8n, com o cabeçalho x-n8n-chave) -> validação (chave, formato, limite global por minuto)
//   -> processamento (consulta -> CBOS da especialidade liberada na API; pagador -> plano do Klingo; GET /agenda/horarios SÓ LEITURA; sem dado de paciente) -> persistência (NENHUMA: não grava no banco)
//   -> saída ({ok, estado, total, horarios: [{data, hora, profissional, unidade}]} limitado a `max`; nunca corpo de erro do Klingo)
// Versão 1.1 — 18/12/2026 / Mudança: sem o segredo configurado responde 503 (antes 401), para distinguir "falta a chave" de "chave errada". Versão 1.0 — 17/12/2026 / Mudança: função NOVA, cópia só de leitura da `teste-agenda-klingo` v1.4 para o assistente do n8n consultar horários livres. NÃO altera nem substitui nenhuma função existente.
//   Diferenças: em vez da origem do site, exige a chave `N8N_AGENDA_CHAVE` (cabeçalho x-n8n-chave); sem CORS (não é chamada por navegador); limite de 30 consultas/min para toda a função (o n8n sai de IPs variáveis);
//   devolve no máximo `max` horários (padrão 40) para caber no contexto da IA; nunca devolve dado de paciente. Rollback: apagar a função `agenda-klingo-n8n` e o segredo `N8N_AGENDA_CHAVE`.
// Secrets: KLINGO_APP_TOKEN (a mesma das outras funções) e N8N_AGENDA_CHAVE (nova, só do n8n). Publicar SEM exigir JWT (a proteção é a chave).
import { createClient } from "jsr:@supabase/supabase-js@2";

const KLINGO = "https://api-externa.klingo.app/api";
const JANELA_DIAS = 14;           // o Klingo recusa períodos maiores que 15 dias
const JANELA_MAX = 12;            // janela 12 = dias 180…194 a partir de hoje
const LIMITE_POR_MIN = 30, CACHE_S = 15, MAX_CACHE = 500;
const hojeBahia = () => new Date().toLocaleString("sv-SE", { timeZone: "America/Bahia" }).slice(0, 10);
const horaBahia = () => new Date().toLocaleString("sv-SE", { timeZone: "America/Bahia" }).slice(11, 16);
const somaDias = (iso: string, n: number) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const normNome = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const minutos = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const texto = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

const podar = <V>(m: Map<string, V>, max: number) => { if (m.size > max) m.clear(); };   // evita crescer sem limite na instância
const chamadas: number[] = [];   // limite global (memória da instância)
const iguais = (x: string, y: string) => { if (x.length !== y.length) return false; let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i); return d === 0; };
const cache = new Map<string, { t: number; corpo: unknown }>();

Deno.serve(async (req: Request) => {
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const chaveOk = Deno.env.get("N8N_AGENDA_CHAVE") ?? "";
  const chaveRecebida = req.headers.get("x-n8n-chave") ?? "";
  if (chaveOk.length < 24) return json({ error: "Função sem chave configurada", motivo: "chave_nao_configurada" }, 503);   // segredo N8N_AGENDA_CHAVE ausente ou curto
  if (!iguais(chaveRecebida, chaveOk)) return json({ error: "Não autorizado" }, 401);

  // Limite global: protege a cota do Klingo, compartilhada com o site e o chat.
  const agora = Date.now();
  while (chamadas.length && chamadas[0] <= agora - 60_000) chamadas.shift();
  if (chamadas.length >= LIMITE_POR_MIN) return json({ ok: false, estado: "limite", motivo: "muitas_consultas" }, 429);
  chamadas.push(agora);

  const c = await req.json().catch(() => ({}));
  const consulta = Number(c?.consulta), pagador = String(c?.pagador ?? "").trim().slice(0, 80);
  const janela = Math.min(Math.max(Number.isInteger(c?.janela) ? Number(c.janela) : 0, 0), JANELA_MAX);
  if (!Number.isInteger(consulta) || consulta <= 0 || !pagador || /[\r\n]/.test(pagador)) return json({ error: "Pedido inválido" }, 400);

  const max = Math.min(Math.max(Number.isInteger(c?.max) ? Number(c.max) : 40, 1), 200);
  const chaveCache = `${consulta}|${pagador.toLowerCase()}|${janela}|${max}`, c0 = cache.get(chaveCache);
  if (c0 && agora - c0.t < CACHE_S * 1000) return json({ ...(c0.corpo as object), cache: true });

  const token = Deno.env.get("KLINGO_APP_TOKEN");
  if (!token) return json({ ok: false, estado: "indisponivel", motivo: "sem_chave" });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);   // SÓ leitura abaixo (select e função STABLE)

  // 1) consulta -> especialidade liberada na API (hoje: pediatria, neurologia, radiologia). As demais são da equipe.
  const { data: esps } = await sb.from("klingo_especialidade").select("cbos, procedimentos").eq("liberada_api", true);
  let esp: { cbos: string } | undefined = (esps ?? []).find((e: { cbos: string; procedimentos: number[] }) => e.procedimentos.includes(consulta));
  if (!esp) {   // consultas extras liberadas SÓ para a pré-marcação (não mexe no chat do WhatsApp): {"id da consulta": "CBOS"}
    const { data: cf } = await sb.from("config").select("valor").eq("chave", "pre_marcacao_consultas_extra").maybeSingle();
    try { const cb = String((JSON.parse(String((cf as { valor?: string } | null)?.valor ?? "{}")) as Record<string, unknown>)[String(consulta)] ?? "").trim(); if (/^\d{4,8}$/.test(cb)) esp = { cbos: cb }; } catch { /* config inválida: segue sem a extra */ }
  }
  if (!esp) { const r = { ok: true, estado: "fora_do_escopo", motivo: "A API do Klingo não oferece horários desta consulta; só a equipe agenda.", horarios: [] }; podar(cache, MAX_CACHE); cache.set(chaveCache, { t: agora, corpo: r }); return json(r); }

  // 1b) convênio desativado ou suspenso no painel não mostra horário (mesma regra do chat real)
  const { data: ativo, error: eAtivo } = await sb.rpc("convenio_ativo", { p_operadora: pagador });
  if (eAtivo) return json({ ok: false, estado: "indisponivel", motivo: "erro_banco" });
  if (ativo === false) return json({ ok: true, estado: "sem_plano", motivo: "convenio_inativo", horarios: [] });

  // 2) pagador -> plano do Klingo (mesma tradução do chat)
  const { data: pl } = await sb.rpc("klingo_plano_resolver", { p_operadora: pagador });
  const planoId = (pl as { plano_id?: number | null } | null)?.plano_id ?? null;
  if (!planoId) { const r = { ok: true, estado: "sem_plano", motivo: (pl as { motivo?: string } | null)?.motivo ?? "sem_traducao", horarios: [] }; podar(cache, MAX_CACHE); cache.set(chaveCache, { t: agora, corpo: r }); return json(r); }

  // 3) horários reais (GET /agenda/horarios)
  const inicio = somaDias(hojeBahia(), janela * (JANELA_DIAS + 1)), fim = somaDias(inicio, JANELA_DIAS);
  const q = new URLSearchParams({ especialidade: esp.cbos, plano: String(planoId), inicio, fim });
  let res: Response;
  try { res = await fetch(`${KLINGO}/agenda/horarios?${q}`, { headers: { "X-APP-TOKEN": token, Accept: "application/json" }, signal: AbortSignal.timeout(9000) }); }
  catch { return json({ ok: false, estado: "indisponivel", motivo: "klingo_fora" }); }
  const t = await res.text().catch(() => "");
  if (res.status === 429) return json({ ok: false, estado: "limite", motivo: "klingo_limite" });
  if (res.status === 403) {   // só é regra de negócio (nenhum médico credenciado para o convênio) quando o texto diz isso; senão pode ser token/permissão e NÃO vira "sem horário"
    if (!/credenciado|m[eé]dico/i.test(t)) return json({ ok: false, estado: "indisponivel", motivo: "klingo_recusou", status: 403 });
    const r = { ok: true, estado: "sem_horarios", motivo: "sem_medico_credenciado", horarios: [], inicio, fim };
    podar(cache, MAX_CACHE); cache.set(chaveCache, { t: agora, corpo: r }); return json(r);
  }
  if (!res.ok) return json({ ok: false, estado: "indisponivel", motivo: "klingo_recusou", status: res.status });
  let bruto: { horarios?: unknown } | null = null;
  try { bruto = JSON.parse(t); } catch { return json({ ok: false, estado: "indisponivel", motivo: "resposta_invalida" }); }
  const dias = bruto?.horarios;
  if (!Array.isArray(dias)) return json({ ok: false, estado: "indisponivel", motivo: "estrutura_inesperada" });

  // profissionais que atendem esta consulta no catálogo: o Klingo às vezes rotula o horário com outro procedimento
  const { data: cat } = await sb.from("catalogo_agenda").select("profissional").eq("procedimento_id", consulta).gte("vig_fim", hojeBahia());
  const profsDaConsulta = new Set(((cat ?? []) as Array<{ profissional: string | null }>).map((x) => normNome(x.profissional)).filter(Boolean));
  const hoje = hojeBahia(), hora = horaBahia(), out: Array<Record<string, unknown>> = [], vistos = new Set<string>();
  const porProc: Record<string, number> = {}, semFiltro = false;
  for (const d of dias as Record<string, unknown>[]) {
    const prof = d.profissional as Record<string, unknown> | undefined, uni = d.unidade as Record<string, unknown> | undefined;
    const proc = texto(d.procedimento);
    const nHoras = Array.isArray(d.horarios) ? d.horarios.length : d.horarios && typeof d.horarios === "object" ? Object.keys(d.horarios as object).length : 0;
    porProc[proc ?? "?"] = (porProc[proc ?? "?"] ?? 0) + nHoras;   // resumo (sem dado pessoal): quantos horários a API mandou por procedimento
    if (!semFiltro && proc && Number(proc) !== consulta && !profsDaConsulta.has(normNome(texto(prof?.nome)))) continue;   // a API devolve vários procedimentos da especialidade; fica o da consulta escolhida (ou de quem a atende no catálogo)
    const data = String(d.data ?? ""), lista = d.horarios;
    const horas: string[] = [];
    if (Array.isArray(lista)) for (const h of lista) { const s = typeof h === "string" ? h : String((h as Record<string, unknown>)?.hora ?? (h as Record<string, unknown>)?.horario ?? ""); if (/^\d{2}:\d{2}/.test(s)) horas.push(s.slice(0, 5)); }
    else if (lista && typeof lista === "object") for (const [k, v] of Object.entries(lista as Record<string, unknown>)) { const s = typeof v === "string" && /^\d{2}:\d{2}/.test(v) ? v : /^\d{2}:\d{2}/.test(k) ? k : ""; if (s) horas.push(s.slice(0, 5)); }
    for (const h of horas) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data < hoje || (data === hoje && h <= hora)) continue;
      const chave = `${data}|${h}|${texto(prof?.id)}|${texto(uni?.id)}`;
      if (vistos.has(chave)) continue; vistos.add(chave);
      out.push({ data, hora: h, profissional: texto(prof?.nome), profissionalId: texto(prof?.id), unidade: texto(uni?.nome) ?? texto(uni?.sigla), ordemChegada: d.ordem_chegada === true });
    }
  }
  out.sort((a, b) => (String(a.data) + String(a.hora)).localeCompare(String(b.data) + String(b.hora)));
  // `par`: existe um bloco logo depois (mesma médica, unidade e dia, até 30 min) — a primeira consulta de 2 blocos só mostra estes
  const porDia = new Map<string, number[]>();
  for (const o of out) { const k = `${o.data}|${o.profissionalId}|${o.unidade}`; (porDia.get(k) ?? porDia.set(k, []).get(k)!).push(minutos(String(o.hora))); }
  for (const o of out) o.par = (porDia.get(`${o.data}|${o.profissionalId}|${o.unidade}`) ?? []).some((m) => m > minutos(String(o.hora)) && m - minutos(String(o.hora)) <= 30);
  const r = { ok: true, estado: out.length ? "com_horarios" : "sem_horarios", fonte: "klingo_api", procedimentos: porProc, consultadoEm: new Date().toISOString(), inicio, fim, total: out.length, truncado: out.length > max, horarios: out.slice(0, max) };
  podar(cache, MAX_CACHE); cache.set(chaveCache, { t: agora, corpo: r });
  return json(r);
});
