# Pré-marcação CSI no n8n

Arquivo para importar: **`premarcacao-n8n.workflow.json`** (n8n: *Workflows → Import from file*).

## O que é (e o que não é)
O workflow é o **servidor da pré-marcação** rodando no n8n: as 4 funções do Supabase que o site chama passam a ser 4 webhooks.

| Função do Supabase | Webhook no n8n | O que faz |
|---|---|---|
| `pre-marcacao-klingo` | `POST /webhook/premarcacao/klingo` | marcar, remarcar, cancelar, conferir, checar médico, salvar sexo/mãe, e as ações da equipe (agendar/cancelar no Klingo) |
| `teste-agenda-klingo` | `POST /webhook/premarcacao/agenda` | horários ao vivo do Klingo (só leitura) |
| `teste-opcoes-klingo` | `POST /webhook/premarcacao/opcoes` | convênios ativos e consultas que a API oferece |
| `teste-planos-klingo` | `POST /webhook/premarcacao/planos` | planos reais de cada convênio, com busca |

**Continua no Supabase** (o n8n só chama): o banco, as regras escritas em SQL (`pre_marcacao_regras`, `primeira_consulta_checar`, `medico_restricoes_checar`, limites por dia/turno, blocos por médica), a config, o painel da equipe, `pre_marcacao_registrar`/`consultar`/`listar`, o acesso rápido (PIN) e o `sync-jornada-klingo` (leitura do relatório 14359). **Continua no site (GitHub Pages):** todas as telas do paciente e do painel; o WhatsApp é aberto no celular do paciente (nenhum sistema envia).

## Como as regras foram passadas (nada reescrito à mão)
O nó **Motor** contém o código **real** de `supabase/functions/pre-marcacao-klingo/{index,api}.ts`, só com os tipos TypeScript removidos. Por isso valem as mesmas regras:
- ambiente de teste ligado = não marca (`pre_marcacao_modo`); antecedência mínima (24 h), prazo de cancelar/remarcar (24 h) e máximo de 2 remarcações, todos vindos do banco;
- identidade pelo cadastro do acesso rápido + PIN destravado (CPF e nascimento **nunca** vêm do navegador); confere CPF + nascimento no Klingo antes e depois do login; CPF repetido / ausente / divergente;
- paciente novo: sexo e mãe, pré-cadastro com marca por CPF, teto de 40 por dia, resposta perdida nunca registra de novo;
- primeira consulta (Geanne, Lívia, Ludmila): 365 dias, 1 ou 2 blocos seguidos por médica, RN até 28 dias, 2º bloco que falha desfaz o 1º, limite por dia/turno (`lotados`);
- retorno recente (30 dias, conta também o já marcado e não feito); restrições por médica (idade, só particular, convênios, 10 dias dos planos Unimed, 1 paciente por convênio/dia da Geanne, aviso do retorno pago da Ludmila);
- consultas extras só da pré-marcação (cardio, gastro, ortopediatra); reserva → marca; resposta perdida = "incerto" (reconcilia por `premarc-<protocolo>`, nunca marca de novo); nunca fica meio horário;
- cota global e 429 do Klingo; nenhum corpo de erro do Klingo, CPF ou token sai na resposta.

**Testes:** `node gerar.mjs` e depois, em `testes/`:
```
node --no-warnings --experimental-strip-types pecas.test.mjs   # os 94 testes originais do repositório, rodando no código convertido
node --no-warnings laco.test.mjs                                # 24 testes do laço do n8n (webhooks, replay, Supabase/Klingo de mentira)
```
Resultado em 17/12/2026: 94 e 24 passaram. **Não foi executado dentro de um n8n de verdade** (não tive acesso à sua instância): veja "Conferir no primeiro uso".

## Como o laço funciona
Cada ida ao Klingo/Supabase é um nó HTTP e fica anotada num diário. O **Motor** roda a lógica do começo a cada volta, usando o diário, e pede a próxima chamada: `Motor → Concluído? → Rotear → HTTP → Anexar → Motor`. Uma requisição do paciente = **1 execução** do n8n.

