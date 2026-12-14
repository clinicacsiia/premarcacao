// FLUXOGRAMA: entrada (linhas do relatório de marcações do Klingo, #14359 ou o antigo #13825) -> validação (id da marcação, data do exame e uma forma de identificar o paciente: prontuário, ou nome + telefone; textos cortados) -> lógica (janela de leitura por modo; filtros do relatório achados pelo NOME interno e neutralizados; telefone vira marca/hash; sem valor em R$) -> saída (linhas enxutas {m,a,p,n,f,x,o,u,e,d,s,t,r,c,q} em lotes para jornada_klingo_lote)
// Versão 1.7 — 09/12/2026 / Mudança: o #14359 passou a ter só os filtros "Data Agendado Em" (periodo1, name marcado_em) e "Responsável" (parm2, name usuario_marcacao, padrão fixo biclinicacsi); o periodo0 ("Data Agendado Para") não existe mais e o Klingo o ignorava, então a leitura voltava só as marcações do site de hoje (quase sempre vazio). Agora: janelas por data de MARCAÇÃO (rápido 3 dias, completo 60, longo 360), filtros achados pelo nome interno (filtrosDoRelatorio), qualquer filtro com valor padrão é limpo na chamada, e o "Profissional" também vai para o banco (q). Se o filtro de data sumir, a leitura PARA com erro claro em vez de voltar vazia.
// Versão 1.6 — 16/11/2026 / Mudança: lê o "Profissional" (col21) e separa as consultas JÁ ATENDIDAS (Atendido = S) para a regra "primeira consulta só com atendente" (consulta_feita_lote); modo "historico"; v1.5 — 15/11/2026: manda o check-in (col18) como 'k'; v1.4: no #14359 as colunas são achadas pelo TÍTULO (a ordem pode mudar); título obrigatório sumido para a leitura; trava de valores mantida
//
// Tudo aqui é função pura (sem rede, sem banco), para testar sem Klingo. As linhas trazem nome e telefone de pacientes: ficam só na memória da Edge Function;
// o telefone nunca sai daqui, vira só uma marca (SHA-256 dos 8 últimos dígitos + o segredo da clínica) que o banco usa para achar a conversa do chat.
//
// Colunas do relatório (as mesmas do #13825): col0 Id da Marcação, col1 Id do Atendimento, col2 Prontuário, col3 Agendado Em, col4 Agendado Para (a data do exame),
// col5 Procedimento, col6 Operadora, col8 Valor (NUNCA lido), col10 Confirm Status, col11 Cancelamento - Motivo, col12 Status (Aberta/Cancelada), col13 Atendido (S/N),
// col14 Unidade, col15 Nome, col16 Celular, col17 Telefone.

export type Row = Record<string, unknown>;
export type LinhaLote = { m: string; a: string; p: string; n: string; f: string; x: string; o: string; u: string; e: string; d: string; s: string; t: string; r: string; c: string; k?: string; q?: string };
export type Modo = "rapido" | "completo" | "historico";
export type Filtro = "criacao" | "exame";

// Em que coluna (colN) está cada campo, por relatório. "criacao" = #13825; "exame" = #14359, refeito em 14/11/2026 (nome e responsável vieram para o começo).
export type Layout = { m: string; a: string; pront: string; nome: string; resp: string; em: string; d: string; proc: string; oper: string; unid: string; conf: string; motivo: string; status: string; atend: string; cel: string; tel: string; checkin?: string; primeira?: string; prof?: string };
export const LAYOUT_CRIACAO: Layout = { m: "col0", a: "col1", pront: "col2", em: "col3", d: "col4", proc: "col5", oper: "col6", unid: "col14", conf: "col10", motivo: "col11", status: "col12", atend: "col13", nome: "col15", cel: "col16", tel: "col17", resp: "col7" };
// 15/11/2026: o dono acrescentou colunas ao #14359 e o Celular passou para col16 e o Atendido para col17 (antes era o contrário). col18 = Check-In - Data, col19 = um 2º "Prontuário" (repetido; ignorar), col20 = Primeira Vez.
// 09/12/2026: "Observação" entrou depois do Valor (não é lida; as colunas vêm pelo título).
export const LAYOUT_EXAME: Layout = { m: "col0", a: "col1", nome: "col2", resp: "col3", pront: "col4", em: "col5", d: "col6", proc: "col7", oper: "col8", unid: "col9", conf: "col12", motivo: "col13", tel: "col14", status: "col15", cel: "col16", atend: "col17", checkin: "col18", prof: "col21" };
export const layoutDe = (f: Filtro): Layout => (f === "exame" ? LAYOUT_EXAME : LAYOUT_CRIACAO);

