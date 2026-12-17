#!/usr/bin/env node
// Gera o workflow do n8n (premarcacao-n8n.workflow.json) a partir do código REAL da função de servidor pre-marcacao-klingo (Supabase),
// convertido de TypeScript para JavaScript, mais os nós que o n8n precisa (webhooks, laço de chamadas, respostas, rotinas).
// Uso: node gerar.mjs   (Node 22.13+)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = dirname(fileURLToPath(import.meta.url));
const FN = join(AQUI, "..", "supabase", "functions", "pre-marcacao-klingo");
const lerSrc = (f) => readFileSync(join(AQUI, "src", f), "utf8");

// ---------- 1) TypeScript -> JavaScript (só tira os tipos; a lógica fica igual) ----------
const tirarTipos = (ts) => stripTypeScriptTypes(ts, { mode: "strip" });
let api = tirarTipos(readFileSync(join(FN, "api.ts"), "utf8")).replace(/^export /gm, "");
let idx = readFileSync(join(FN, "index.ts"), "utf8").replace(/^import .*$/gm, "");
const corte = idx.indexOf("Deno.serve(async");
if (corte < 0) throw new Error("não achei o Deno.serve em index.ts");
idx = tirarTipos(idx.slice(0, corte)).replace(/^export /gm, "");
if (!/^const ORIGENS = \["https:\/\/clinicacsiia\.github\.io"\];$/m.test(idx)) throw new Error("linha ORIGENS mudou em index.ts");
idx = idx.replace(/^const ORIGENS = \["https:\/\/clinicacsiia\.github\.io"\];$/m, "const ORIGENS = cfg.ORIGENS;");

const infra = lerSrc("infra.js"), programas = lerSrc("programas.js");

// ---------- 2) código dos nós ----------
const motor = lerSrc("motor-casca.js")
  .replace("/*@INFRA@*/", () => infra).replace("/*@API@*/", () => api).replace("/*@INDEX@*/", () => idx).replace("/*@PROGRAMAS@*/", () => programas);
const preparar = lerSrc("preparar.js"), anexar = lerSrc("anexar.js");

// módulo de teste (as mesmas peças, sem o n8n): os testes originais do repositório rodam em cima dele
mkdirSync(join(AQUI, "testes", ".gerado"), { recursive: true });
writeFileSync(join(AQUI, "testes", ".gerado", "motor_pecas.mjs"),
  `const cfg = { ORIGENS: ["https://clinicacsiia.github.io"], SB_URL: "https://exemplo.supabase.co" };\n${api}\n${idx}\nexport { checarMedico, marcarOuRemarcar, cancelarPaciente, conferirPaciente, cancelarEquipe, agendarEquipe, salvarDados, quandoMs, KlingoErro };\n`);
writeFileSync(join(AQUI, "testes", ".gerado", "codigos.json"), JSON.stringify({ preparar, motor, anexar }));
writeFileSync(join(AQUI, "testes", ".gerado", "api.ts"), 'export { KlingoErro } from "./motor_pecas.mjs";\n');   // alguns testes originais importam o erro do cliente do Klingo
writeFileSync(join(AQUI, "testes", "pecas.test.mjs"), readFileSync(join(AQUI, "..", "testes", "pre-marcacao-klingo.test.mjs"), "utf8").replace("./.gerado/idx_test.ts", "./.gerado/motor_pecas.mjs"));

