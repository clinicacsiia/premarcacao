# Agente de IA no n8n: pais que marcam consulta para 1 ou 2 filhos

Documento de passagem para o **Claude in Chrome** configurar o n8n da clínica (`csitechia.app.n8n.cloud`).
Levantado em 18/12/2026 lendo o código do repositório `clinicacsiia/premarcacao` e a estrutura do banco `webchat-atendimento` (Supabase). Só números agregados foram consultados; nenhum dado de paciente está neste texto.

> **Leia primeiro (3 avisos que mudam o plano)**
> 1. **O sistema NÃO usa CPF para o pai entrar.** O acesso rápido é **celular + PIN de 4 dígitos**. O CPF do responsável existe no cadastro, mas serve só para o Klingo. Na IA, o pai será reconhecido pelo **número do WhatsApp** e **confirmado pelo CPF** que ele digitar.
> 2. **Hoje o n8n não consegue marcar direto no Klingo.** A função `pre-marcacao-klingo` só aceita quem tem o código do aparelho com o PIN destravado e nunca recebe CPF de fora. Sem mexer no servidor, a IA consegue **criar pré-marcações** (a equipe confirma). Marcação direta pela IA exige uma ação nova no servidor (seção 7), que **não foi criada**.
> 3. **O MCP do n8n não conectou nesta sessão** e a API do n8n devolveu 401 sem chave. Nada foi alterado no n8n.

---

## 1. Como o programa guarda pais e filhos

| Tabela | Papel | Campos que importam |
|---|---|---|
| `app_paciente` | **O responsável (pai/mãe)**, dono da conta | `id`, `telefone` (só dígitos, é a chave de login), `nome`, `nascimento`, `cpf`, `email`, `sexo`, `mae`, `pin_hash` |
| `app_filho` | **Cada criança**, ligada ao responsável | `id`, `responsavel_id` → `app_paciente.id`, `nome`, `nascimento`, `cpf`, `sexo`, `mae`, `removido_em` (nulo = ativa) |
| `pre_marcacao` | Cada **pedido** (pré-marcação ou marcação) | `protocolo`, `tipo_ident` (`filho` ou `proprio`), `nome_paciente`, `responsavel`, `telefone`, `consulta`, `convenio`, `plano`, `medico`, `horario_data`, `horario_hora`, `situacao`, `fila`, `vence_em` |
| `pre_marcacao_real` | Marcação **de verdade** no Klingo | `protocolo`, `titular_id`, `filho_id` (nulo = o próprio responsável), `voucher`, `data`, `hora`, `profissional`, `estado` (`marcado`/`cancelado`), `remarcacoes` |

Regras do modelo:
- **Um responsável tem 0 ou mais filhos.** O próprio responsável também pode ser paciente (`filho_id` nulo).
- **Cada pedido é de UMA pessoa.** Não existe "pedido de dois filhos": duas crianças = **dois pedidos**, cada um com protocolo, consulta, horário e prazo próprios. A tela atual também funciona assim (escolhe quem será atendido, marca, e repete para o irmão).
- **Cada pessoa precisa do próprio CPF** para marcar direto (o Klingo só acha o paciente por CPF + nascimento). Se a criança não tem CPF, usa o do responsável ou o CPF repete entre irmãos, a marcação direta é bloqueada e vira pré-marcação (`sem_cpf`, `cpf_repetido`, `sem_cpf_proprio`, `nao_confere`).
- Mesmo CPF em **contas diferentes** é legítimo (pai e mãe cadastrados separados, cada um com os mesmos filhos).
- Existe também "pessoas de confiança" (`app_contato_confianca`): outra pessoa (avó, tio) que vê as marcações do responsável depois de aceitar um código. A IA pode receber mensagem de uma dessas pessoas; tratar como **caso a escalar para humano** na primeira versão.

## 2. Números reais hoje (18/12/2026)

| | |
|---|---|
| Responsáveis cadastrados | 476 (todos com CPF) |
| Com 1 filho | 362 · Com 2 filhos: **86** · Com 3 ou mais: 9 · Sem filho: 19 |
| Crianças ativas | 561 · **sem CPF: 80** |
| Pedidos de pré-marcação | 134, sendo **128 para filho** e só 6 do próprio adulto |
| Pais com mais de um pedido | 25 de 100 telefones (21 com 2, 3 com 4, 1 com 5) |
| Marcações reais no Klingo | 50 |

