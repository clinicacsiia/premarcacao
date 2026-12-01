# Autenticação por celular + senha — diagnóstico e plano (01/12/2026)

> Escopo: tela de acesso (`acesso/index.html`), porta do chat (`index.html`), banco (Supabase `webchat-atendimento`, **o mesmo projeto da produção**) e e-mail de códigos.
> Regra de ouro desta entrega: **tudo aditivo**. Nada de `drop`, nada de `delete` em dados de paciente, nenhuma função `app_*` muda de comportamento para quem ainda usa PIN (as poucas mudanças em funções antigas são guardas que só agem sobre sessões e contas do método novo).

## 1. Como era (e o que funciona e fica)

| Peça | Como funciona hoje | Decisão |
|---|---|---|
| Identidade | `app_paciente` (323 cadastros, telefone único, e-mail, CPF, nascimento), `app_filho` (379 dependentes ligados ao responsável), `app_contato_confianca` | **Preservados sem alteração.** Dependentes continuam pendurados no responsável |
| Credencial | PIN de 4 números (`pin_hash`, bcrypt custo 8), 5 erros → bloqueio de 1 min, depois 15 min, depois 1 h | PIN é **aposentado** conta a conta (ver §4) |
| Sessão | Código do aparelho (`app_aparelho`, hash sha256, até 5 aparelhos, 90 dias sem uso) + "desbloqueio" de 30 min renovado a cada uso; todo o resto do sistema (chat, marcação, `pre-marcacao-klingo`) só pergunta "o aparelho está desbloqueado?" | **Reaproveitada.** O método novo abre a mesma sessão, então nada do resto precisa mudar |
| Confirmação de e-mail | Código de 6 números enviado por e-mail (`app_codigo_email` + função de borda `app-codigo-enviar`); a atendente vê o código no painel quando o e-mail não chega | **Reaproveitada** (mesma tabela e mesmo envio), com finalidades novas |
| Cadastro | celular → nome/nascimento (≥ 18) → filhos → CPF → sexo/mãe → número de confiança → e-mail + código → PIN | Mesmos passos; o PIN vira senha; e-mail passa a ser **sempre** obrigatório; entra o aceite dos termos |
| Visual | Tokens `--csi-*`, cabeçalho com logo e filete azul, cartões, botões de 48 px | **Mantido** (é o mesmo da página principal) |

## 2. Vulnerabilidades encontradas

| # | Achado | Gravidade | Tratamento |
|---|---|---|---|
| V1 | PIN de **4 números** (10 mil combinações) | Alta | Senha ≥ 6 (preferência 8+), lista de senhas comuns/sequências/dados pessoais, bcrypt custo 12 |
| V2 | Trava só **por conta**: não há limite por IP/dispositivo; e a trava permite a um estranho **bloquear a conta alheia** | Média | Trava por telefone **e** por IP (e por aparelho no desbloqueio). Quem está com o aparelho já logado não é afetado por tentativas de fora |
| V3 | Mensagens e respostas que **confirmam se um celular tem cadastro** (`app_pre_cadastro` → `tem_pin`, `telefone_cadastrado`, máscara do e-mail depois de acertar nome+nascimento) | Média | Fluxo novo responde igual exista ou não a conta; o celular já cadastrado recebe um **aviso por e-mail** em vez de um erro |
| V4 | "Esqueci o PIN" com e-mail só quando `app_codigo_email = sim`; se desligar, basta **nome + nascimento** para tomar a conta | Alta | Fluxo novo **sempre** exige o código do e-mail, sem depender da chave |
| V5 | Cadastro novo sem aceite dos termos/privacidade registrado | Média (LGPD) | Aceite obrigatório e registrado (data e versão) |
| V6 | Sessão: 90 dias sem uso, sem teto absoluto; nenhuma reautenticação para operações sensíveis (adicionar número de confiança, remover filho, trocar CPF) | Média | Teto de 90 dias, 30 dias sem uso; senha pedida de novo (janela de 10 min) nessas operações; "encerrar outros aparelhos" |
| V7 | Códigos de e-mail ficam em texto puro e são visíveis à equipe; limite global de 200 pedidos/h pode ser esgotado por um atacante (negar cadastro) | Baixa/Média | Limites por celular, por e-mail e por IP; validade de 15 min nos fluxos novos; texto puro **mantido** (é o plano B da atendente), com apagamento em 3 dias (já existe). Risco residual documentado |
| V8 | Celular **nunca é verificado** (`telefone_verificado_em` vazio nos 323) e não há canal de SMS/WhatsApp para fazê-lo | Média | Confirmação do celular passa a ser registrada (digitado duas vezes + código no e-mail já confirmado). **Não é prova de posse do número**; só um SMS/WhatsApp seria. Registrado como risco residual |
| V9 | Troca do PIN por "esqueci" reativaria um PIN depois de migrar | Alta (para o novo desenho) | Gatilho no banco impede qualquer reescrita do `pin_hash` de quem já foi migrado |
| V10 | Registro de acesso guarda IP puro e posição aproximada | Baixa (LGPD) | Mantido o que já existe (é opcional e com consentimento); o log novo guarda só um **resumo (hash) do IP** e nunca senha, token ou código |

