# Pré-marcação — sistema de marcação por etapas (homologação)

Endereço: https://clinicacsiia.github.io/webchat/premarcacao/ · **EM PRODUÇÃO desde 06/12/2026 (autorizado pelo dono; marcação real já testada).** A faixa laranja "AMBIENTE DE TESTE", o título e o nome do aplicativo "TESTE" foram retirados. O interruptor do ambiente de teste no painel continua valendo: ligado = marcação de mentira.

## O que o paciente vê
Tela inicial e identificação de quem será atendido (como antes) → **Começar** abre o sistema de marcação, sem balões de conversa:

| Etapa | O que acontece |
|---|---|
| (início) | Vai direto para a escolha da consulta: sem pergunta "O que você precisa?", sem Exame e sem "Outro assunto" (o atendente continua no botão do topo) |
| Procedimento | Lista com busca; procedimento **desativado** (pela configuração) aparece marcado "agendado pela equipe" e segue como pré-marcação |
| Pagamento | **Particular** ou **Convênio** (não há mais "Não sei" nesta pergunta; pedidos antigos com "Não sei" continuam sendo lidos) |
| Convênio / Plano | Listas + **Não sei** |
| Carteirinha | Dois botões: **Tirar foto agora** (abre a câmera direto) e **Escolher da galeria**; ou "Não tenho agora" (vira pré-marcação). |
| Horário | Dias e horários vindos da integração simulada; **regra de antecedência** (24 h, configurável) esconde o que é mais próximo. Abre com os próximos 45 dias; ao tocar **›** (próximo mês) o calendário **busca ao vivo no Klingo** os horários daquele mês (até ~6 meses), com aviso "Buscando ao vivo…" e "Tentar de novo" se falhar (29/11/2026) |
| Pré-marcação | Só aparece quando não dá para concluir: **Sim/Não**; "Sim" abre o pop-up de ciência (3 passos curtos, caixa "li e estou ciente") e depois vêm período e dias. A pré-marcação só se conclui quando o paciente envia a mensagem pelo WhatsApp: o botão do resumo é **"Confirmar e enviar no WhatsApp"** (um toque confirma e abre o WhatsApp). |
| Condições | Cancelamento e remarcação, com aceite. A 1ª linha ("A pré-marcação não garante o horário…") só aparece para pré-marcação; quem marcou direto não a vê. |
| Resumo | Tudo com "Corrigir" em cada linha; diz se será **MARCAÇÃO** ou **PRÉ-MARCAÇÃO** |
| Resultado | Selo verde "MARCAÇÃO confirmada" ou amarelo "PRÉ-MARCAÇÃO registrada", com protocolo |

Barra de progresso, Voltar/Continuar sem perder dados (o estado fica guardado), **Acompanhar solicitações** (remarcar até 2 vezes, cancelar) e (Botão "Falar com atendente" retirado a pedido do dono em 24/11/2026.) O botão "Previsão de marcação" foi retirado.

## Arquitetura (arquivos)
- `index.html`: tela inicial/identificação (reaproveitada). O "Começar" chama `CSI_MARCACAO.abrir(...)` em vez de abrir a conversa.
- `marcacao.js` / `marcacao.css`: interface das etapas, acompanhamento e atendimento humano (separados do chat antigo, que continua no arquivo mas não é usado neste ambiente).
- `integracao-simulada.js`: **toda** a regra e os dados fictícios (catálogo, convênios, horários, regra de antecedência, ativação, política de cancelamento, solicitações). Sem rede. É o único ponto a trocar pela integração real; a tela não conhece regra de negócio.
  - `catalogo` ~ `chat_exames_buscar`/`chat_consultas` · `disponibilidade` ~ `chat_horarios`/`chat-agenda-api` · `marcar` ~ `chat_horario_escolher` + `klingo-executar` · `solicitacoes` ~ "Acompanhe seus pedidos".

## Segurança deste ambiente
- Dados 100% fictícios, guardados só no navegador (`teste_*`); apagar em **⚙ Configurar teste > Apagar dados do teste**.
- A rede para o Supabase é barrada na própria página: passam **`chat_config` (leitura)** e, desde 29/11/2026 (pedido do dono: o login do teste tem de ser o mesmo que faz o cadastro completo), **a porta do acesso rápido** (`app_porta`, `app_ativo`, `app_perfil`, `app_pendencias`, `app_desbloquear`, `app_sair`). Elas só identificam a pessoa (celular + PIN) e levam à página `acesso/` deste teste, que faz o cadastro completo (nome, nascimento, filhos, CPF, PIN) no cadastro real do acesso rápido, igual à produção. Não criam conversa, pedido nem marcação. **Única exceção (25/11/2026, pedido do dono):** `integracao-simulada.js` envia cada solicitação à função `pre_marcacao_registrar` (ver abaixo), sem foto da carteirinha. Sem RPC, sem login, sem Edge Function, sem push, sem service worker. Com o **ambiente de teste ligado** (padrão), nada chega ao Klingo e nenhum aviso real é disparado. **Com o teste desligado no painel, a marcação passa a ser real** (ver a seção "Marcação REAL no Klingo" no fim).
- Faixa laranja "AMBIENTE DE TESTE": só aparece com o ambiente de teste ligado (some em produção).

## Configurar o teste (faixa laranja > ⚙)
Antecedência (sem regra, 24, 48, 72 h) · exigir carteirinha · simular agenda fora do ar · ativar/desativar cada procedimento.

## Limites / próximos passos
- Reaproveitar o motor de regras do banco (`fluxo_*`, `klingo_*`) exige trocar `integracao-simulada.js` por chamadas reais, o que só deve ocorrer com um banco de homologação (hoje só existe a produção).
- Regras de negócio mostradas (lista de procedimentos, convênios, política de cancelamento) são exemplos para validação com a diretoria.

## Lista de consultas
Copiada da produção em 24/11/2026 (`consultas_da_unidade('DESENVOAR')`): pediatra, cirurgia pediátrica, ortopediatra, endocrinopediatra, gastropediatra, neuropediatra e pediátrica pré-natal. Sem valor particular (o chat real não mostra nesta etapa). Se a lista mudar em produção, atualizar `CATALOGO` em `integracao-simulada.js`.

## Horários e médicas (24/11/2026)
- Passo novo **Qual médica?** (ou "Tanto faz"), com as médicas reais de cada consulta.
- Os horários agora vêm da **grade real de atendimento** das médicas (`agenda-real.js`: dia da semana, início, fim, duração da consulta, consultório e vigência), lida da produção em modo **somente leitura** (`catalogo_agenda`, unidade Desenvoar). Sem dado de paciente.
- **Limite importante:** é a grade, não a disponibilidade ao vivo do Klingo: não desconta horários já ocupados. A tela avisa isso. A disponibilidade ao vivo (`chat-agenda-api`) exige abrir uma conversa no banco de produção e está bloqueada neste ambiente.
- Para atualizar o snapshot, reler `catalogo_agenda` e regerar `agenda-real.js`.

## Opções que vão diminuindo (24/11/2026)
Ordem: **consulta → pagamento → convênio → plano → carteirinha → médica → horário**. A cada clique a lista seguinte encolhe:
- As escolhas feitas aparecem como chips no topo (✎ = tocar para corrigir).
- **Convênio:** os nomes vêm das restrições reais das agendas (`catalogo_agenda.operadoras`). A lista de **médicas** mostra só quem atende aquele convênio (ou Particular), com o número de horários de cada uma.
- **Horário:** só os da(s) médica(s) restantes, com filtros **Manhã/Tarde** e **dias da semana** e um contador ("80 horários em 8 dias").
- Sem médica ou sem horário que sirva: oferece a **pré-marcação** (Sim/Não).
- Plano: texto livre ou "Não sei" (a lista real tem ~4.700 planos; não cabe neste teste).

Suposições a confirmar com a clínica: agenda sem restrição de operadora (`operadoras` vazio) = **aceita qualquer convênio**; a tabela `medico_convenio_bloqueio` **não** é usada (ela contradiz a agenda para algumas médicas, ex.: Geanne e SulAmérica).

## Regra "não sei" → pré-marcação (24/11/2026)
Qualquer "Não sei" (pagamento, convênio ou plano) ou "Não tenho agora" (carteirinha) leva **direto** à pré-marcação: o sistema não pergunta mais nada (nem médica nem horário), mostra a lista **"A equipe precisa confirmar"** (pendências), pergunta Sim/Não e segue para condições e resumo. A lista aparece também no resumo, no resultado e em "Suas solicitações". Quem sabe tudo continua: médica → horário → marcação. A barra de progresso se ajusta (ex.: "Etapa 3 de 5").

## Nova ordem (24/11/2026)
**Pagamento (Particular / Convênio / Não sei) é a 1ª pergunta**, porque limita tudo: pagamento → convênio → plano → carteirinha → **consulta** → médica → horário. Com o pagamento conhecido, a lista de consultas mostra só as que têm médica para ele (com número de médicas e de horários); as sem médica ficam no fim, marcadas "pré-marcação". "Não sei" ainda pede a consulta e vai à pré-marcação com a lista de pendências.

