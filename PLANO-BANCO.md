# Plano de correção e segurança do banco (Supabase `nrvuynjwcgwpjdptkiay`)

Base: investigação de 08/12/2026 (logs das últimas 24 h, advisors do Supabase, `pg_cron`, `pg_net`, grants, policies e código de Edge Functions).
**Nada foi alterado no banco nem nas funções.** Os SQLs abaixo são propostas; cada fase deve ser aplicada e testada separadamente.

## 1. O que a investigação mostrou

| # | Achado | Gravidade | Situação |
|---|--------|-----------|----------|
| A | `sync-jornada-klingo` respondeu 502 por ~10 h (03:09–12:xx UTC, 1 falha a cada 10 min), depois voltou ao normal | Média | Resolvido sozinho; causa exata não confirmada (ver 2.1) |
| B | 48 chamadas do `pg_net` estouraram o timeout de 120 s nas últimas 7 h (jobs de cron para Edge Functions) | Média | Ativo, intermitente |
| C | `paciente_klingo_ligar_pendentes()` pode ser executada por `anon` sem login; dispara até 200 consultas ao Klingo por chamada | **Alta** | Aberto |
| D | `anon` tem `INSERT/UPDATE/DELETE/TRUNCATE` em ~57 tabelas e nas views `v_agendamento_aberto` e `v_remarcacao_pendente` (inclui `pacientes`, `pre_agendamentos`). Hoje só o RLS impede o uso | **Alta** (defesa em camada única) | Aberto |
| E | 113 funções `SECURITY DEFINER` executáveis por `anon` e 326 por `authenticated`. A maioria é o app/chat do paciente e se protege por token, mas `ia_*`, `fila_emitir_token` e outras dependem só de um segredo compartilhado, sem limite de tentativas | Média | Aberto |
| F | Proteção contra senhas vazadas desligada no Auth | Baixa/Média | Aberto |
| G | `cron.job_run_details` com 83 mil linhas (33 MB) e crescendo ~17 mil/dia; sem limpeza | Baixa | Aberto |
| H | 36 das 39 Edge Functions não estão no repositório; 4 são de teste/diagnóstico em produção (`diag-relatorio-15162`, `klingo-teste-api`, `klingo-preco-teste`, `teste-reserva-klingo`) | Média | Aberto |
| I | `pin_obrigatorio` registrado como ERROR do Postgres e 400 no REST (6 vezes) | Baixa | Comportamento esperado, só gera ruído |
| J | 37 FKs sem índice, 1 tabela sem PK (`agenda_ao_vivo_pedido`), 9 índices sem uso | Baixa | Aberto |
| K | 7 erros de SQL de esquema (colunas/tabelas inexistentes) às 04–05 UTC | Info | Vieram de consultas executadas via MCP (`source: POST /mcp`), não de usuários |

O que está saudável: todas as 40 tarefas do `pg_cron` terminaram com sucesso; RLS ligado em todas as tabelas do `public`; nenhuma função `SECURITY DEFINER` sem `search_path` fixo; `klingo_falhas = 0`; API do Klingo OK nas últimas checagens; nenhum ERROR/FATAL real do Postgres fora os listados.

## 2. Diagnóstico dos problemas ativos

### 2.1 502 em `sync-jornada-klingo`
- A função devolve 502 para **qualquer** exceção (erro de rede com o Klingo, relatório vazio na leitura "completo", coluna renomeada, banco recusando lote).
- Quando falha, `jornada_klingo_falha` aumenta o contador e o intervalo de nova tentativa sobe de 30 s para 10 min. Isso explica as ~6 falhas/hora.
- O texto do erro fica só em `jornada_sync_estado.klingo_erro` e é apagado quando a próxima leitura dá certo. **Por isso a causa da madrugada não pôde ser recuperada.**
- Um dos 502 posteriores (20:34 UTC) teve causa conhecida: `http2 error` de conexão com `api-externa.klingo.app`.
- A falha começou às 03:09 UTC, logo depois da virada do dia em Brasília (03:00 UTC). Vale checar se a janela `hoje..hoje+365` ou o limite de ~12 meses do Klingo tem relação.
- Impacto: a Jornada ficou ~10 h sem sincronizar com o Klingo.