## 3. Decisões de desenho

**Senha:** mínimo 6 (recomendado 8+), máximo 64; aceita letras maiúsculas/minúsculas, números e especiais, acentos e espaços. Recusa: igual ao celular/CPF/nascimento/nome, números em sequência/repetidos, lista de senhas mais comuns no Brasil; com menos de 8 caracteres exige letra **e** número/símbolo. Hash: bcrypt custo 12 (`pgcrypto`), validado só no servidor.

**Proteção contra força bruta (servidor):** por telefone (existindo ou não, para não vazar existência): 5 erros → 1 min, 8 → 5 min, 10 → 15 min, 15+ → 60 min; por IP: 30 erros em 15 min → 15 min. Contadores zeram no acerto e depois de 24 h. Mensagem única: "Celular ou senha incorretos."

**Sessão:** abre o mesmo `app_aparelho`. Inatividade 30 min (renova a cada uso, como hoje) → tela de bloqueio pede só a senha; aparelho dura 30 dias sem uso e no máximo 90 dias; reautenticação (10 min) para trocar senha/celular, números de confiança, remover filho, trocar CPF, encerrar outros aparelhos; "Sair" apaga a sessão no servidor.

**Migração dos usuários antigos (sem prejudicar ninguém):**
1. "Primeiro acesso depois da atualização": celular + PIN (como antes).
2. Validação adicional: **código enviado ao e-mail já confirmado no cadastro** (não é preciso confirmar o e-mail de novo; ele só é o canal). Sem e-mail utilizável → a atendente passa o código.
3. Tela obrigatória: conferir/atualizar dados, **confirmar o celular** (ou trocar por outro livre), aceitar os termos e criar a senha.
4. No mesmo ato (uma transação): grava a senha, **desativa o PIN para sempre** (`pin_hash` vira um valor aleatório que ninguém conhece + `pin_desativado_em`), encerra os outros aparelhos e abre a sessão.
5. Até o passo 3 terminar a sessão é "pendente": o servidor **nega** qualquer dado do paciente (`app_aparelho_validar` recusa).
6. **Prazo:** o PIN deixa de existir em **31/01/2027** (`config.auth_pin_legado_ate`): uma rotina diária desativa todos os PINs restantes e derruba as sessões antigas. Quem não migrou entra por "Esqueci minha senha" (código no e-mail do cadastro) e passa pela mesma tela obrigatória.
7. Chave `auth_exigir_migracao` (padrão **não**): quando ligada, o servidor recusa qualquer sessão de PIN mesmo que alguém chame a API direto. Fica desligada enquanto o chat de produção ainda usa PIN (ver riscos).