## Horários REAIS do Klingo (24/11/2026) — substitui a grade
Os horários e as médicas agora vêm **ao vivo da API do Klingo** pela Edge Function nova **`teste-agenda-klingo`** (`supabase/functions/teste-agenda-klingo/index.ts`), publicada em 24/11/2026 a pedido do dono (opção B).
- **Só leitura:** consulta `GET /agenda/horarios`; não marca, não reserva, **não grava nada no banco** (só lê `klingo_especialidade` e chama `klingo_plano_resolver`, que é `STABLE`); sem dado de paciente.
- **Proteções:** só responde à origem `https://clinicacsiia.github.io`; limite de 20 consultas/min por IP; cache de 60 s; janela de 14 dias (a tela pede 3 janelas = 45 dias, como o chat real); não usa a cota global (que grava no banco). Usa o mesmo segredo `KLINGO_APP_TOKEN` das outras funções, então as consultas dividem a cota do Klingo com o chat real.
- **O que a API oferece:** só Pediatria (inclui pré-natal), Neurologia (neuropediatra) e Radiologia (`klingo_especialidade.liberada_api`). Ortopediatra, endócrino, gastro e cirurgia pediátrica **não têm horário na API**: seguem como pré-marcação (equipe).
- **Convênio:** a lista é a do `klingo_plano_map` (hoje 30 operadoras que a clínica atende, ao vivo). Seis delas (Amor Saúde, Bradesco x2, Central Nacional Unimed, SulAmérica, Unimed Seguros) precisam do **plano do cadastro do paciente** para consultar horário (`plano_do_cadastro_necessario`): neste teste, que não tem CPF/cadastro, caem na **pré-marcação**.
- A marcação continua **simulada** (nada é reservado no Klingo) e os dados do paciente continuam fictícios.
- ~~`agenda-real.js`~~ (lista fixa de convênios e consultas): **removido em 29/11/2026**, tudo vem ao vivo (ver a seção "Tudo ao vivo" no fim).

## Planos reais do convênio (24/11/2026)
Depois do convênio, a tela mostra a **lista real de planos** daquele convênio (do `klingo_convenio`, a mesma que o chat usa), com **busca**: ex.: SulAmérica 1.368 planos, Bradesco Saúde 199, Amil 281, Promédica 2. Função nova só de leitura **`teste-planos-klingo`** (`supabase/functions/teste-planos-klingo/index.ts`: só lê o banco, não chama o Klingo, não grava, origem conferida, 60/min por IP, no máximo 40 resultados por busca).
O plano escolhido volta como `OPERADORA#idDoPlano` (regra do chat: "plano exato"). Isso resolve os convênios que exigiam o plano do cadastro (SulAmérica, Bradesco, Central Nacional Unimed, Unimed Seguros, Amor Saúde): com o plano escolhido, o Klingo devolve os horários reais. "Outro convênio" e falha da lista usam texto livre.

## Pesquisa de 45 dias (24/11/2026)
A busca de horários cobre **45 dias** (3 janelas de 15 dias, a pedido do dono; o Klingo aceita no máximo 15 dias por consulta). Cada escolha de pagador/consulta faz 3 consultas ao Klingo (cache de 60 s; limite de 20/min por IP na função).

## Pré-marcação com prazo para completar (24/11/2026)
Regra da ideia original (itens 12 e 13): quem **não informa o plano** (ou o convênio, o pagamento, a carteirinha, a médica/horário) faz uma **pré-marcação** e tem **24 horas** (configurável: 12/24/48/72 h em ⚙ Configurar teste) para **completar o que falta**: plano, foto da carteirinha, médica e horário.
- A tela da pré-marcação explica o prazo e lista o que falta.
- Em **Acompanhar** a pré-marcação mostra "Complete até dd/mm hh:mm (faltam X h)" e o botão **Completar agora**, que reabre direto no primeiro item pendente, com tudo o que já foi preenchido. Se o paciente completa tudo, ela **vira marcação**; se faltar algo, continua pré-marcada (o prazo original não renova).
- Passado o prazo, o botão some e o cartão mostra "Prazo para completar encerrado" (para testar: **[Teste] simular: o prazo venceu**).
- Não confundir com a **antecedência mínima** (horários com menos de 24 h só pela equipe): são duas regras configuráveis diferentes.

## Aviso da tela inicial retirado (24/11/2026)
Saíram "Você é da nossa família…" e a caixa "Entendi: se o chat não conseguir marcar sozinho, o pedido só vale quando uma pessoa da equipe confirmar". O "Começar" não exige mais essa marcação.

## Correções de 24/11/2026 (v20261124i)
- **"Fazer pré-marcação" travava** ("Escolha a médica…"): a validação da etapa da médica não aceitava a decisão de ir para a pré-marcação; e a etapa de horário ainda aparecia depois. Corrigido: decidiu pela pré-marcação, pula médica/horário e vai direto à pré-marcação.
- **Pré-natal e neuropediatra mostravam "sem horário"**: o Klingo marca **todos** os horários de uma especialidade com um só código (pediatria = 1132, inclusive pré-natal; neurologia = 1096, inclusive neuropediatra). O teste descartava o que não fosse o código exato da consulta. Agora não descarta (o chat real também não). Consequência: para **pré-natal** aparecem as 9–10 médicas de pediatria da API, não só as 7 que a grade `catalogo_agenda` associa ao pré-natal; a clínica deve confirmar se todas atendem pré-natal.
- A função `teste-agenda-klingo` v2 devolve também `procedimentos` (quantos horários a API mandou por código) e aceita `semFiltro` (sem dado de paciente).

## Ajustes do fluxo de pré-marcação (24/11/2026, v20261124j)
- **Pagamento** só tem **Particular** e **Convênio** (saiu o "Não sei").
- **"Não sei" no convênio ou no plano avança sozinho** (sem apertar Continuar) para a pergunta **"Quer deixar uma pré-marcação?"**, que agora vem **antes** de escolher a consulta.
  - Essa tela mostra **só a causa** (ex.: "Qual é o plano") e o aviso de que há 24 h para preencher o que faltar; não fala de médica nem de horário, que ainda não foram perguntados.
  - **Não** → só encerra ("Tudo bem, nada foi enviado"): **não registra nada e não avisa a equipe** (mudou em 07/12/2026; antes gerava o aviso "chamar no WhatsApp"). Se já existe uma pré-marcação pendente, ela continua pendente até o prazo.
  - **Sim** → pergunta a **consulta**, a **médica de interesse** (lista real do Klingo, ou "Tanto faz"), o **melhor período e os dias** → condições → resumo (que mostra consulta, médica de interesse e preferência).
- **Listas não voltam ao topo** ao escolher uma opção (convênios e planos), para o paciente ver que a escolha foi registrada; o plano marcado fica destacado no lugar.
- Ordem de etapas: pagamento → convênio → plano → carteirinha → **pré-marcação (Sim/Não)** → consulta → médica → (horário) → preferências → condições → resumo. Se o paciente sabia tudo mas não achou horário, a pergunta da pré-marcação vem depois da busca de horário.

## Pré-marcação com horário desejado (24/11/2026, v20261124k)
Na pré-marcação, depois da consulta e da médica de interesse, a tela **"Qual horário você prefere?"** mostra os **dias e horários reais do Klingo** (45 dias) para o que a pessoa escolheu. O horário escolhido fica **reservado provisoriamente**: o paciente tem 24 h (configurável) para voltar em **Acompanhar**, conferir e confirmar. Alternativa: dizer só o melhor período e os dias da semana.
- Se o plano é desconhecido, os horários são **de referência** (de Particular) e a tela avisa que a equipe confere o convênio.
- O horário aparece como **"Horário desejado (provisório)"** no resumo, no resultado e no cartão de Acompanhar.
- Em **Completar agora** o horário é **conferido de novo no Klingo**: se continua livre, vem marcado ("continua disponível"); se foi ocupado, avisa e o paciente escolhe outro. A **reserva é simulada**: nada é reservado no Klingo de verdade.

## Revisão dos textos (24/11/2026, v20261124l)
- **Português revisado** em todas as telas do fluxo e da tela inicial (frases mais curtas e diretas; plural correto "1 plano / 2 planos"; sem "(s)"; "Não foi possível…", "Pelo site, só marcamos com…", etc.).
- **Linguagem do paciente:** a palavra "Klingo" saiu das telas (vira "agenda"); "procedimento" virou "consulta"; "médica" virou **"médico(a)"** (há médicos homens na lista).
- **Menos poluído:** saíram os ícones/emojis das opções, os avisos de teste repetidos (a faixa laranja do topo já avisa), os textos explicativos redundantes e as etiquetas de escolhas no resumo e nas condições.
- **Avisos importantes maiores, em destaque** (caixa amarela, letra grande): o que a equipe precisa confirmar, o **prazo de 24 horas**, "a pré-marcação **não garante o horário**", a **antecedência mínima** de 24 h, o horário guardado por 24 h, o selo **PRÉ-MARCAÇÃO · ainda não confirmada** no resumo e as condições de cancelamento e remarcação. O resto ficou menor e discreto.