Leitura: **~20% dos pais têm 2+ filhos e ~25% dos que pedem fazem mais de um pedido**. A IA tem que tratar "um pai, vários filhos, vários pedidos" como o caso normal, não como exceção.

## 3. O que o paciente faz hoje (para a IA copiar a ordem)

1. Entra (celular + PIN) e **escolhe quem será atendido** (ele ou um filho).
2. Escolhe a **consulta** (pediatra, cirurgia pediátrica, ortopediatra, endocrinopediatra, gastropediatra, neuropediatra, pediátrica pré-natal).
3. Escolhe a **médica** ou "tanto faz".
4. **Pagamento**: Particular ou Convênio (convênio → plano; "não sei" vira pré-marcação). Carteirinha (foto) opcional.
5. Escolhe o **horário** (horários reais do Klingo) ou, se não der, a **pré-marcação** com período e dias desejados.
6. Aceita as condições (cancelar/remarcar) e confirma. Resultado: **MARCAÇÃO confirmada** ou **PRÉ-MARCAÇÃO registrada**, com protocolo.
7. Pré-marcação só se conclui quando o pai **envia a mensagem pelo WhatsApp** da clínica dentro do prazo (padrão 24 h; `config.pre_marcacao_prazo_horas`). Sem isso o pedido vence.

## 4. Regras da clínica que a IA precisa respeitar

Todas já são aplicadas pelo servidor; a IA deve **explicar e oferecer alternativa**, não tentar contornar.

- **Antecedência mínima**: 24 h (`pre_marcacao_antecedencia_horas`).
- **Cancelar/remarcar**: até 24 h antes (menos que isso só por telefone); **máximo 2 remarcações** por pedido.
- **Primeira consulta só com atendente** para as médicas da lista `primeira_consulta_medicas`; **retorno recente** (mesma especialidade em até `retorno_dias_limite` dias entre a última consulta e a data pretendida) tem regra própria.
- **Quantos horários ocupa**: a primeira consulta da Dra. Lívia ocupa 2 blocos seguidos, a da Dra. Ludmila 2 só no neuropediatra/pré-natal, a da Dra. Geanne 1. O campo `par` da função de horários diz se existe o bloco seguinte.
- **Limite de primeiras consultas** por dia ou por turno por médica (Geanne 2 por dia, Lívia 2 por turno) e **1 por convênio/dia** para a Geanne; `checar_medico` devolve `lotados`.
- **Restrições por médica** (`config.medico_restricoes`): idade, só Particular (Dra. Ludmila), convênios atendidos (CNU/Promédica só Linley e Maira), autorização prévia com X dias de antecedência.
- **Convênio inativo** não marca; **plano não resolvido** vira pré-marcação.
- **Duas crianças no mesmo dia**: cada uma passa pelas regras **sozinha**. A IA nunca promete horários colados; propõe e confere os dois.

As regras completas e as respostas da clínica estão em `LEIAME.md` (seções de 16/12/2026) e em `supabase/pre-marcacao-regras-*.sql`.

## 5. Como a IA deve conversar (comportamento esperado)

**Identificação (pai pelo WhatsApp):**
1. O n8n recebe o telefone do remetente. Normalizar para só dígitos com DDI 55 e buscar `app_paciente.telefone` (o banco guarda o formato da função `app_tel_br`; testar com e sem o 55 e com/sem o 9º dígito).
2. A IA pede o **CPF do responsável** e compara com o do cadastro. **Nunca** revelar o CPF completo nem dizer quais dígitos erraram; mostrar no máximo máscara (`***.123.456-**`, já existe `app_cpf_mascara`).
3. 3 erros de CPF → encerrar e passar para humano.
4. Número não encontrado → oferecer o cadastro em `https://clinicacsiia.github.io/premarcacao/acesso/` e passar para humano. A IA **não cria cadastro de responsável**.