### 2.2 Timeouts do `pg_net` (120 s)
- Os timeouts aparecem às :00, :10, :15, :25, :30, :40, :45, :55, que coincidem com os jobs `agenda-ocupacao`, `agenda-revisar`, `sync-catalogo-klingo` e `jornada-klingo-30s`.
- Hipótese: chamadas ao Klingo ou à Edge Function ficam presas até 120 s, enquanto novas chamadas continuam sendo disparadas. `net._http_response` guarda só ~6 h, então não há histórico para confirmar.

## 3. Plano de ação

### Fase 0: observabilidade (primeiro, é barato e destrava as outras)
1. Criar tabela `klingo_sync_falha_log` (hora, função, mensagem curta, modo) e fazer `jornada_klingo_falha` gravar nela, mantendo 30 dias.
2. Na Edge Function, devolver 502 só para falha do Klingo, 500 para erro interno, e registrar a classe do erro (`rede`, `relatorio_vazio`, `layout`, `banco`).
3. Gravar uma amostra diária de `net._http_response` (timeouts por hora) em uma tabela própria.
4. Criar alerta: `klingo_falhas >= 3` ou `klingo_completo_em` mais antigo que 30 min em horário de expediente (pode usar `equipe_notificacao`, que já existe).

### Fase 1: fechar o que é de risco alto (impacto baixo no app)
```sql
-- C. função de rotina não deve ser pública
revoke execute on function public.paciente_klingo_ligar_pendentes() from public, anon, authenticated;

-- D. anon nunca deve escrever em tabelas/views (RLS continua, mas passa a ter 2ª barreira)
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from anon;
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from authenticated;  -- reconceder só onde o painel escreve direto (ex.: fluxo_texto, pacientes, pre_agendamentos, respostas_prontas)
alter default privileges in schema public revoke all on tables from anon;

-- E. novas funções nascem fechadas
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
```
- **Antes de aplicar:** rodar em branch do Supabase (`create_branch`) e testar painel, chat, app de acesso rápido, pré-marcação e fila. As tabelas em que o painel escreve direto precisam de `grant` explícito para `authenticated` (as policies de UPDATE/INSERT/DELETE listadas hoje: `fluxo_texto`, `pacientes`, `pre_agendamentos`, `respostas_prontas`).
- Manter `grant select` para `anon` apenas em `atendimentos` (policy `atendimentos_paciente_token`).
- Guardar o estado atual de grants antes (`painel_funcao_backup` já é usado para funções; fazer o mesmo para grants).

### Fase 2: reduzir superfície das funções expostas
1. Classificar as 113 funções de `anon` em três grupos e fechar o que não é do app:
   - **Manter para anon** (precisam do paciente sem login): `chat_*`, `app_*`, `pmarc_*`, `pre_marcacao_consultar/registrar/modo`, `checkin_publico`, `fila_estado`, `fila_minha_vez_ticket`, `marcacao_*`, `consulta_medicos`, `login_paciente_ativo`.
   - **Revisar** (aceitam só segredo): `ia_catalogo_carregar`, `ia_pre_agendar`, `fila_emitir_token`. Quem chama é o n8n; se puder usar a chave `service_role`, revogar de `anon`. Se não, adicionar limite de tentativas por IP/minuto e comparação em tempo constante do segredo.
   - **Fechar para anon**: `consulta_config_salvar`, `consultas_config_listar` (admin; já checam `papel_atual()`, mas não precisam estar expostas ao público), `paciente_klingo_ligar_pendentes`, `app_porta` e `app_ativo` se não forem usadas pelo front sem login (confirmar no código antes).