// Colunas pelo TÍTULO (15/11/2026). O Klingo manda, junto com as linhas, a lista de colunas {name: "col17", title: "Atendido"}. Achando cada campo pelo título,
// reordenar ou acrescentar colunas no relatório não quebra a leitura. Título repetido (hoje "Prontuário" aparece em col4 e col19): vale a de menor número.
// Se um título OBRIGATÓRIO sumir (renomeado ou apagado), a leitura PARA dizendo qual (os títulos não são dado de paciente), em vez de adivinhar.
export type Coluna = { name?: unknown; title?: unknown };
export const TITULOS_EXAME: Record<string, string> = {
  m: "Id da Marcação", a: "Id do Atendimento", nome: "Paciente - Nome", resp: "Responsável", pront: "Prontuário", em: "Data Agendado Em", d: "Data Agendado Para",
  proc: "Procedimento", oper: "Operadora", unid: "Unidade", conf: "Confirm Status", motivo: "Cancelamento - Motivo", tel: "Paciente - Telefone", status: "Status",
  cel: "Paciente - Celular", atend: "Atendido", checkin: "Check-In - Data", primeira: "Primeira Vez", prof: "Profissional",
};
// Não bloqueiam a leitura se faltarem (não são usados para gravar nada obrigatório hoje).
const OPCIONAIS = new Set<string>(["resp", "checkin", "primeira", "prof"]);

const normTitulo = (v: unknown): string => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const numeroDaColuna = (n: unknown): number => { const m = /^col(\d+)$/.exec(String(n ?? "").trim()); return m ? Number(m[1]) : Number.NaN; };

export function layoutPorTitulos(colunas: Coluna[], reserva: Layout): { layout: Layout; faltando: string[]; diferenteDoFixo: string[] } {
  const validas = colunas
    .map((c) => ({ n: numeroDaColuna(c?.name), nome: String(c?.name ?? "").trim(), t: normTitulo(c?.title) }))
    .filter((c) => Number.isFinite(c.n) && c.t)
    .sort((a, b) => a.n - b.n);
  const achada = (titulo: string): string | undefined => validas.find((c) => c.t === normTitulo(titulo))?.nome;
  const layout: Layout = { ...reserva };
  const faltando: string[] = [], diferenteDoFixo: string[] = [];
  const L = layout as Record<string, string | undefined>, R = reserva as Record<string, string | undefined>;
  for (const campo of Object.keys(TITULOS_EXAME)) {
    const col = achada(TITULOS_EXAME[campo]);
    if (!col) {
      if (!OPCIONAIS.has(campo)) faltando.push(TITULOS_EXAME[campo]);
      else if (campo === "checkin" || campo === "primeira" || campo === "prof") delete L[campo];   // sem o título, nada de herdar a posição da ordem fixa: não manda k
      continue;
    }
    if (campo !== "checkin" && campo !== "primeira" && campo !== "prof" && R[campo] !== col) diferenteDoFixo.push(campo);
    L[campo] = col;
  }
  return { layout, faltando, diferenteDoFixo };
}