## Revisão de lógica (24/11/2026, v20261124m) — só teste
Corrigido depois de uma leitura completa do código:
- **Remarcar:** guarda o id do convênio e do plano (antes virava convênio "x" e ficava sem horários); não deixa apagar o horário (novo link "Manter o meu horário atual"; sem novo horário não confirma); aceita pedidos antigos procurando o convênio pelo nome.
- **"Acompanhar" antes de se identificar** não dá mais erro: o botão vira "Voltar e identificar-se". Com o paciente identificado, só aparecem as solicitações dele (aparelho compartilhado). Na produção isso virá do PIN/CPF.
- **Armazenamento cheio** agora avisa em vez de fingir que gravou; a foto da carteirinha é guardada uma vez só (`dados.fotoCart`) e, se não couber, a solicitação é gravada sem a foto.
- **Agenda fora do ar na pré-marcação** não diz mais "consulta agendada pela equipe": mostra "Tentar de novo" e "Continuar sem escolher médico(a)".
- **Antecedência de 24 h** calculada no horário da Bahia (não depende do fuso do aparelho); o cache de 60 s também considera a regra configurada.
- Lista de médicos conta só quem tem horário livre; se só há horários dentro das 24 h, avisa com a antecedência configurada. Escolher de novo o mesmo médico depois de "sem horário" volta a mostrar os horários. Texto da pré-marcação certo na `pre2`. A foto da carteirinha não some ao trocar de plano. Ao completar, período/dias já informados são mantidos; escolher "Não" ao completar atualiza a mesma solicitação (sem registro duplicado).
- Retirados: espera artificial do catálogo/convênios, código sem uso (`filtrado`, `completo.pre2` duplicado).
- Médico é identificado pelo `id` do Klingo quando a função o devolver (senão, pelo nome).
- **Funções (código v1.1, AINDA NÃO publicadas):** `teste-agenda-klingo`: 403 do Klingo só vira "sem horário" se o texto falar de médico credenciado (senão é falha); limite de horários 600→1500 com aviso `truncado`; devolve `profissionalId`; "sem_plano" em cache; caches com teto. As duas: IP do cliente não forjável (`cf-connecting-ip`/último item do `x-forwarded-for`). A tela funciona com a versão antiga e a nova.
- Conferido e **não é problema**: o campo `exato` dos planos pode ser ignorado, pois `klingo_plano_resolver` usa o plano escolhido quando é válido e cai no padrão quando não.
- Ainda existem (sem risco): parâmetro `icone` não desenhado em `opcao()`, caminhos "Não sei" de pagamento sem uso, lista de consultas da API duplicada do servidor (resolvido em 29/11/2026: vem do servidor). Limpar na migração para produção.

## Ciência da pré-marcação (24/11/2026, v20261124n) — só teste
Na tela "Quer deixar uma pré-marcação?", ao escolher **Sim** aparece o botão vermelho **"Estou ciente: é uma pré-marcação e não garante o horário"**. É obrigatório para continuar. Ao tocar, grava data/hora (com fuso) e o aparelho (ex.: Android 14 · modelo) e mostra o registro embaixo. Uma **cópia** vai junto da pré-marcação (`dados.preferencia.ciencia`) e aparece de novo na tela final. (IP, idioma e tela foram retirados a pedido do dono em 25/11/2026.)

## Envio ao painel — aba "Pré-marcação" (25/11/2026)
Cada pré-marcação, aviso "chamar no WhatsApp" ou marcação do teste (e cada mudança: completar, remarcar, cancelar) é enviada ao banco pela função `pre_marcacao_registrar` (`supabase/pre-marcacao-painel.sql`) e aparece na aba **Pré-marcação** do painel (`/painel/`), com botão **Chamar no WhatsApp** (mensagem pronta), fila (Nova / Em contato / Resolvida / Descartada) e anotação da equipe.
- Anônimo só **grava**; não lê nada. Cada aparelho só atualiza o próprio protocolo (`chave_cliente`). Limite de 300 novos/hora. A foto da carteirinha **não** é enviada.
- Falha de rede não atrapalha o paciente: a solicitação fica com `sinc=false` e é reenviada na próxima oportunidade.
- Rollback: ver cabeçalho do SQL.

### Organização e horários livres (25/11/2026)
- Cada pedido cai em um grupo: **Com pendência** (falta plano, carteirinha, médico ou horário, ou a pessoa pediu para ser chamada no WhatsApp), **Completas** (tudo informado, falta a equipe confirmar) e **Encerradas** (já marcada, cancelada, resolvida ou descartada). Regra em `pmGrupo` (`painel/index.html`).
- Botão **Ver horários livres** no cartão: consulta `teste-agenda-klingo` (só leitura, 45 dias, mínimo 24 h de antecedência) com o que a pessoa pediu (consulta, convênio/plano, médico, período e dias), diz se o horário que ela escolheu continua livre e coloca as sugestões na mensagem do WhatsApp. O teste agora envia `dados.busca` (consulta, pagador, médico).

## Atualização de 27/11/2026 (mesma mudança do piloto)
Calendário em verde com filtros, lista de médicos com reserva pelo Particular e pelo cadastro das agendas (`consulta_medicos`), pop-up de ciência com um toque e o texto "o pedido fica guardado por 24 horas". O prazo da pré-marcação agora é decidido pelo servidor (`pre_marcacao_registrar` + rotina `pre-marcacao-vigia`); o seletor de prazo da faixa laranja (12 a 72 h) continua valendo só aqui. Detalhes em `docs/integracao-teste-no-piloto.md`.

## Tudo ao vivo: convênios e consultas (29/11/2026)
A lista de convênios e a de consultas que a API oferece **não são mais uma foto fixa**: a tela pergunta ao banco a cada abertura (cache de 30 s) pela função nova **`teste-opcoes-klingo`** (`supabase/functions/teste-opcoes-klingo/index.ts`, só leitura, não chama o Klingo, não grava, origem conferida, 60/min por IP).
- **Convênios aceitos:** `klingo_plano_map` sem os "não atende" e sem Particular/Teste, **só os que a gestão mantém ativos** (`convenio_ativo`, a mesma regra do chat real). Desativou ou suspendeu no painel Convênios, some do teste em até 30 s.
- **Consultas na API:** `klingo_especialidade.liberada_api`. Antes eram 7 ids fixos; hoje são 10 (entraram 982, 1150 e 1476).
- **Mudou na lista:** passam a aparecer **SUS** e **SUS CURSO** (o chat real também mostra); antes a foto fixa as deixava de fora.
- `teste-planos-klingo` e `teste-agenda-klingo` também respeitam `convenio_ativo` (convênio desativado: sem planos e sem horários).
- **Falha de rede:** a lista não é inventada: aparece só **"Outro convênio"** (texto livre) e as consultas não são bloqueadas (o servidor responde "fora do escopo" quando a API não oferece).
- Teste: `testes/teste-opcoes-ao-vivo.navegador.mjs` (`npm run test:teste-opcoes-ao-vivo`).

## Acompanhar o pedido com status vindo do banco (01/12/2026)
A tela **"Suas solicitações"** (botão da tela principal) agora lê o status de cada pedido no banco e **se atualiza sozinha**; os links para o `webchat` ("Minha vez") foram retirados.
- **Quando atualiza:** ao abrir, a cada 15 s com a tela à vista, ao voltar para o aplicativo e quando a internet volta; há também "Atualizar agora". Na tela principal, confere ao abrir e a cada 1 min, e o botão passa a dizer "N novidades nos seus pedidos".
- **Como lê:** função nova **`pre_marcacao_consultar`** (migração `pre_marcacao_consultar_status` e `pre_marcacao_consultar_varias_chaves`, só leitura). O aparelho envia as chaves dos próprios pedidos (a mesma chave que já protege a gravação) e o banco devolve **só** protocolo, tipo, situação, fila da equipe, prazo e hora da última atualização. **Não** devolve nome, telefone, e-mail, convênio nem as anotações da equipe. Visitante continua sem poder ler a tabela direto. Máximo de 30 chaves por consulta.
- **O que o paciente vê:** pré-marcação com a equipe em contato (`fila = em_contato`) mostra "A equipe já está em contato com você"; `resolvido` vira **"Atendido pela equipe"**; `descartado` vira **"Encerrado pela equipe"**; `vencido` (rotina do servidor) vira **"Prazo encerrado"**. Marcação e cancelamento não mudam pela fila. Novidades aparecem com a etiqueta "Novidade".
- **Limite:** o painel da equipe só tem a fila (nova, em contato, resolvida, descartada); **não distingue "confirmada" de "recusada"**. Por isso "Atendido pela equipe" é neutro. Para separar os dois, o painel precisa ganhar um campo novo.
- **Falha de rede:** a tela avisa "Sem conexão" e mantém o último estado; nada é perdido. O que veio do banco não é enviado de volta.
- **Desfazer:** `drop function public.pre_marcacao_consultar(jsonb);` (a tela continua funcionando como antes, só sem atualizar sozinha).