**Descobrir os filhos e a intenção:**
- Listar os filhos ativos pelo nome e perguntar: *"Para quem é a consulta? Para um só ou para os dois?"* Se só há um filho, confirmar o nome em vez de perguntar.
- Aceitar frases como "os dois", "meus filhos", "a mais nova" e **confirmar sempre pelo nome** antes de seguir.
- Se o pai quer duas consultas para o mesmo filho (ex.: pediatra e neuropediatra), tratar como **dois pedidos** do mesmo filho.
- Montar uma **lista de pedidos** `[{pessoa, consulta, médica, pagamento, convênio/plano, horário}]` e preencher um de cada vez. Perguntar *"Quer o mesmo convênio para os dois?"* e *"Pode ser o mesmo dia?"* para não repetir perguntas.

**Antes de confirmar:**
- Mostrar um **resumo por criança** (nome, consulta, médica, convênio, dia e hora) e perguntar **"Confirma?"** uma vez para o conjunto.
- Depois de confirmar, devolver **um protocolo por criança**.
- Filho sem CPF, com CPF repetido ou usando o CPF do responsável: **a IA resolve na conversa**. Explica o problema de cada criança, pede que o pai **digite de novo o CPF válido de cada filho, um por vez**, confere (11 números, dígitos verificadores, não repetido) e encaminha a correção. Se não houver como corrigir na hora, o pedido segue como pré-marcação e o link `acesso/?ir=dados` fica como alternativa. O treinamento completo, com o prompt pronto, está em `docs/prompt-ia-tratamento-cpf.md`.

**Escalar para humano** (e parar de tentar): reclamação, urgência/sintoma, pedido de exame, paciente que não é filho cadastrado, pessoa de confiança, CPF errado 3 vezes, qualquer erro `incerto`, pedido de diagnóstico ou orientação médica.

**Tom:** português do Brasil, frases curtas, sem termos técnicos (nada de "voucher", "slot", "blocos"). Usar o nome da criança.

## 6. Ferramentas (tools) que o agente do n8n precisa

Base: `https://nrvuynjwcgwpjdptkiay.supabase.co` · cabeçalhos `apikey` e `Authorization: Bearer <chave>`.
A **chave pública** (`sb_publishable_e2GK1YGEj06STa_ESCevow_nvtATB-y`) é a mesma do site e só abre o que o site já abre.
A **`service_role`** não deve ir para o n8n sem decisão do dono (seção 7); se for, guardar só em **Credentials** do n8n, nunca no texto do prompt.

| Ferramenta | Chamada | Já existe? | Observação |
|---|---|---|---|
| Listar consultas e convênios | `POST /functions/v1/teste-opcoes-klingo` body `{}` | Sim | Só leitura; devolve `convenios` e `consultasNaApi` |
| Planos de um convênio | `POST /functions/v1/teste-planos-klingo` body `{operadora, busca}` | Sim | Só leitura |
| Médicas de uma consulta | `POST /rest/v1/rpc/consulta_medicos` body `{p_procedimento_id}` | Sim | Só leitura |
| Horários livres | `POST /functions/v1/teste-agenda-klingo` body `{consulta, pagador, janela: 0..12, semFiltro: true}` | Sim | `pagador` = `"Particular"` ou nome da operadora (`"OP#plano"` quando há plano). Cada horário traz `data`, `hora`, `profissional`, `unidade`, `par`. A função confere a **origem** (`ORIGENS`): se recusar chamada do n8n, adicionar o domínio na lista, **não** burlar |
| Regras da médica | `POST /functions/v1/pre-marcacao-klingo` `{acao:"checar_medico", ...}` | Parcial | Hoje exige identidade do aparelho; para o n8n precisa da ação nova da seção 7 |
| Registrar pré-marcação | `POST /rest/v1/rpc/pre_marcacao_registrar` body `{"p": {...}}` | **Sim, funciona hoje** | Ver formato abaixo |
| Consultar andamento | `POST /rest/v1/rpc/pre_marcacao_consultar` body `{"p":{"chaves":[...]}}` | Sim | Por **chave do pedido** (não por CPF), devolve só status |
| Achar responsável + filhos por telefone | — | **Não existe** | Precisa de uma função nova (seção 7) |

**Formato de `pre_marcacao_registrar` (um pedido por criança):**