// ---------- Filtros do relatório (09/12/2026) ----------
// Toda resposta do Klingo traz `inputs`: a lista de filtros do relatório, cada um com id (parm0, periodo1...), name interno (marcado_em, usuario_marcacao...), type e value (o PADRÃO).
// Dois problemas reais: (1) o id do filtro de data pode mudar quando o relatório é refeito (periodo0 -> periodo1) e o Klingo ignora, em silêncio, um filtro que não existe;
// (2) filtros com valor padrão ("Responsável = biclinicacsi") valem em toda chamada que não os limpa. Por isso: o filtro de data é achado pelo NOME interno,
// e todo outro filtro com valor padrão é enviado vazio (vazio = sem filtro).
export type Entrada = { id?: unknown; name?: unknown; title?: unknown; type?: unknown; value?: unknown };
export const NOME_FILTRO_DATA = "marcado_em";   // "Data Agendado Em" (a data em que a marcação foi FEITA)
export type FiltrosRelatorio = { periodo: string | null; limpar: string[]; extras: string[] };
const idValido = (v: unknown): string | null => (/^[A-Za-z][A-Za-z0-9_]{0,30}$/.test(String(v ?? "")) ? String(v) : null);

export function filtrosDoRelatorio(inputs: unknown): FiltrosRelatorio {
  const lista: Entrada[] = Array.isArray(inputs) ? (inputs as Entrada[]) : [];
  let periodo: string | null = null;
  const limpar: string[] = [], extras: string[] = [];
  for (const i of lista) {
    const id = idValido(i?.id);
    if (!id) continue;
    if (String(i?.name ?? "") === NOME_FILTRO_DATA) { periodo = id; continue; }
    if (String(i?.type ?? "").startsWith("per-")) { extras.push(id); continue; }   // outro filtro de período (não esperado): vai para o resumo, para alguém ver
    if (String(i?.value ?? "") !== "") limpar.push(id);
  }
  return { periodo, limpar, extras };
}

// Parâmetros da chamada: período livre de/até no filtro de data + filtros com padrão limpos.
export function parametrosRelatorio(id: string, f: { periodo: string; limpar: string[] }, de: string, ate: string): Record<string, string> {
  const p: Record<string, string> = { id, [`:${f.periodo}`]: "l", [`:${f.periodo}-from`]: de, [`:${f.periodo}-to`]: ate };
  for (const c of f.limpar) p[`:${c}`] = "";
  return p;
}

// Chute inicial (o que o relatório tem hoje). Confirmado e, se mudou, corrigido pela lista `inputs` da primeira resposta.
export const FILTROS_INICIAIS = { periodo: "periodo1", limpar: ["parm2"] };

// Depois de uma resposta: a chamada foi feita com os filtros certos? Devolve os filtros a usar numa nova tentativa, ou null se estava tudo certo.
// Lança erro claro se o relatório não tem mais o filtro de data (antes: voltava vazio sem avisar).
export function conferirFiltros(usados: { periodo: string; limpar: string[] }, inputs: unknown): { periodo: string; limpar: string[] } | null {
  if (!Array.isArray(inputs)) return null;   // resposta sem a lista (ex.: erro): não dá para conferir
  const f = filtrosDoRelatorio(inputs);
  if (!f.periodo) throw new Error('O relatório não tem mais o filtro "Data Agendado Em" (nome interno marcado_em): confira os filtros no Klingo');
  const falta = f.limpar.filter((c) => !usados.limpar.includes(c));
  if (f.periodo === usados.periodo && falta.length === 0) return null;
  return { periodo: f.periodo, limpar: [...new Set([...usados.limpar.filter((c) => c !== f.periodo), ...f.limpar])] };
}

// ---------- Janelas de leitura (por data de MARCAÇÃO) ----------
// O #14359 só filtra pela data em que a marcação foi feita. Marcação nova aparece no rápido (a cada ~30 s); mudança de uma marcação mais antiga
// (confirmou, cancelou, check-in, atendido) aparece no completo (a cada 10 min no expediente); o longo (um ano) carrega o histórico de atendidos.
export const DIAS_RAPIDO = 3;
export const DIAS_COMPLETO = 60;
export const DIAS_LONGO = 360;   // o Klingo recusa período maior que ~12 meses

// Quantos dias para trás e para a frente da data de hoje a Jornada mostra (tem que bater com jornada_klingo_fechar).
export const CARTOES_ATRAS = 2;
export const CARTOES_FRENTE = 365;

const ISO = /^\d{4}-\d{2}-\d{2}/;
const txt = (v: unknown, max: number): string => String(v ?? "").trim().slice(0, max);

export const somaDias = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Data de hoje em Brasília (YYYY-MM-DD), qualquer que seja o fuso do servidor.
export const hojeBrasilia = (agora: Date = new Date()): string => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(agora);