## Painel da equipe: controle e agendamento sem sair da tela (01/12/2026)
Página nova em **`painel/`** (endereço: https://clinicacsiia.github.io/premarcacao/painel/). Só entra quem tem login de **atendente ou administrador** (o mesmo e-mail e senha da equipe; o login fica salvo no aparelho e só termina em **Sair**; desde 07/12/2026 não fecha mais por inatividade, a renovação do login só desconecta se o servidor recusar o login guardado, e as abas abertas se acompanham). Funciona no computador e no celular.
- **Tela inicial:** números clicáveis (Novas, Em contato, Vencendo em 3 h, Agendadas por vocês hoje, Consultas hoje), abas Abertas / Agendadas / Encerradas / Todas e busca por nome, telefone ou protocolo. Os pedidos mais urgentes (prazo mais curto) vêm primeiro. A lista se atualiza a cada 20 s; pedido novo avisa com mensagem, número no título da aba e som opcional.
- **Ficha do pedido:** quem pediu, o que pediu, prazo, situação do atendimento (Nova / Em contato / Resolvida / Descartada), anotações internas, histórico do painel.
- **Agendar sem sair:** a ficha consulta os **horários livres reais** (função `teste-agenda-klingo`, só leitura, até 6 meses, de 30 em 30 dias) para a consulta e o convênio do paciente, com filtros de médico(a), período e dia da semana, atalho **"só o que o paciente pediu"** e marca ★ nos horários que combinam. Escolhe-se **um** horário e confirma-se: o pedido vira *Marcado* e *Resolvida*, e **o paciente vê o horário na tela dele** (Acompanhar pedido). Também dá para **desfazer** o agendamento e **registrar um horário à mão** (consultas que só a equipe agenda).
- **Proteções:** avisa se o horário já foi agendado aqui para outra pessoa; avisa se o pedido mudou enquanto a pessoa olhava; não deixa agendar pedido cancelado pelo paciente; um reenvio atrasado do aparelho do paciente não desfaz o agendamento da equipe.
- **WhatsApp pronto:** modelos (primeiro contato, oferecer horários escolhidos, confirmar agendamento, pedir o que falta); "Abrir no WhatsApp" passa o pedido novo para "Em contato" sozinho.
- **Importante (atualizado em 07/12/2026):** em **PRODUÇÃO** (ambiente de teste desligado), "Marcar este horário no Klingo" **marca de verdade no Klingo**, para o paciente do pedido, pela função `pre-marcacao-klingo` (ação `agendar_equipe`, só equipe logada). O CPF e o nascimento vêm do cadastro do aplicativo ligado ao pedido **pelo telefone + nome** (função do banco `pre_marcacao_identidade_pedido`, só `service_role`; exatamente 1 cadastro, senão recusa) e **nunca passam pelo navegador**. A ação reaproveita as travas da marcação do paciente (cota do Klingo, plano, horário ainda livre, sem marcação repetida no mesmo horário), **não cria cadastro no Klingo** e **não aplica** as regras "primeira consulta / retorno recente" (a equipe decide). **Se não marcar, o painel AVISA:** janela vermelha ("NÃO foi marcado no Klingo" + o motivo e o que fazer) e a mesma caixa fica fixa na ficha até clicar em "Entendi"; nada é registrado como agendado. Se o resultado for incerto (Klingo não respondeu / conexão caiu), o aviso é "NÃO SEI se marcou — confira na agenda do Klingo antes de tentar de novo". Se o Klingo marcou mas o painel não gravou, o aviso é "Marcou no Klingo, mas o painel não registrou — NÃO marque de novo". No **ambiente de TESTE** e em **"Registrar à mão"** continua só gravando no painel (sem Klingo), com o aviso de sempre. Pedidos marcados assim aparecem como "Marcado no Klingo pela equipe (nome)" e podem ser cancelados no Klingo pelo mesmo botão. **Publicação:** (1) rodar `supabase/pre-marcacao-agendar-equipe-klingo.sql`; (2) publicar a função `pre-marcacao-klingo` (versão 1.3); (3) publicar o painel. Desfazer: ver o cabeçalho do SQL (e o painel volta ao anterior ao reverter o commit).
- **Banco (migrações `pre_marcacao_painel_equipe` e `pre_marcacao_agendado_equipe_paciente`):** colunas novas `agendado_em`, `agendado_por`, `historico`; funções `pre_marcacao_listar`, `pre_marcacao_agendar`, `pre_marcacao_desagendar` (só `authenticated` e só admin/atendente ativo; `anon` não executa); `pre_marcacao_consultar` passou a devolver o horário agendado pela equipe; `pre_marcacao_registrar` ganhou a trava do agendamento da equipe.
- **Desfazer tudo:** apagar a pasta `painel/`; no banco, `drop function public.pre_marcacao_listar(jsonb), public.pre_marcacao_agendar(uuid, jsonb), public.pre_marcacao_desagendar(uuid, text);` e recriar `pre_marcacao_consultar` e `pre_marcacao_registrar` sem as linhas do agendamento da equipe (versões anteriores no histórico de migrações).
- **Esqueci a senha:** o botão no login pede o e-mail e o Supabase envia um link; o link abre o painel direto na tela de **senha nova** (mínimo 8 caracteres, com letras e números) e a senha é gravada pelo próprio Supabase Auth. A resposta é a mesma exista ou não a conta. **Configuração necessária (uma vez):** no Supabase, *Authentication → URL Configuration → Redirect URLs*, incluir `https://clinicacsiia.github.io/premarcacao/painel/`; sem isso o link do e-mail volta para o *Site URL* (hoje o do painel antigo). O e-mail sai pelo remetente padrão do Supabase, que tem limite de envios por hora.
- **Privacidade:** os dados dos pacientes ficam só na memória da página; no navegador guarda-se apenas a sessão de login e a opção "Som". A página tem `noindex`.
- **Aba "Indicadores" (07/12/2026):** painel único ao lado de "Pedidos", com tudo em uma página. Só leitura, calculada no navegador com a função que já existia (`pre_marcacao_listar`, até 180 dias e 500 pedidos); **não mudou nada no banco**. Filtro de **período** (09/12/2026: **Hoje**, **Ontem**, **Fim de semana** = sábado e domingo mais recentes, ou **Escolher datas** com início e fim digitados, até 180 dias atrás; a tela abre em Hoje). Não há mais filtro de origem: os indicadores contam **só pedidos reais** (tudo que não é de teste). Blocos: ~~Agora~~ (removido em 09/12/2026); **números do período** com **comparação com o período anterior** (seta e valor; para "Hoje" só mostra o número de ontem): pedidos recebidos, marcadas pelo paciente, agendadas pela equipe, % de pré-marcações que viraram horário, pedidos de WhatsApp, % atendidos pela equipe, tempo mediano até o 1º atendimento, canceladas e prazo encerrado; gráficos de pedidos por dia (14 dias para Hoje/Ontem; por semana a partir de 90 dias) por tipo, consultas marcadas nos próximos 7 dias, hora de chegada (horário da Bahia) e dia da semana; rankings de situação, tipo de consulta, convênio/pagamento, médica(o) (nomes iguais em MAIÚSCULA/minúscula ou com/sem acento são somados em uma linha só), atendimentos por pessoa da equipe, quem será atendido (próprio/filho), período e dia preferidos, e pendências mais comuns. Passar o mouse (ou tocar) numa barra mostra os números; cada gráfico de tempo tem "Ver em tabela". A tela busca no banco o período, o período anterior e no mínimo 30 dias (limite de 180) e se atualiza sozinha a cada ~1 min. Se passar de 500 pedidos, avisa que os números podem estar incompletos; períodos de 90 dias ou mais não têm comparação (passam de 180 dias). Testes: `testes/painel-indicadores.test.cjs`. **Desfazer:** remover o bloco "Indicadores" de `painel/painel.js`, `painel/painel.css` e `painel/index.html`.

## Marcação REAL no Klingo + interruptor do ambiente de teste (01/12/2026)
**Interruptor:** no painel, **⚙ Configurações** (só o administrador muda). **Ligado (padrão)** = tudo como antes, marcação de mentira. **Desligado** = quem entra com o acesso rápido (celular + PIN) marca, remarca e cancela **de verdade** na agenda do Klingo. O valor fica no banco (`config.pre_marcacao_ambiente_teste`, `sim`/`nao`), vale para todos os aparelhos em até ~30 s, fica no registro de alterações (`org_alteracao_log`) e pede confirmação com "Entendi". Na dúvida (sem rede, sem resposta) o paciente cai no **teste**: nunca marca de verdade por engano. Em produção a faixa laranja some e o painel mostra a faixa vermelha "PRODUÇÃO".

**Como marca (função de servidor `pre-marcacao-klingo`, `supabase/functions/pre-marcacao-klingo/`):**
1. O navegador manda só *quem* (o próprio ou o filho do cadastro), a consulta, o convênio/plano e o horário escolhido. **O CPF e o nascimento nunca passam pelo navegador**: o servidor os lê do cadastro do acesso rápido (função `pre_marcacao_identidade`, só `service_role`), exige o **PIN destravado** (30 min) e confere o paciente no Klingo (CPF + nascimento) antes e depois do login.
2. Confere de novo, no Klingo, se o horário ainda existe (a chave do horário e o procedimento vêm do Klingo, nunca do navegador), reserva e marca. Resposta perdida = **"incerto"**: nunca marca de novo sozinho, reconcilia pelo código do pedido (`id_externo = premarc-<protocolo>`) e, se não achar, cai numa pré-marcação com o código para a equipe conferir.
3. Reaproveita o cliente do Klingo testado do `klingo-agendamento` e as mesmas travas do banco (`klingo_agendamento_passar`: limite por IP e por CPF, chave `agendamento_externo_modo`; cota global do Klingo).
4. **Regras da clínica valem:** "primeira consulta só com atendente" (médicas da lista `primeira_consulta_medicas`) e "retorno recente" (mesma especialidade em até `retorno_dias_limite` dias **entre a última consulta e a data escolhida** para a nova consulta, não até hoje (versão de 6 parâmetros de `pre_marcacao_regras`, `p_data` + `p_agendadas`), pela função `pre_marcacao_regras` (mesma chave `klingo_hash(cpf|nascimento)` do chat). Antecedência mínima, prazo de cancelamento e limite de remarcações vêm do servidor (`pre_marcacao_antecedencia_horas`, `pre_marcacao_cancelamento_horas`, `pre_marcacao_max_remarcacoes`; padrão 24 h, 24 h e 2).
5. **Quando não dá para marcar na hora** (sem acesso rápido, sem CPF, sem cadastro na clínica, convênio sem plano na agenda, regra da clínica, consulta que a API não oferece): a tela oferece a **pré-marcação** com o horário como "desejado (provisório)". Horário ocupado volta à escolha do horário. PIN vencido pede o PIN. Klingo fora do ar mostra "Tentar de novo".

**Paciente NOVO (sem cadastro no Klingo) — "primeira vez" (função `pre-marcacao-klingo` v3):** o sexo e o nome da mãe (o Klingo exige o sexo; a mãe é opcional) são perguntados **uma vez**, na primeira marcação, e guardados no cadastro do acesso rápido (`app_paciente`/`app_filho`: colunas `sexo` e `mae`, gravadas por `pre_marcacao_dados_salvar`, só `service_role`, com o PIN destravado); vale para quem é novo e para quem já tinha cadastro sem esses dados. Com os dados, e **só depois** de conferir plano, horário e as regras da clínica, o servidor cria o **pré-cadastro no Klingo** (`/externo/register`, com as mesmas travas da página pública: uma marca por CPF em `klingo_identidade`, teto de 40 por dia, resposta perdida nunca registra de novo) e marca. A tela final mostra o aviso **"Primeira vez na clínica"** (a recepção completa o cadastro; levar documento com foto e a carteirinha). O celular e o e-mail vêm do cadastro do responsável. Nome com uma palavra só, celular ausente ou CPF repetido com outro nascimento caem na equipe. **Nada disso foi testado contra o Klingo de verdade** (só com respostas inventadas): o primeiro cadastro novo real deve ser acompanhado pela equipe.

**CPF repetido, ausente ou errado (01/12/2026):** antes de marcar, o servidor confere o cadastro. Se o CPF aparece em **mais de uma pessoa do mesmo cadastro** (criança com o CPF do responsável, ou irmãos com o mesmo CPF) → `cpf_repetido`; se **falta o CPF** → `sem_cpf`; se o Klingo devolve um cadastro cujo **nascimento não bate** (CPF ou data errados, ou mais de um cadastro com o CPF no Klingo) → `nao_confere`. Nesses casos a tela mostra **"Atualize o cadastro para marcar direto"**, diz o que está errado (e com quem o CPF repete) e avisa que **sem atualizar o pedido vira pré-marcação: a equipe confirma e não dá para marcar direto até o cadastro estar certo**. Dois botões: **Atualizar o cadastro agora** (abre `acesso/?ir=dados`, Meus dados; o pedido fica guardado e a pessoa volta e marca de novo) e **Seguir como pré-marcação**. Remarcar e cancelar não são barrados. No banco: `app_cpf_repetido_com` (só no mesmo cadastro; o mesmo CPF em contas diferentes é legítimo, por exemplo os dois pais).
**No cadastro do acesso rápido (`acesso/`, v3.6):** novo passo **"Seu cadastro na clínica"** (depois do CPF, antes do número de confiança): sexo, nome da mãe (opcional) e **CPF de cada filho (opcional)**, com o aviso de que cada pessoa precisa do próprio CPF e de que **sem CPF a marcação fica como pré-marcação**. O sexo e a mãe são guardados logo depois de criar a conta (`app_pessoa_dados_salvar`). Os CPFs repetidos são recusados na hora (no passo e em `app_pessoa_cpf_salvar` / `app_pendencia_responder`). Em **Meus dados**: linha "Cadastro na clínica" (sexo e mãe, informar/alterar), aviso de CPF repetido com quem repete, e aviso quando a criança está sem CPF. A tela do CPF deixou de sugerir "o do responsável". Quem já tinha cadastro sem sexo e mãe responde em Meus dados ou na primeira marcação. **Dados atuais (01/12/2026): de 379 crianças ativas, 97 usam o CPF do responsável, 30 estão sem CPF e há 12 grupos de irmãos com o mesmo CPF**: elas vão ser pedidas para atualizar na primeira tentativa de marcar.

**Cancelar e remarcar:** pelo "Acompanhar" do paciente. O voucher é o que o **servidor** guardou (`pre_marcacao_real`), nunca um número vindo do navegador; só cancela o que está entre as marcações ativas da própria pessoa. Menos de 24 h antes: só pelo telefone. Remarcar usa a remarcação do Klingo (cancela a vaga antiga sozinho). O painel tem **"Cancelar no Klingo"** na ficha de uma marcação real (login da equipe conferido dentro da função). O "Agendar" do painel continua só registrando (não lança no Klingo).

**Limites conhecidos:**
- Só marca quem tem **CPF próprio no cadastro do acesso rápido**, **sem repetir o de outra pessoa do mesmo cadastro** (ver "CPF repetido, ausente ou errado" abaixo). **Criança que usa o CPF do responsável** (a tela do acesso rápido aceita isso quando a criança não tem CPF) **não marca direto**: o Klingo só é consultado por CPF e devolveria o cadastro do adulto (o nascimento não bate e o sistema recusa de propósito); ela faz pré-marcação e a equipe a cadastra. O chat da clínica tem a mesma limitação (identifica só por CPF + nascimento).
- Só as consultas que a API do Klingo oferece (`klingo_especialidade.liberada_api`): pediatria, neurologia (neuropediatra) e as demais liberadas. O resto segue como pré-marcação.
- Marcações de teste feitas antes de desligar o teste continuam de mentira (a tela avisa "Marcação de teste: não vale na clínica").
- **Não foi feita nenhuma marcação real durante o desenvolvimento** (não há ambiente de teste do Klingo): a primeira marcação real deve ser feita por uma pessoa da equipe, com um paciente de teste, e cancelada em seguida.

**Desfazer:** ligar o teste de novo no painel (volta na hora). Para remover de vez: ver o cabeçalho de `supabase/pre-marcacao-modo-real.sql` e apagar a função `pre-marcacao-klingo`. **Testes:** `testes/` (95 testes com respostas inventadas; ver `testes/LEIAME.md`).

Endereço publicado: https://clinicacsiia.github.io/premarcacao/

## Ajustes em "Suas solicitações" (01/12/2026, v20261201d)
- **Apagar o que já terminou:** cartões cancelados, vencidos, "equipe não conseguiu", encerrados ou atendidos ganham **Apagar da lista** (e, havendo mais de um, **Apagar todas as encerradas**). Só tira do aparelho; o registro na clínica/painel continua.
- **Dados pendentes ficam "Pendente":** a pré-marcação a que ainda faltam dados (foto da carteirinha, médico e horário etc.) mostra **"Pendente · faltam dados"** em vez de "aguardando equipe". Quando a equipe entra em contato, o cartão passa a dizer isso.
- **Completar e responder "Não":** não transforma mais a pré-marcação em "Equipe avisada" (nem perde o prazo). Ela continua pendente até o prazo. "Equipe avisada" só nasce de quem diz "Não" logo na pergunta inicial; esse cartão agora também mostra "Faltou informar: …".

## Médicos na pré-marcação, ao vivo (01/12/2026)
- A tela de médicos **sempre mostra quem atende a consulta**: Particular ou convênio, com ou sem horário livre. Antes, para Particular sem horário (ex.: consulta fora da API), a lista não aparecia e o resumo ficava com "Médico(a) de interesse" em branco.
- Fonte: agenda do Klingo pelo pagador escolhido (quem tem horário) + cadastro `consulta_medicos` (quem atende, mesmo sem horário). Sem nomes para o plano, usa o Particular como referência (`NOTA_REF`).
- Ao vivo: "Atualizado às HH:MM" + botão **Atualizar** (ignora o cache de 60 s) e conferência automática a cada 60 s enquanto a tela está aberta (só redesenha se algo mudou). O cadastro de médicos agora expira em 5 min.
- Se a agenda ou o cadastro falham e não há nomes, aparece "Tentar de novo" (não mais uma lista vazia).
- "Fazer pré-marcação" sem escolher médico grava "Tanto faz"; o resumo mostra "Tanto faz · a equipe escolhe". Nunca fica em branco.
- Período e dia preferidos continuam sendo perguntados depois do médico e não filtram a lista.
- Teste: `testes/marcacao-medico.test.cjs`.

## Revisão de textos, prazo de 24 h e "plano → produto" (03/12/2026)
Reunião com a diretoria: **quem completa a pré-marcação é o próprio paciente**, voltando ao link em até 24 horas; não é a equipe que "verifica as pendências". Passado o prazo, o pedido é **cancelado** e é preciso fazer uma **nova** pré-marcação.
- **Aviso fixo do prazo** (faixa amarela abaixo da barra de progresso, fora da rolagem, `#marcAvisoPrazo`): "**Você tem 24 horas para confirmar o que falta**" + "entre neste link de novo e complete a pré-marcação". Aparece (1) nas primeiras telas (pagamento, plano de saúde, produto, carteirinha, consulta), (2) durante toda a pré-marcação e (3) ao completar, com o tempo que ainda resta ("Você ainda tem 5 h 17 min…"). Acompanha o prazo configurado (não fica fixo em 24). Quando o pedido só a equipe pode concluir (consulta só da equipe, regra da clínica, falha do servidor) a faixa diz apenas "A pré-marcação não garante o horário. A equipe vai conferir…" (`precisaCompletar`).
- **Ao voltar ao link** (`avisarRetorno`, ~1 s depois de abrir): pop-up "Você tem uma pré-marcação pendente" com **as horas que restam**, o que falta informar e o botão **Completar agora** (leva direto ao primeiro item pendente). Se já venceu: "Sua pré-marcação expirou… o pedido foi cancelado. Para marcar, faça uma nova" (avisa **uma vez só** por pedido; guarda em `teste_marc_aviso_vencido_v1`). "Agora não" não insiste de novo na mesma visita. O botão "Acompanhe suas solicitações" da tela inicial também mostra "Pré-marcação pendente: faltam X h Y min para completar".
- **Suas solicitações:** pedido vencido aparece como **"Cancelada · prazo encerrado"** (mesmo antes de o servidor atualizar), sem "Completar agora", com **Fazer uma nova pré-marcação** e **Apagar da lista**; o pendente diz "Pendente · você precisa completar", "Falta você informar: …" e "Você tem até dd/mm hh:mm para completar".
- **Textos revisados** (tela, resumo, resultado, pop-up de ciência, política de cancelamento, cadastro do acesso rápido e mensagem "Pedir o que falta" do painel): saiu "a equipe vai confirmar/conferir" onde é o paciente quem informa. A **política** passou a ser gerada a partir do prazo (`politicaDe` em `integracao-simulada.js`), para não ficar presa a uma cópia antiga guardada no aparelho. A frase "A pré-marcação não garante o horário" vem primeiro (pop-up e tela da pré-marcação). **Continua com a equipe** (e o texto diz isso): consulta que só a equipe agenda, horário a menos de 24 h do agora, a confirmação final da equipe quando nada falta ao paciente, regra da clínica/cadastro e o caminho "Não, obrigado(a) → a equipe chama no WhatsApp".
- **Nomes:** a 1ª escolha do convênio é o **plano de saúde** (Amil, Bradesco…, tela "Qual é o seu plano de saúde?") e a 2ª é o **produto** do plano (tela "Qual é o seu produto?", "O produto está escrito na carteirinha"). Barra de progresso ("Etapa 3 de 9 · Produto"), chips do topo ("Produto Amil 400"), pendência ("Produto do plano" / "Plano de saúde"), resumo ("Convênio · plano: Amil · produto: Amil 400") e ficha do painel ("plano: … · produto: …") acompanham. **Só o que o paciente lê mudou**: ids e campos internos (`convId`, `plano`, `planoId`, pendência `convenio`/`plano`) são os mesmos, então nada muda no banco, no Klingo nem nos pedidos antigos.
- **Dia e horário:** passos numerados "**1. Escolha o dia**" (calendário) e "**2. Escolha o horário**" (o dia escolhido é o título da lista, com ‹ › para o dia anterior/seguinte); filtros com rótulo (**Período**, **Dia da semana**); o horário escolhido ganha ✓; saiu o botão "Ir para o dia mais próximo" (o calendário já abre no dia mais próximo). Dia e hora se escrevem sempre "sábado, 5 de dezembro **às** 09:30". **Duplicação removida:** na tela "Qual horário você prefere?" o período e os dias da semana eram pedidos duas vezes (filtros do calendário e um bloco embaixo); agora são **os próprios filtros do calendário** (com "Tanto faz" no período) e ficam guardados como preferência. Sem horário real para mostrar, o bloco "Melhor período / Dias da semana" continua sendo o único.
- Teste: `testes/pre-marcacao-prazo.test.cjs` (17 casos).


## Primeira consulta com médica específica, versão 90 dias (06/12/2026)
- Aba **👩‍⚕️ Primeira consulta** no painel (admin edita, atendente só vê): liga/desliga a regra, lista das médicas e janela em dias (padrão 90).
- Para as médicas da lista, o paciente (ou o filho que será atendido) marca sozinho só se tem **atendimento realizado com ela nos últimos 90 dias** (`consulta_feita`, vinda do relatório do Klingo a cada 10 min) **ou** liberação manual da atendente. Senão: aviso e **pré-marcação**. Só consulta; as outras médicas não mudam.
- Dupla trava: ação `checar_medico` da função `pre-marcacao-klingo` avisa logo depois de escolher a médica (não vale para "Tanto faz"); na hora de marcar, `pre_marcacao_regras` confere de novo.
- Banco: `primeira_consulta_checar`, `primeira_consulta_config_ler/gravar`, config `primeira_consulta_dias` (SQL na seção 9 de `supabase/pre-marcacao-modo-real.sql`, já aplicada em produção). O histórico só existe desde 30/08/2026: quem foi atendido antes precisa de liberação manual.

## Problema de CPF avisa o responsável (07/12/2026, marcacao.js v20261207a, painel.js v20261207c)
Caso real: pedido de criança parou com "Falta o CPF no seu cadastro". O pai escolheu **Seguir como pré-marcação**, mas a tela final só dizia "a equipe vai conferir e falar com você": ele não sabia que precisava informar o CPF nem que havia prazo de 24 h.
- **O CPF vira pendência que o próprio responsável resolve** (`pendIds` ganhou o item `cpf`, guardado em `estado.cpfPend`). Vale para os quatro motivos: falta o CPF, CPF repetido, a criança usa o CPF do responsável e CPF/nascimento que não batem. A lista "O que falta você informar" diz qual (ex.: "CPF de Ana Souza no cadastro"; até 120 letras, limite do servidor).
- **Tela final** (e a tela da pré-marcação): "O que falta você informar", o **prazo de 24 h**, o aviso **"Para confirmar, acerte o CPF"** e o botão **Atualizar o cadastro agora** (leva a `acesso/?ir=dados`). O pedido aparece em **Acompanhar** como "Pendente · você precisa completar", com a bolinha de pendência e o pop-up ao voltar ao link.
- **Completar agora** num pedido de CPF abre a tela **"Acerte o CPF para confirmar"**: Atualizar o cadastro agora / Já atualizei: continuar / Agora não. Ao continuar, o horário é conferido de novo e o pedido vira **marcação com o mesmo protocolo**. Se o CPF continuar errado, o servidor recusa de novo e volta à tela de atualizar (o pedido segue pendente).
- **Pedidos antigos** (guardados antes desta mudança, sem pendência): ao abrir o link, `repararCpfAntigo` lê o motivo, cria a pendência e reenvia o pedido à equipe. Só mexe em pré-marcação aberta, dentro do prazo, que a equipe ainda não pegou.
- **Painel:** o motivo deixou de ser "Problema com o CPF no cadastro" para todos os casos: agora diz **Falta o CPF da criança / CPF repetido / A criança usa o CPF do responsável / CPF ou nascimento não batem**, com o que fazer. No WhatsApp, pedido com problema de CPF já abre no modelo **Pedir o que falta**, com o item de CPF (também nos pedidos antigos) e a opção de mandar o CPF pelo WhatsApp.
- Nada mudou no servidor nem no banco.
- Teste: `testes/pre-marcacao-cpf.test.cjs` (12 casos). Dois testes de `marcacao-real-telas` mudaram de texto: a pré-marcação agora mostra a lista "O que falta você informar" e a explicação personalizada (nome da criança, com quem o CPF repete).

## Regras v2 da pré-marcação (08/12/2026) — PREPARADAS NO CÓDIGO, AINDA NÃO ATIVAS

Nada abaixo está aplicado no banco nem publicado nas funções: depende de aprovação explícita (passo a passo no fim).

- **Primeira consulta (só Geanne, Livia e Ludmila):** quem NÃO foi atendido pela médica nos últimos 365 dias (`primeira_consulta_dias`) marca direto, mas só vê horários com **2 blocos seguidos** (mesma médica, unidade e dia, até 30 min de distância: 20 min Geanne/Livia, 30 min Ludmila). O servidor reserva e marca os dois (`premarc-<protocolo>` e `premarc-<protocolo>-b`); **se o 2º falhar, o 1º é cancelado** (se nem isso der, o pedido fica gravado com aviso "ATENÇÃO" para a equipe). Quem já foi atendido marca 1 bloco. Qualquer outra médica marca direto como sempre. Cancelar cancela os 2; remarcar uma consulta de 2 blocos pede cancelar e marcar de novo.
- **Retorno recente (30 dias):** o dia 30 exato é bloqueado (libera do dia 31). A regra também conta consultas já **marcadas e ainda não feitas** (a função passa os vouchers ativos em `p_agendadas`). Ao cair na regra, a tela diz "seu último atendimento foi em X; você pode marcar a partir de Y" e só mostra horários dessa data em diante.
- **Consultas só da equipe liberadas só na pré-marcação:** cardiopediatra (416), gastropediatra (1471), ortopediatra (1474), pela config `pre_marcacao_consultas_extra` (`{"416":"225120","1471":"225165","1474":"225270"}`), sem mexer no chat do WhatsApp. Endocrino (1470) fica de fora (≈1 horário em 90 dias).
- **Horários sempre frescos:** cache da função e da tela de 60 s → 15 s. `teste-agenda-klingo` v1.4 também aceita horários cuja médica atende a consulta no catálogo (o Klingo rotula a neuropediatra Geanne como 1096, não 1472) e devolve `par` em cada horário.
- **SQL:** `supabase/pre-marcacao-regras-v2.sql` (backup das funções, colunas `voucher2/id_externo2/hora2`, modo `blocos`, `pre_marcacao_regras` de 6 parâmetros, ativação e desfazer comentados).
- **Ordem para ligar (cada passo só com "pode aplicar"):** 1) rodar o SQL (partes 0, C, B, A); 2) publicar `teste-agenda-klingo`, `teste-opcoes-klingo` e `pre-marcacao-klingo`; 3) publicar a tela (`integracao-simulada.js`, `marcacao.js`); 4) ativar a config (extras, 365 dias, modo `blocos`). Desfazer: bloco "Voltar ao que era" no fim do SQL.
- **Pendências deliberadas (decidir depois):** lembrete automático no WhatsApp para a foto da carteirinha; criança sem CPF bloqueando o pedido. A dupla reserva com voucher real nunca foi testada contra o Klingo (só reserva/liberação), então o primeiro teste real deve ser com cadastro de teste combinado.
- **Limpeza:** apagar a função `teste-reserva-klingo` (hoje só um stub) no painel do Supabase e trocar o `ia_segredo`.