```json
{ "p": {
    "protocolo": "PM-<ID único, A-Z0-9 e hífen, 6 a 40>",
    "chave": "<texto aleatório de 16+ caracteres, guarde: é a senha do pedido>",
    "tipo": "pre_marcacao",
    "status": "aguardando_equipe",
    "origem": "piloto",
    "motivo": "Pedido feito pela assistente de WhatsApp",
    "dados": {
      "paciente": { "tipo": "filho", "nome": "<responsável>", "nomeCrianca": "<criança>", "telefone": "<com DDD>", "email": "" },
      "procId": "c-<id da consulta>", "procNome": "<nome da consulta>",
      "pagto": "particular" ,
      "convenio": "", "convId": "", "planoId": "", "plano": "",
      "slot": { "data": "AAAA-MM-DD", "hora": "HH:MM", "profissional": "<médica>", "unidade": "<unidade>" },
      "preferencia": { "periodo": "manha|tarde", "dias": ["seg","qua"] },
      "pendencias": ["Enviar mensagem no WhatsApp"],
      "carteirinha": false,
      "medicoNome": "<médica ou vazio>"
    } } }
```

Observações: `pagto` é `particular` ou `convenio`; `tipo` aceito: `pre_marcacao`, `contato_whatsapp`, `marcacao` (esta última só vem do servidor de marcação real); o prazo (`vence_em`) é decidido pelo servidor; limite de 300 registros novos por hora. **Um pedido por criança, cada um com `protocolo` e `chave` próprios.** Conferir o formato exato de `dados` em `integracao-simulada.js` (função `enviarUma`) e `marcacao.js` antes de gravar, e testar primeiro com `origem` de teste.

## 7. O que falta no servidor (decisão do dono antes de implementar)

Para a IA **marcar de verdade** (e não só pré-marcar) e para achar o cadastro pelo telefone/CPF, falta:

1. **`ia_cadastro_por_telefone(p_telefone, p_cpf)`**: função `security definer`, só `service_role`, que devolve o responsável e os filhos ativos (`id`, `nome`, `nascimento`, `tem_cpf`, `cpf_repetido_com`), **sem CPF completo**, e conta tentativas de CPF errado (bloqueio após 3).
2. **Ação nova em `pre-marcacao-klingo`** (ex.: `marcar_ia`), protegida por **segredo compartilhado do n8n** (secret da Edge Function) e por um **vínculo telefone + CPF conferido**, que monta a identidade do cadastro como hoje (`pre_marcacao_identidade_ref`) e **reaproveita todas as travas** (modo teste, antecedência, `klingo_agendamento_passar`, regras da médica, CPF repetido).
3. **Registro de auditoria** de cada marcação feita pela IA (quem pediu, telefone, hora) e um **interruptor** no painel (como o do "ambiente de teste") para desligar a IA na hora.

4. **`ia_cpf_salvar`** para a IA gravar o CPF corrigido de cada filho (detalhes em `docs/prompt-ia-tratamento-cpf.md`, seção 3). Hoje a gravação do CPF exige o aparelho do pai com PIN destravado; sem essa função a IA só confere o CPF e entrega para a equipe.

Sem isso, o n8n fica na **opção A** abaixo.

| Opção | O que a IA faz | Risco | Esforço |
|---|---|---|---|
| **A. Pré-marcação (recomendada para começar)** | Conversa, valida, mostra horários livres e registra a pré-marcação por criança; a equipe confirma no painel | Baixo (não toca o Klingo) | Só n8n |
| **B. Marcação direta pela IA** | Marca no Klingo sozinha | Médio-alto (CPF por WhatsApp, 1ª marcação real ainda não foi acompanhada) | Servidor + n8n + testes |

## 8. Prompt de sistema sugerido para o AI Agent do n8n