export function janelaLeitura(modo: Modo, hoje: string): { de: string; ate: string } {
  if (modo === "historico") return { de: somaDias(hoje, -DIAS_LONGO), ate: hoje };
  return { de: somaDias(hoje, -((modo === "rapido" ? DIAS_RAPIDO : DIAS_COMPLETO) - 1)), ate: hoje };
}

// Divide [de, ate] em faixas de no máximo `dias` dias (a carga longa lê e grava faixa por faixa, para não segurar um ano inteiro na memória).
export function faixas(de: string, ate: string, dias = 30): [string, string][] {
  const out: [string, string][] = [];
  for (let ini = de; ini <= ate; ini = somaDias(ini, dias)) { const fim = somaDias(ini, dias - 1); out.push([ini, fim < ate ? fim : ate]); }
  return out;
}

// Só entra na Jornada o exame que cai na janela dos cartões (anteontem até daqui a 1 ano).
export const dentroDosCartoes = (dataExame: string, hoje: string): boolean => {
  const dia = dataExame.slice(0, 10);
  return dia >= somaDias(hoje, -CARTOES_ATRAS) && dia <= somaDias(hoje, CARTOES_FRENTE);
};

const sha256Hex = async (texto: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto)))].map((b) => b.toString(16).padStart(2, "0")).join("");

// Mesma conta de public.jornada_conversa_do_card: SHA-256 em hexadecimal de (8 últimos dígitos + segredo). Sem 8 dígitos, não há marca.
export async function chaveFone(fone: unknown, segredo: string): Promise<string> {
  const digitos = String(fone ?? "").replace(/\D/g, "");
  if (digitos.length < 8) return "";
  return sha256Hex(digitos.slice(-8) + segredo);
}

// Nome sem acento, em maiúsculas, só letras/números e espaço simples (para a mesma pessoa dar sempre a mesma chave).
export const normNome = (v: unknown): string =>
  String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

// Marcação SEM prontuário no Klingo (cerca de 1 em cada 5): a chave do paciente passa a ser "n:" + hash(nome + últimos 8 dígitos do telefone + segredo).
// Com o segredo no hash, a chave não dá para refazer a partir de um nome conhecido. Sem prontuário e sem nome, não há como identificar: a linha é descartada.
export async function chavePaciente(r: Row, segredo: string, L: Layout = LAYOUT_CRIACAO): Promise<string> {
  const prontuario = txt(r[L.pront], 40);
  if (prontuario) return prontuario;
  const nome = normNome(r[L.nome]);
  if (!nome) return "";
  const fone = String(r[L.cel] ?? "").replace(/\D/g, "").slice(-8) || String(r[L.tel] ?? "").replace(/\D/g, "").slice(-8);
  return "n:" + (await sha256Hex(`${nome}|${fone}|${segredo}`)).slice(0, 24);
}