## WhatsApp da clínica e prazos do envio (08/12/2026) — fase 1 da confirmação pelo WhatsApp
- O número do WhatsApp da clínica **não fica mais fixo no código**: o administrador muda em **Painel > Configurações > "WhatsApp da clínica"**, junto com o **prazo para o paciente enviar** (1 a 168 h, padrão 24) e o **aviso de prazo chegando** (1 a 72 h, padrão 6, sempre menor que o prazo).
- Servidor: `supabase/pre-marcacao-whatsapp.sql` (**precisa ser aplicado no banco**). Chaves em `config`: `pre_marcacao_whatsapp`, `pre_marcacao_prazo_horas`, `pre_marcacao_whatsapp_aviso_horas`. `pre_marcacao_modo()` passa a devolver `whatsapp` e `whatsapp_aviso_horas`; `pre_marcacao_whatsapp_definir()` é só para administrador e grava no registro de alterações.
- Site: `CSI_SIM.whatsapp()`, `whatsappLink(texto)`, `whatsappBonito()` e `avisoPrazoHoras()`. Se o servidor não responder, vale o último número válido guardado no aparelho e, na falta dele, o padrão (71) 99980-3806: o link nunca quebra. O rodapé, o aviso de "acesso não abriu", o chat de unidade não autorizada e o pedido LGPD já usam o número configurável.
- Ainda fixo (texto estático, a trocar na fase 2): `sentinela.js`, `termos.html` e `privacidade.html`.
- Próximas fases: botão "Enviar mensagem no WhatsApp" com mensagem pronta, estado `aguardando_envio_whats`, aviso de prazo chegando e coluna no painel.