2. Rate limit nas RPCs de autenticação do app (`app_login`, `app_pin_criar`, `app_pin_esqueci`, `app_codigo_pedir`, `app_codigo_validar`): já existe `pin_falhas` com bloqueio crescente; confirmar que também há limite por telefone/IP em `app_codigo_pedir` (evita envio em massa de código por e-mail/SMS).
3. Trocar policies com `roles = {public}` por `to authenticated` (o `papel_atual()` já barra `anon`, mas fica explícito).
4. Para as 213 funções só de `authenticated` que são administrativas (`admin_*`, `*_config_*`, `painel_*`), manter a checagem de `papel_atual()` e revisar caso a caso as que não têm.

### Fase 3: robustez dos jobs (cron e Edge Functions)
1. Limpeza do cron: `delete from cron.job_run_details where end_time < now() - interval '3 days'` agendado diariamente (`cron.schedule`), ou ativar `cron.log_run = off` para os jobs de 15/30 s.
2. Jobs de 15–30 s (`agenda-conferir`, `jornada-klingo-30s`, `klingo-conferir-olho`, `agendamento-reconhecer-klingo`): garantir que não se sobrepõem (hoje `jornada_klingo_agendar` já usa `pg_advisory_xact_lock` e janela de 150 s; replicar nos demais) e reduzir `timeout_milliseconds` de 120000 para ~60000.
3. Em `sync-jornada-klingo`: tentar novamente 1× com espera curta em erro de rede do Klingo antes de registrar falha; comparar `x-sync-key` em tempo constante (como já faz `klingo-webhook`).
4. Criar um segundo "vigia" que reinicia a leitura se `klingo_completo_em` ficar velho demais em horário de expediente.

### Fase 4: higiene e governança
1. Exportar as 36 Edge Functions que não estão no repositório (`supabase functions download`) e versioná-las com o SQL de migração.
2. Remover ou restringir (`verify_jwt = true` e fora do ar) as funções de teste/diagnóstico: `diag-relatorio-15162`, `klingo-teste-api`, `klingo-preco-teste`, `teste-reserva-klingo`, `teste-agenda-klingo`, `teste-opcoes-klingo`, `teste-planos-klingo`.
3. Auditar as ~32 funções com `verify_jwt = false`: cada uma precisa de segredo/token validado no código. Foram lidas 2 (`sync-jornada-klingo`, `klingo-webhook`); as demais ainda não.
4. Ativar a proteção contra senhas vazadas (Auth > Passwords; exige plano Pro) e confirmar MFA para as 3 contas `admin`.
5. Confirmar backups: plano com PITR ligado e um teste de restauração em branch.
6. Índices: criar os 37 índices de FKs, PK em `agenda_ao_vivo_pedido`, revisar os 9 índices sem uso (esperar 30 dias de uso real antes de remover).
7. `pin_obrigatorio`: retornar `jsonb` com erro em vez de `raise exception` para parar de gerar 400/ERROR no log.
8. Rotação do `ia_segredo`: **cuidado.** Ele também é o sal do hash de telefone (`chaveFone`, `chavePaciente`) e do `n:` de pacientes sem prontuário. Trocar o valor quebra o vínculo entre Jornada e chat. Para rotacionar, primeiro separar em dois segredos (um de autenticação de jobs e um de sal de hash).

## 4. Ordem recomendada e critério de pronto
| Ordem | Fase | Esforço | Pronto quando |
|-------|------|---------|---------------|
| 1 | 0 observabilidade | 0,5 dia | próxima falha do Klingo aparece com causa em tabela e gera aviso |
| 2 | 1 grants | 0,5 dia + teste em branch | `anon` sem escrita em tabelas; painel e chat testados |
| 3 | 2 funções expostas | 1–2 dias | lista de funções `anon` reduzida e documentada |
| 4 | 3 jobs | 1 dia | zero timeouts de 120 s por 48 h; `job_run_details` < 5 MB |
| 5 | 4 higiene | contínuo | Edge Functions versionadas, funções de teste removidas |

## 5. Riscos a evitar
- Revogar `EXECUTE` de `anon` em funções do chat/app derruba o atendimento do paciente: testar sempre em branch antes.
- Não rotacionar `ia_segredo` sem separar o sal de hash.
- Aplicar uma fase por vez e guardar o SQL de reversão (`grant` anteriores) junto da migração.