// ---------- 3) o workflow ----------
const uuid = (s) => { const h = createHash("md5").update(s).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const nos = [], ligacoes = {};
const no = (nome, tipo, versao, x, y, parametros, extra = {}) => { nos.push({ parameters: parametros, id: uuid(nome), name: nome, type: tipo, typeVersion: versao, position: [x, y], ...extra }); return nome; };
const liga = (de, para, saida = 0, entrada = 0) => { ((ligacoes[de] ??= { main: [] }).main[saida] ??= []).push({ node: para, type: "main", index: entrada }); };
const nota = (nome, texto, x, y, w, h, cor = 4) => no(nome, "n8n-nodes-base.stickyNote", 1, x, y, { content: texto, width: w, height: h, color: cor });
const cond = (esq, op) => ({ options: { caseSensitive: true, leftValue: "", typeValidation: "loose" }, conditions: [{ id: uuid("c" + esq + op.operation), leftValue: esq, rightValue: "", operator: op }], combinator: "and" });

// -- entradas (4 endereços do site)
const WEB = [
  ["Webhook marcação (pre-marcacao-klingo)", "premarcacao/klingo", 0],
  ["Webhook horários (teste-agenda-klingo)", "premarcacao/agenda", 1],
  ["Webhook opções (teste-opcoes-klingo)", "premarcacao/opcoes", 2],
  ["Webhook planos (teste-planos-klingo)", "premarcacao/planos", 3],
];
const PREP = "Preparar entrada", MOTOR = "Motor", FIM = "Concluído?", ROTA = "Rotear chamada", ANEXA = "Anexar resposta", RESP = "Responder ao site";
for (const [nome, caminho, i] of WEB) {
  no(nome, "n8n-nodes-base.webhook", 2, 0, 80 + i * 170, { httpMethod: "POST", path: caminho, responseMode: "responseNode", options: { allowedOrigins: "https://clinicacsiia.github.io" } }, { webhookId: uuid("wh" + caminho) });
  liga(nome, PREP);
}
no(PREP, "n8n-nodes-base.code", 2, 330, 250, { mode: "runOnceForAllItems", language: "javaScript", jsCode: preparar });
no(MOTOR, "n8n-nodes-base.code", 2, 620, 250, { mode: "runOnceForAllItems", language: "javaScript", jsCode: motor });
no(FIM, "n8n-nodes-base.if", 2.2, 900, 250, { conditions: cond("={{ $json.done }}", { type: "boolean", operation: "true", singleValue: true }), options: {} });
no(RESP, "n8n-nodes-base.respondToWebhook", 1.1, 1200, 120, { respondWith: "json", responseBody: "={{ $json.corpo }}", options: { responseCode: "={{ $json.status }}", responseHeaders: { entries: [
  { name: "Access-Control-Allow-Origin", value: "={{ $json.cors_origem }}" }, { name: "Vary", value: "Origin" }, { name: "Cache-Control", value: "no-store" },
  { name: "Access-Control-Allow-Headers", value: "content-type, apikey, authorization, x-client-info" }, { name: "Access-Control-Allow-Methods", value: "POST, OPTIONS" }] } } });
liga(PREP, MOTOR); liga(MOTOR, FIM); liga(FIM, RESP, 0); liga(FIM, ROTA, 1);

const regra = (alvo) => ({ conditions: cond("={{ $json.req.alvo }}", { type: "string", operation: "equals" }), renameOutput: true, outputKey: alvo });
const regras = ["klingo", "sb", "auth", "espera"].map((a) => { const r = regra(a); r.conditions.conditions[0].rightValue = a; r.conditions.conditions[0].id = uuid("sw" + a); return r; });
no(ROTA, "n8n-nodes-base.switch", 3.2, 1200, 400, { rules: { values: regras }, options: {} });

const TEXTO = { response: { response: { fullResponse: true, neverError: true, responseFormat: "text" } }, timeout: 30000 };
const temCorpo = "={{ $json.req.corpo !== undefined && $json.req.corpo !== null }}";
const corpoJson = "={{ JSON.stringify($json.req.corpo === undefined ? null : $json.req.corpo) }}";
no("Klingo (API externa)", "n8n-nodes-base.httpRequest", 4.2, 1500, 300, { method: "={{ $json.req.metodo }}", url: "={{ $json.req.url }}", authentication: "genericCredentialType", genericAuthType: "httpHeaderAuth",
  sendHeaders: true, specifyHeaders: "json", jsonHeaders: "={{ JSON.stringify($json.req.sessao ? { Accept: 'application/json', Authorization: 'Bearer ' + $json.req.sessao } : { Accept: 'application/json' }) }}",
  sendBody: temCorpo, contentType: "json", specifyBody: "json", jsonBody: corpoJson, options: TEXTO },
  { credentials: { httpHeaderAuth: { id: "", name: "Klingo X-APP-TOKEN" } }, onError: "continueRegularOutput" });
no("Supabase (banco, service_role)", "n8n-nodes-base.httpRequest", 4.2, 1500, 450, { method: "={{ $json.req.metodo }}", url: "={{ $json.req.url }}", authentication: "predefinedCredentialType", nodeCredentialType: "supabaseApi",
  sendHeaders: true, specifyHeaders: "json", jsonHeaders: "={{ JSON.stringify(Object.assign({ Accept: 'application/json' }, $json.req.headers || {})) }}",
  sendBody: temCorpo, contentType: "json", specifyBody: "json", jsonBody: corpoJson, options: TEXTO },
  { credentials: { supabaseApi: { id: "", name: "Supabase service_role" } }, onError: "continueRegularOutput" });
no("Supabase (login da equipe)", "n8n-nodes-base.httpRequest", 4.2, 1500, 600, { method: "GET", url: "={{ $json.req.url }}", authentication: "genericCredentialType", genericAuthType: "httpHeaderAuth",
  sendHeaders: true, specifyHeaders: "json", jsonHeaders: "={{ JSON.stringify({ Accept: 'application/json', Authorization: 'Bearer ' + $json.req.sessao }) }}", options: TEXTO },
  { credentials: { httpHeaderAuth: { id: "", name: "Supabase apikey (publishable)" } }, onError: "continueRegularOutput" });
no("Esperar", "n8n-nodes-base.wait", 1.1, 1500, 750, { resume: "timeInterval", amount: "={{ Math.max(1, Math.ceil(($json.req.ms || 1000) / 1000)) }}", unit: "seconds" }, { webhookId: uuid("espera") });
liga(ROTA, "Klingo (API externa)", 0); liga(ROTA, "Supabase (banco, service_role)", 1); liga(ROTA, "Supabase (login da equipe)", 2); liga(ROTA, "Esperar", 3);
no(ANEXA, "n8n-nodes-base.code", 2, 1800, 450, { mode: "runOnceForEachItem", language: "javaScript", jsCode: anexar });
for (const n of ["Klingo (API externa)", "Supabase (banco, service_role)", "Supabase (login da equipe)", "Esperar"]) liga(n, ANEXA);
liga(ANEXA, MOTOR);   // fecha o laço

// -- rotinas (desligadas: já rodam no pg_cron do Supabase; ligue só se for desligar o job de lá)
const agenda = (nome, y, campo, valor) => no(nome, "n8n-nodes-base.scheduleTrigger", 1.2, 0, y, { rule: { interval: [campo === "seconds" ? { field: "seconds", secondsInterval: valor } : { field: "minutes", minutesInterval: valor }] } }, { disabled: true });
const rotinaRpc = (nome, y, campo, valor, funcao, corpo) => {
  agenda(nome + " (agenda)", y, campo, valor);
  no(nome, "n8n-nodes-base.httpRequest", 4.2, 330, y, { method: "POST", url: `${"https://nrvuynjwcgwpjdptkiay.supabase.co"}/rest/v1/rpc/${funcao}`, authentication: "predefinedCredentialType", nodeCredentialType: "supabaseApi",
    sendHeaders: true, specifyHeaders: "json", jsonHeaders: "{\"Accept\":\"application/json\"}", sendBody: true, contentType: "json", specifyBody: "json", jsonBody: JSON.stringify(corpo), options: { timeout: 60000 } },
    { credentials: { supabaseApi: { id: "", name: "Supabase service_role" } }, disabled: true });
  liga(nome + " (agenda)", nome);
};
rotinaRpc("Vencer pré-marcações (pre_marcacao_vencer)", 1100, "minutes", 10, "pre_marcacao_vencer", {});
rotinaRpc("Conciliar com o Klingo (pre_marcacao_conciliar_klingo)", 1270, "minutes", 1, "pre_marcacao_conciliar_klingo", { p_aplicar: true });
for (const [nome, y, campo, valor, modoLeitura] of [["Ler marcações do Klingo — rápido (sync-jornada-klingo)", 1440, "seconds", 30, "rapido"], ["Ler marcações do Klingo — completo (sync-jornada-klingo)", 1610, "minutes", 10, "completo"]]) {
  agenda(nome + " (agenda)", y, campo, valor);
  no(nome, "n8n-nodes-base.httpRequest", 4.2, 330, y, { method: "POST", url: "https://nrvuynjwcgwpjdptkiay.supabase.co/functions/v1/sync-jornada-klingo", authentication: "genericCredentialType", genericAuthType: "httpHeaderAuth",
    sendHeaders: true, specifyHeaders: "json", jsonHeaders: "{\"Accept\":\"application/json\"}", sendBody: true, contentType: "json", specifyBody: "json", jsonBody: JSON.stringify({ modo: modoLeitura }), options: { timeout: 120000 } },
    { credentials: { httpHeaderAuth: { id: "", name: "Supabase sync-jornada (x-sync-key)" } }, disabled: true });
  liga(nome + " (agenda)", nome);
}

// -- anotações
nota("Nota: leia primeiro", "## Pré-marcação CSI no n8n\n**O que é:** o servidor da pré-marcação (função `pre-marcacao-klingo` e as 3 de leitura) rodando no n8n. O banco (regras, config, painel) continua no Supabase.\n\n**Antes de ativar:** crie as credenciais (veja o LEIAME-n8n.md), confira `CFG` no nó *Preparar entrada* e **ative** o workflow.\n\n**Privacidade:** execuções NÃO são salvas (CPF e nascimento passam por aqui). Não ligue o salvamento em produção.", -20, -260, 520, 250, 7);
nota("Nota: como o laço funciona", "Cada chamada ao Klingo/Supabase é feita por um nó HTTP e anotada num diário. O nó **Motor** roda a lógica de novo do começo, usando o diário, até acabar. Por isso as regras são o mesmo código da função original.\n\n**Motor → Concluído? → (não) Rotear → HTTP → Anexar → Motor**", 600, -260, 620, 200, 6);
nota("Nota: rotinas desligadas", "Estas 4 rotinas **já existem no pg_cron do Supabase** (`pre-marcacao-vigia`, `pre-marcacao-conciliar`, `jornada-klingo-30s`). Estão desligadas aqui para não rodar duas vezes e gastar execuções do n8n. Ligue só ao desligar o job correspondente lá.", -20, 1000, 520, 110, 2);

const workflow = {
  name: "Pré-marcação CSI (servidor no n8n)", nodes: nos, connections: ligacoes, active: false,
  settings: { executionOrder: "v1", saveDataSuccessExecution: "none", saveDataErrorExecution: "none", saveManualExecutions: false, saveExecutionProgress: false, executionTimeout: 150, timezone: "America/Bahia" },
  pinData: {}, tags: [], meta: { templateCredsSetupCompleted: false },
};
writeFileSync(join(AQUI, "premarcacao-n8n.workflow.json"), JSON.stringify(workflow, null, 2));
console.log(`workflow gerado: ${nos.length} nós, motor com ${motor.length} caracteres`);