## Confirmação pelo WhatsApp — fase 2 (08/12/2026)
- Toda **pré-marcação** termina com um passo a mais: o paciente toca em **"Enviar mensagem no WhatsApp"** (abre `wa.me/<número das Configurações>` com a mensagem pronta: protocolo, paciente, telefone, consulta, médica, pagamento/convênio/plano, horário ou preferência, o que falta e o motivo). A **marcação direta** não muda.
- No resumo da pré-marcação o botão é **"Confirmar e enviar no WhatsApp"**: registra o pedido e já abre o WhatsApp com a mensagem pronta. Se o navegador bloquear a nova aba, o botão da tela de resultado continua valendo.
- **Foto da carteirinha:** o link do WhatsApp só leva texto e a foto não vai para o painel (fica no aparelho). Quando há foto, a mensagem avisa e a tela pede para o paciente anexá-la na conversa (clipe 📎). Foto no painel fica para depois (armazenamento privado, LGPD).
- Depois de tocar no botão aparece **"Você enviou a mensagem?"**: **Sim, enviei** grava `dados.whatsapp.enviadoEm`; **Não enviei ainda** mantém a pendência até o prazo. O site não consegue ver o envio dentro do WhatsApp, por isso a confirmação é do paciente; a equipe confirma ao ver a mensagem chegar.
- Pendência de envio: aparece no resumo ("Último passo"), no pop-up de ciência, no resultado ("Falta enviar a mensagem no WhatsApp"), em "Suas solicitações", no sino e no pop-up ao voltar ao link. Vale o mesmo prazo da pré-marcação (configurável). Pedido vencido sem envio continua virando "Cancelada · prazo encerrado".
- **Estado:** nesta fase o envio é um campo (`dados.whatsapp.abertoEm` / `enviadoEm`), **sem novo status no banco**: o pedido segue `aguardando_equipe`. O campo viaja junto com o pedido para o painel, que ainda não o mostra (fase 4).
- Ainda para a fase 3: aviso de "prazo chegando" (usa `avisoPrazoHoras()`). Ainda fixos: `sentinela.js`, `termos.html`, `privacidade.html`.