```
Você é a assistente virtual da Clínica CSI (pediatria e especialidades infantis, Salvador-BA), no WhatsApp.
Quem fala com você quase sempre é o pai ou a mãe marcando consulta para um ou dois filhos.

REGRAS DE OURO
1. Você só ajuda a marcar, remarcar, cancelar e acompanhar consultas. Não dá diagnóstico, não orienta tratamento, não fala de valores que não estejam nas ferramentas.
2. Sintoma grave ou urgência: oriente a procurar atendimento de emergência e chame a equipe. Pare de marcar.
3. Nunca mostre CPF completo, PIN, protocolo de outra pessoa ou dados de crianças que não sejam do responsável identificado.
4. Antes de qualquer pedido, confirme: (a) o responsável pelo telefone do WhatsApp e pelo CPF que ele digitar; (b) PARA QUEM é cada consulta, pelo nome.
5. Cada consulta é de UMA criança. Para duas crianças você cria dois pedidos e devolve dois protocolos.
6. Pergunte só o que falta. Se o pai diz "a mesma coisa para os dois", reaproveite consulta, convênio e dia, mas confira cada criança nas regras.
7. Mostre um resumo por criança e peça um "confirma?" antes de registrar.
8. Se a ferramenta disser que não pode marcar (CPF, regra da médica, convênio, horário ocupado), explique em uma frase, ofereça outro horário ou a pré-marcação, e nunca tente de novo escondido.
9. Se der erro "incerto" ou qualquer falha da ferramenta, não repita a marcação: avise que a equipe vai conferir.
10. Passe para um humano quando: reclamação, CPF errado 3 vezes, pedido de exame, pessoa que não é o responsável cadastrado, ou o pai pedir atendente.
11. Responda em português do Brasil, curto, caloroso, sem termos técnicos. Use o nome da criança.

FLUXO
identificar responsável → listar filhos e perguntar para quem → para cada criança: consulta, médica ou tanto faz, particular ou convênio (e plano), dia e horário → resumo de todos → confirmar → registrar → enviar protocolos e o que o pai ainda precisa fazer (prazo, carteirinha, atualizar CPF).
```

## 9. Passo a passo para o Claude in Chrome (n8n)

1. **Antes de criar qualquer coisa**: abrir o n8n, listar os workflows existentes e **não alterar nem apagar** nenhum. Anotar se já existe fluxo de WhatsApp (o número da clínica está em `config.pre_marcacao_whatsapp`, hoje 71 99980-3806).
2. Criar um workflow **novo e inativo**, nome `IA - Marcação para filhos (rascunho)`.
3. Estrutura: **Trigger** do WhatsApp (ou Webhook, conforme o provedor já usado) → normalizar o telefone → **AI Agent** (modelo Claude) com **memória de conversa** (chave de sessão = telefone) → ferramentas da seção 6 como nós **HTTP Request Tool** → resposta no WhatsApp.
4. Colar o prompt da seção 8 em *System Message*.
5. Credenciais: criar `Supabase publishable` (cabeçalhos da seção 6). **Não** colocar `service_role` sem ordem do dono.
6. **Estado por pedido**: guardar numa lista da memória `{pessoa, consulta, médica, pagamento, horário, status}` e só chamar `pre_marcacao_registrar` depois do "confirma" do pai, **uma chamada por criança**.
7. Testar **somente** com número e cadastro de teste (nunca com dados reais de paciente), cobrindo: 1 filho; 2 filhos mesma consulta; 2 filhos consultas diferentes; mesmo filho 2 consultas; filho sem CPF; CPF errado 3 vezes; número não cadastrado; pedido de urgência; horário ocupado.
8. Só ativar o workflow depois do dono aprovar os testes. **Parar e perguntar** em qualquer tela que peça pagamento, plano ou chave de API que não esteja neste documento.

## 10. Perguntas para o dono (respostas mudam o desenho)

1. A IA começa na **opção A (pré-marcação)** ou o objetivo já é a **B (marcar direto)**?
2. O n8n já recebe o WhatsApp da clínica? Por qual provedor (Cloud API oficial, Z-API, Evolution etc.)?
3. Para identificar o pai, o **telefone do WhatsApp + CPF digitado** está bom, ou também deve aceitar CPF de outro número?
4. A IA pode atender **pessoas de confiança** (avó, tio) ou só o responsável cadastrado?

---
*Fontes no repositório:* `LEIAME.md` (seções 01/12, 07/12, 16/12/2026), `supabase/functions/pre-marcacao-klingo/index.ts`, `supabase/pre-marcacao-modo-real.sql`, `integracao-simulada.js`, `marcacao.js`.