## Passo a passo
1. **Credenciais** (Credentials → New):
   - `Klingo X-APP-TOKEN` — tipo *Header Auth*, nome `X-APP-TOKEN`, valor = o `KLINGO_APP_TOKEN` do Supabase;
   - `Supabase service_role` — tipo *Supabase API*, host `https://nrvuynjwcgwpjdptkiay.supabase.co`, chave service_role;
   - `Supabase apikey (publishable)` — *Header Auth*, nome `apikey`, valor = a chave publicável (usada só para conferir o login da equipe);
   - `Supabase sync-jornada (x-sync-key)` — *Header Auth*, nome `x-sync-key`, valor = `config.ia_segredo` (só se for usar a rotina opcional).
2. Importe o JSON, abra cada nó HTTP e escolha a credencial. Confira `CFG` no topo do nó **Preparar entrada** (URL do Supabase e origens permitidas).
3. **Ative** o workflow. As URLs de produção são `https://csitechia.app.n8n.cloud/webhook/premarcacao/...`.
4. Teste com o ambiente de teste **ligado** no painel (nada é marcado de verdade) antes de apontar o site.
5. No site, trocar em `integracao-simulada.js` as 4 URLs `…/functions/v1/<função>` (`FN_KLINGO`, `FN`, `FN_OPCOES`, `FN_PLANOS`) pelas do n8n, e subir a versão (`csi-versao`). O painel (`painel/painel.js`, linhas ~373, ~391 e ~764) chama `teste-opcoes-klingo`, `teste-agenda-klingo` e `pre-marcacao-klingo` (agendar/cancelar no Klingo): trocar lá também. Só então desligue/ignore as funções do Supabase.

## Rotinas (4 nós, **desligados**)
`pre_marcacao_vencer` (10 min), `pre_marcacao_conciliar_klingo` (1 min) e a leitura do Klingo (`sync-jornada-klingo`, 30 s e 10 min) **já rodam no pg_cron do Supabase** (`pre-marcacao-vigia`, `pre-marcacao-conciliar`, `jornada-klingo-30s`). Ligá-las aqui roda tudo em dobro e gasta execuções do plano. Ligue só ao desligar o job de lá.

## Privacidade (LGPD)
Pelo n8n passam CPF, nascimento e o código do aparelho. O workflow já vem com **salvar execuções desligado** (`saveDataSuccessExecution/ErrorExecution = none`). Não religue em produção. O webhook só atende o `Origin` da lista `CFG.ORIGENS`.

## Diferenças em relação às funções do Supabase
- O limite por IP e o cache curto (agenda 15 s, opções 30 s) ficam na "memória do workflow" (static data) e só valem com o workflow **ativo** (em teste manual não persistem). Planos não têm cache (a lista vem do banco a cada vez).
- A contagem diária de pré-cadastros novos lê até 1000 linhas e conta (o teto é 40).
- A espera da cota do Klingo usa o nó *Wait* (mínimo 1 s) em vez de `setTimeout`.
- O n8n não repete o `OPTIONS` da função: o preflight de CORS é feito pela opção *Allowed Origins* do nó Webhook.

## Conferir no primeiro uso (não deu para testar no n8n real)
1. O nó HTTP aceita `method`/`sendBody` por expressão e devolve `statusCode/headers/body` (opção *Include Response Headers and Status*); se a sua versão do n8n devolver outro formato, ajuste só o nó **Anexar resposta**.
2. `$('Motor').item` no nó Anexar acha o item certo dentro do laço (padrão do n8n); se aparecer "Paired item data unavailable", me avise.
3. O preflight do navegador (CORS) responde com o `Origin` do site.
4. A versão publicada no Supabase é a **17**; o repositório documenta a v1.7 (versão 15). O JSON foi gerado do código do **repositório**. Se alguém mexeu na função publicada fora do repositório, baixe a atual para `supabase/functions/pre-marcacao-klingo/` e rode `node gerar.mjs` de novo.
5. **Primeira marcação real:** com o teste desligado, faça com um paciente de teste combinado e cancele em seguida (a clínica nunca marcou de verdade em ambiente de teste do Klingo).

Para regerar o JSON depois de mudar qualquer regra no repositório: `node gerar.mjs` (precisa do Node 22.13+).