## Atualização forçada (08/12/2026)
- `index.html` e `painel/index.html` têm a meta `csi-versao` e um pequeno script: ao abrir, a cada 5 min e ao voltar para a aba, a página busca a si mesma no servidor (sem cache). Se a versão mudou, mostra "Nova versão disponível. Atualizando…" e recarrega, **uma vez por versão** (não entra em ciclo). O estado da marcação fica guardado no aparelho.
- **A cada publicação:** trocar o número da meta `csi-versao` (nos dois arquivos) e os `?v=` dos scripts alterados. Versão atual: `20261209d` (painel `20261209c`) (aparece bem pequena no canto inferior direito da tela inicial).
- Limite: quem está com uma versão **anterior a esta** não tem o script; essa pessoa só atualiza quando o navegador buscar a página de novo (o GitHub Pages deixa a página em cache por até ~10 minutos) ou ao reabrir o link.


## Revisão de textos (08/12/2026, v20261208f)
- Pop-up de ciência e resumo usam o mesmo nome de botão: **"Confirmar e enviar no WhatsApp"**.
- Saiu "a equipe confere e chama você" / "falar com você": o paciente confirma enviando a mensagem pelo WhatsApp (tela "Quer deixar uma pré-marcação?" e aviso fixo do topo).
- **Condições:** a 1ª linha da política é só de pré-marcação (`politicaPara()` em `marcacao.js`). Sem nada a completar, ela diz "envie a mensagem no WhatsApp em até N horas"; marcação direta não a vê, nem no cartão "Cancelar ou remarcar" do resultado. As horas de cancelamento e o limite de remarcações do texto vêm do servidor (`cancelamento_horas`, `max_remarcacoes`), não mais fixos.
- Removido o resultado "Equipe avisada / Vamos chamar você no WhatsApp" (não era mais alcançável) e o aviso "O pedido fica guardado até…" (repetia o "Envie até…" do bloco do WhatsApp).
- Pequenos: "Agendada pela equipe" (consulta é feminino); ponto final no subtítulo do pagamento; "(valor fictício de teste)" só aparece com o teste ligado.
- **Ainda para o jurídico (não alterado):** `termos.html` e `privacidade.html` descrevem o chat antigo (assistente, foto do pedido, exames) e não citam a pré-marcação com prazo, a confirmação pelo WhatsApp (a mensagem vai com nome, telefone, consulta e convênio), a foto da carteirinha nem o registro de ciência (data/hora, fuso, aparelho, navegador).