// Check-in do Klingo -> "AAAA-MM-DD HH:MM:SS" (hora de Brasília). Aceita ISO ("2026-11-16 07:50:00", com T ou sem segundos) e o formato da planilha ("16/11/2026 07:50").
// Vazio = sem check-in. Texto que não é data = inválido (conta no resumo; nunca é gravado).
export function lerCheckin(v: unknown): { iso: string; invalido: boolean } {
  const t = String(v ?? "").trim();
  if (!t) return { iso: "", invalido: false };
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(t);
  if (m) return { iso: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] ?? "00"}`, invalido: false };
  m = /^(\d{2})\/(\d{2})\/(\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(t);
  if (m) return { iso: `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}:${m[6] ?? "00"}`, invalido: false };
  return { iso: "", invalido: true };
}

// Uma linha do relatório -> uma linha enxuta para o banco. null = linha sem id, sem como identificar o paciente ou sem data do exame (não serve).
export async function mapearLinha(r: Row, segredo: string, L: Layout = LAYOUT_CRIACAO): Promise<LinhaLote | null> {
  const m = txt(r[L.m], 40), d = txt(r[L.d], 30);
  if (!m || !ISO.test(d)) return null;
  const p = await chavePaciente(r, segredo, L);
  if (!p) return null;
  const e = txt(r[L.em], 30);
  const linha: LinhaLote = {
    m, a: txt(r[L.a], 40), p, n: txt(r[L.nome], 120),
    f: (await chaveFone(r[L.cel], segredo)) || (await chaveFone(r[L.tel], segredo)),
    x: txt(r[L.proc], 200), o: txt(r[L.oper], 80), u: txt(r[L.unid], 120),
    e: ISO.test(e) ? e : "", d,
    s: txt(r[L.status], 20), t: txt(r[L.atend], 3), r: txt(r[L.motivo], 120), c: txt(r[L.conf], 40),
  };
  // Sem a coluna do check-in no layout (ex.: #13825), a chave 'k' nem é enviada: o banco não mexe no que já tinha.
  if (L.checkin) linha.k = lerCheckin(r[L.checkin]).iso;
  // Profissional (09/12/2026): ajuda a ligar a marcação feita à mão no Klingo ao pedido do paciente. Sem a coluna, 'q' nem é enviada.
  if (L.prof) linha.q = txt(r[L.prof], 120);
  return linha;
}

// Por que uma linha não serve (só o motivo, nunca o conteúdo): ajuda a ver, sem expor paciente, o que o relatório traz de estranho.
export type Descartes = { sem_id: number; sem_data: number; sem_identificacao: number };
export function motivoDescarte(r: Row, L: Layout = LAYOUT_CRIACAO): keyof Descartes | null {
  if (!txt(r[L.m], 40)) return "sem_id";
  if (!ISO.test(txt(r[L.d], 30))) return "sem_data";
  if (!txt(r[L.pront], 40) && !normNome(r[L.nome])) return "sem_identificacao";
  return null;
}

// Mapeia, descarta o que não serve, tira repetidas (a mesma marcação duas vezes: vale a última) e mantém só a janela dos cartões.
// "semProntuario" conta as linhas que ficaram com a chave por nome (n:...), só para o resumo.
export async function prepararLinhas(linhas: Row[], segredo: string, hoje: string, L: Layout = LAYOUT_CRIACAO): Promise<{ linhas: LinhaLote[]; descartadas: number; descartes: Descartes; fora: number; semProntuario: number; checkinLidos: number; checkinInvalidos: number }> {
  const porId = new Map<string, LinhaLote>();
  const descartes: Descartes = { sem_id: 0, sem_data: 0, sem_identificacao: 0 };
  let descartadas = 0, fora = 0, semProntuario = 0, checkinLidos = 0, checkinInvalidos = 0;
  for (const r of linhas) {
    const motivo = motivoDescarte(r, L);
    if (motivo) { descartes[motivo]++; descartadas++; continue; }
    const l = (await mapearLinha(r, segredo, L))!;
    if (!dentroDosCartoes(l.d, hoje)) { fora++; continue; }
    if (l.p.startsWith("n:")) semProntuario++;
    if (L.checkin) { const c = lerCheckin(r[L.checkin]); if (c.iso) checkinLidos++; else if (c.invalido) checkinInvalidos++; }
    porId.set(l.m, l);
  }
  return { linhas: [...porId.values()], descartadas, descartes, fora, semProntuario, checkinLidos, checkinInvalidos };
}

// Trava contra mudança de colunas no relatório: "Atendido" só pode ser S, N ou vazio e "Status" só Aberta/Cancelada/Bloqueada. Se muitas linhas fugirem disso, o relatório mudou de ordem:
// é melhor parar a leitura (e avisar pelo erro) do que gravar telefone no lugar de "Atendido" e criar pacientes duplicados. Só conta e devolve o motivo: nunca o conteúdo.
export function layoutSuspeito(linhas: Row[], L: Layout): string | null {
  if (linhas.length < 20) return null;
  let atendRuim = 0, statusRuim = 0;
  for (const r of linhas) {
    if (!/^(S|N|)$/i.test(txt(r[L.atend], 10))) atendRuim++;
    if (!/^(aberta|cancelada|bloqueada)$/i.test(txt(r[L.status], 20))) statusRuim++;
  }
  const limite = linhas.length * 0.02;
  if (atendRuim > limite) return `Layout do relatório mudou: ${atendRuim} de ${linhas.length} linhas com "Atendido" fora de S/N na ${L.atend}`;
  if (statusRuim > limite) return `Layout do relatório mudou: ${statusRuim} de ${linhas.length} linhas com "Status" inesperado na ${L.status}`;
  return null;
}

// Trava contra o "Id da Marcação" repetido (14/12/2026): se a coluna do id passa a trazer o mesmo valor em quase toda linha (ex.: "1"), as marcações se sobrescrevem
// no banco (a última vence) e nenhuma marcação nova entra, sem erro nenhum. Cada marcação tem um id próprio: com 20 linhas ou mais, menos da metade de ids diferentes
// é sinal de coluna errada. Devolve o motivo (só contagens, o título e o nome das colunas e o valor repetido, que é um id; nunca nome ou telefone) ou null.
export function idsRepetidos(linhas: Row[], L: Layout, colunas?: Coluna[]): string | null {
  if (linhas.length < 20) return null;
  const vezes = new Map<string, number>();
  for (const r of linhas) { const id = txt(r[L.m], 40); if (id) vezes.set(id, (vezes.get(id) ?? 0) + 1); }
  const comId = [...vezes.values()].reduce((a, b) => a + b, 0);
  if (comId < 20 || vezes.size >= comId * 0.5) return null;
  const [valor, qtd] = [...vezes.entries()].sort((a, b) => b[1] - a[1])[0];
  const titulo = TITULOS_EXAME.m;
  const iguais = (colunas ?? []).filter((c) => normTitulo(c?.title) === normTitulo(titulo)).map((c) => String(c?.name ?? "").slice(0, 12));
  const onde = iguais.length ? `; o título "${titulo}" está em: ${iguais.join(", ")}` : "";
  return `Ids de marcação repetidos: ${comId} linhas com só ${vezes.size} ids diferentes na ${L.m} (o mais comum, "${valor.slice(0, 12)}", aparece ${qtd} vezes)${onde}. Confira a coluna "${titulo}" do relatório no Klingo`;
}

// Se a coluna "Check-In - Data" deixar de ter data (ordem trocada, título errado), não manda 'k' para o banco: o check-in fica como estava e o resto da Jornada segue.
export function checkinSuspeito(lidos: number, invalidos: number): boolean {
  return invalidos >= 20 && invalidos > (lidos + invalidos) * 0.2;
}

export function emLotes<T>(itens: T[], tamanho: number): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho));
  return lotes;
}

export const modoValido = (v: unknown): Modo => (v === "completo" ? "completo" : v === "historico" ? "historico" : "rapido");
export const filtroValido = (v: unknown): Filtro => (v === "exame" ? "exame" : "criacao");
// Id de relatório do Klingo: só dígitos (vem da config; nunca vai cru para a URL).
export const relatorioValido = (v: unknown): string => (/^\d{1,8}$/.test(String(v ?? "").trim()) ? String(v).trim() : "13825");

// Consultas JÁ ATENDIDAS (Atendido = S) com o nome do profissional: base da regra "primeira consulta só com atendente". Só prontuário de verdade (a chave por nome "n:" fica de fora),
// só linhas com profissional e data. Nada de nome, telefone ou valor. Serve de qualquer data (inclusive as que a Jornada não mostra).
export type ConsultaFeita = { m: string; p: string; q: string; x: string; d: string };
export function consultasFeitas(linhas: Row[], L: Layout): ConsultaFeita[] {
  if (!L.prof) return [];
  const porId = new Map<string, ConsultaFeita>();
  for (const r of linhas) {
    if (!/^S$/i.test(txt(r[L.atend], 3))) continue;
    if (/^cancelada$/i.test(txt(r[L.status], 20))) continue;
    const m = txt(r[L.m], 40), p = txt(r[L.pront], 40), q = txt(r[L.prof], 120), d = txt(r[L.d], 30);
    if (!m || !p || !q || !ISO.test(d)) continue;
    porId.set(m, { m, p, q, x: txt(r[L.proc], 200), d: d.slice(0, 10) });
  }
  return [...porId.values()];
}