**Cenários especiais**
- *Mesmo celular em dois cadastros:* impossível (`UNIQUE`). Dois adultos que dividem um número dividem **um** cadastro; o segundo adulto usa o próprio número ou entra como "número de confiança". A tela explica.
- *Celular trocado:* na migração (depois do código do e-mail) ou depois, em Meus dados (senha + código no e-mail do cadastro). O número novo precisa estar livre; senão a mensagem é genérica ("fale com a clínica").
- *Celular perdido/desativado:* "Esqueci minha senha" funciona pelo e-mail, não pelo celular; depois a pessoa troca o número.
- *Número reaproveitado pela operadora:* quem recebe o número velho não tem a senha nem o e-mail do cadastro anterior.
- *Dependentes:* continuam ligados ao responsável; a migração não toca em `app_filho`; as marcações e conversas seguem pelo mesmo `paciente_id`.
- *Conta antiga (e-mail e senha do chat):* continua sendo importada (`app_conta_antiga_migrar`), agora criando senha em vez de PIN.
- *Recuperação sem acesso ao e-mail:* a atendente confirma a identidade e passa o código (painel > Pendências > Códigos), como já ocorria.

## 4. Banco de dados (arquivo `supabase/auth-senha.sql`)
Novas tabelas: `app_credencial`, `auth_tentativa`, `auth_log`, cópias de segurança `auth_bkp_20261201_*` (sem o `pin_hash`). Novas colunas em `app_paciente` (`pin_desativado_em`, `migrado_em`, `telefone_confirmado_em`, `email_confirmado_em`, `dados_confirmados_em`, `aceite_termos_em/versao`) e em `app_aparelho` (`metodo`, `etapa`, `origem`, `expira_em`, `ocioso_dias`, `reautenticado_ate`). Todas com RLS ligada e sem acesso direto. Funções novas `auth_*` (SECURITY DEFINER, `search_path` vazio). Funções antigas alteradas (cada uma só ganha uma guarda; tudo testado): `app_aparelho_validar`, `app_erro_json`, `app_pin_esqueci` e os cinco pontos sensíveis (`app_confianca_*`, `app_filho_remover`, `app_pessoa_cpf_salvar`).

**Rollback:** reverter a tela (git) basta; o banco novo é inofensivo sem ela. Quem já migrou **não** volta ao PIN (o gatilho e o hash aleatório garantem). Restaurar um backup *da plataforma* anterior à migração reativaria PINs: depois de qualquer restauração, definir `auth_pin_legado_ate` para uma data passada e rodar `select public.auth_encerrar_pin_legado()`.

## 5. Plano de testes
1. SQL no banco real **dentro de transação com ROLLBACK** (sem gravar nada), com cadastros sintéticos: cadastro, login, trava, enumeração, migração completa, recuperação, sessão (ociosidade, expiração, pendente), reautenticação, gatilho do PIN, integridade dos 323 cadastros e 379 filhos.
2. Telas (jsdom + Chromium/Playwright em tela de celular), com o servidor simulado.
3. Fumaça no banco real depois de aplicar: só leituras e tentativas inválidas.
4. Revisão de segurança final e reteste.

## 6. Itens que dependem do dono (fora deste repositório)
- O **chat de produção** (outro repositório) ainda chama `app_login`/`app_desbloquear` com PIN. Quem migrar por aqui perde o PIN **lá**; até o chat de produção adotar o login novo, a recomendação é divulgar a migração só depois dessa publicação, ou aceitar que migrar aqui = usar só celular+senha nos dois lugares.
- Para ligar o servidor "duro" (`auth_exigir_migracao = sim`) e bloquear cadastro por PIN (`app_cadastrar`/`app_pin_criar`) é preciso o chat de produção atualizado.
- SMS/WhatsApp para provar a posse do celular (não há canal hoje).