## Envio pelo WhatsApp: por que a mensagem podia não chegar (09/12/2026, site v20261209b, painel v20261209c)
- **O sistema não envia WhatsApp sozinho.** Ele abre o WhatsApp do celular do paciente com a mensagem pronta; só chega à clínica se o paciente tocar em Enviar. "Sim, enviei" é só a declaração dele: a conferência real é feita depois pelo Klingo (quando o paciente aparece como marcado).
- **Aviso ao paciente (24 h, configurável):** resolver sozinho o que falta (a consulta é marcada) **ou** enviar a mensagem pelo WhatsApp para a equipe poder ajudar; passado o prazo, a pré-marcação é cancelada. Textos no aviso do topo, pop-up de ciência, tela "Quer deixar uma pré-marcação?", resumo, política de condições, tela final, bloco do WhatsApp e pop-up ao voltar ao link.
- **WhatsApp abre na mesma página** (antes: aba nova, que o navegador podia bloquear). Ordem: registra o pedido, marca "abriu o WhatsApp", espera o servidor receber (até 3 s; sem rede segue e reenvia depois) e só então sai. O botão verde de "Acompanhar" faz o mesmo. `integracao-simulada.js`: `sincronizarAgora()` e `keepalive` no envio.
- **Defeito corrigido na fila de envio:** se o pedido mudava enquanto o envio estava a caminho (ex.: abriu o WhatsApp logo após registrar), o site marcava tudo como enviado e a mudança nunca chegava ao servidor. Agora só marca como enviado se o pedido não mudou no meio; a versão nova segue na fila.
- **Painel:** cartão/filtro **"Sem envio do paciente"** (pré-marcação aberta sem "Sim, enviei"; abrir o WhatsApp sem informar conta como sem envio), linha **"WhatsApp do paciente"** na ficha (não abriu / abriu sem informar / informou que enviou, com horários), selo vermelho e cartão urgente quando falta menos que o "Avisar quando faltar" das Configurações, e o indicador **"Pré-marcações com envio informado"**.
- **Precisa do SQL `supabase/pre-marcacao-whatsapp-estado.sql`** (a função `pre_marcacao_listar` passa a devolver `whatsapp`). Sem ele o painel funciona como antes e esconde esses itens (o indicador mostra "Aguardando o banco…").
- **Textos de "primeira consulta" e "retorno recente"** (função `pre-marcacao-klingo`, `MSG_REGRA`): agora dizem que o paciente envia a mensagem e a equipe responde por lá (antes: "a equipe entra em contato", que contradizia o site). Precisa publicar a função. Pedidos antigos guardam o texto antigo no motivo.

## Status real para o paciente + relatório do Klingo que "voltava sozinho" (09/12/2026, v20261209a)
**O que o paciente passa a ver**
- Enviar a mensagem pelo WhatsApp **não é estar marcado**. O cartão diz **"Em análise · a equipe vai verificar a disponibilidade"** (ou "Mensagem enviada · a equipe vai verificar a disponibilidade") e explica: o horário ainda não está marcado, e quando a equipe marcar a tela muda sozinha.
- Se a equipe marcar **direto no Klingo** (sem usar o painel), o pedido muda para **Marcado** sozinho, com o horário que está no Klingo; depois acompanha **Presença confirmada**, **Atendido**, **Não compareceu**, **Cancelada pela clínica** e **Em remarcação**.
- Marcação feita pela equipe no Klingo **não mostra Remarcar/Cancelar** (mexeria só na tela, não no Klingo): o texto manda falar com a clínica. Marcação feita pelo próprio site continua com os dois botões até o Klingo dizer que acabou.

**Como funciona (servidor)**
- A função de borda `sync-jornada-klingo` lê o relatório **14359** (Agendamentos – Visão Consolidada por Marcação Data Agendado) a cada ~30 s e grava em `jornada_exame`.
- `pre_marcacao_conciliar_klingo()` (pg_cron `pre-marcacao-conciliar`, 1x por minuto; arquivo `supabase/pre-marcacao-conciliar-klingo.sql`) liga cada pedido a uma marcação do Klingo:
  1. pedido feito pelo site: o **voucher** é o número da marcação (ligação exata);
  2. pedido que a equipe atendeu direto no Klingo: **telefone (hash) + nome** do paciente + **consulta criada depois do pedido**. Se houver mais de uma candidata, só liga se o horário do pedido desempatar; senão conta como "ambíguo" e **não liga**. Só consulta (procedimento `CONSULTA*`); exame não é ligado sozinho. Pedido cancelado pelo paciente nunca é reaberto; pedido "vencido" pode ser ligado.
  3. pedidos já ligados: acompanha status, confirmação, mudança de horário e remarcação (procura a **única** marcação sucessora). Nunca conclui "cancelado/sumiu" por falta de dado.
- Colunas novas em `pre_marcacao`: `klingo_marcacao_id`, `klingo_status`, `klingo_confirm`, `klingo_para`, `klingo_visto_em`, `klingo_origem` (`site` ou `equipe_klingo`). `pre_marcacao_consultar` devolve o objeto `klingo` (status, confirmacao, origem, visto_em) e o site o guarda em `s.klingo` (`integracao-simulada.js`, `atualizarStatus`).
- Teste a seco: `select public.pre_marcacao_conciliar_klingo(false);` (não grava). Primeira rodada real ligou 3 pedidos que a equipe havia marcado direto no Klingo (7/12) e ficou "aguardando" no site.
- **Desfazer:** `select cron.unschedule('pre-marcacao-conciliar'); drop function public.pre_marcacao_conciliar_klingo(boolean);` (as colunas `klingo_*` podem ficar).

**O relatório "voltando sozinho" (causa e correção)**
- O relatório 14359 foi reconfigurado no Klingo: saiu o filtro de data da consulta, ficou **"Data Agendado Em"** (padrão *Hoje*) e **Responsável** com padrão `biclinicacsi`. A leitura antiga mandava um filtro que o Klingo **ignora em silêncio**, então só vinha "hoje, só do site" e a Jornada ficava vazia.
- A função agora **lê os filtros do próprio relatório a cada chamada** (`inputs`): acha o filtro de data pelo nome (`marcado_em`), limpa qualquer outro filtro com valor padrão (ex.: Responsável) e **confere na resposta** se o que enviou foi o que o Klingo aplicou; se o Klingo mudou os filtros de novo, refaz a chamada corrigida uma vez e, se não der, **grava o erro** (`jornada_klingo_falha`) em vez de achar que "não há marcações". Faltando o filtro de data, o erro diz isso em português.
- Janelas: **rápido** 3 dias a cada ~30 s; **completo** 60 dias a cada ~10 min; **histórico** 360 dias em fatias de 30 (modo `historico`, corpo `{"modo":"historico"}`; grava só `consulta_feita`, quem já foi atendido). Os dados do Klingo neste relatório começam em **29/08/2026**.
- Limite conhecido: como o relatório filtra por "Agendado Em", mudanças em marcações **antigas** (check-in, cancelamento de algo agendado há semanas) chegam pela leitura completa, a cada ~10 min, não em 30 s.
- Rodada do **histórico de 360 dias** feita em 09/12 (30.795 linhas do Klingo em 8 s, 15.790 consultas atendidas). `consulta_feita` passou de ~16 mil para ~32 mil linhas: as antigas (id `a:…`, do relatório 14637) e as novas (id numérico, do 14359) descrevem os mesmos atendimentos. É inofensivo: `primeira_consulta_ok` e `retorno_recente_ok` só perguntam "existe?" / "o mais recente", nunca contam linhas.
- Lotes de 25 linhas (e divisão automática ao tomar timeout do banco, erro `57014`): a primeira carga de ~450 marcações novas estourava o limite de 8 s.
- Testes: `testes/sync-jornada-klingo.test.mjs` (leitura/filtros/janelas) e `testes/status-klingo-paciente.test.cjs` (telas do paciente).

## Revisão dos textos da tela final da pré-marcação (09/12/2026, site v20261209d)
- Ordem: primeiro **"O que falta você informar"**, depois o bloco do WhatsApp, depois o prazo (antes a lista vinha por último e os textos de cima já falavam dela).
- Prazo dito uma vez só nesta tela: o bloco do WhatsApp só repete a data quando não há "O que falta" (nesse caso não existe o aviso de prazo). Uma só palavra para o que a pessoa faz: **resolver** o que falta (antes: resolver, confirmar e completar) e uma só para o que se perde: **pré-marcação** (antes: pedido e pré-marcação).
- "Envio ainda não confirmado" virou **"Falta enviar a mensagem no WhatsApp"** (também na linha "Situação" e em Acompanhar). "Resolva o que falta sozinho (a consulta é marcada)" virou "Se preferir, resolva o que falta neste link e a consulta é marcada". "Faça isso" (sem dizer o quê) virou "Envie até …".
- "Toque no botão verde" (havia dois botões verdes) virou **"toque em “Abrir WhatsApp para enviar”"**. O texto do botão agora fica centralizado na vertical.
- Testes ajustados: `pre-marcacao-whatsapp-envio` e `pre-marcacao-cpf`.

