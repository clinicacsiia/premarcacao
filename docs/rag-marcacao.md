# Base de conhecimento (RAG) — como funciona a marcação e o que os pacientes perguntam

Gerada em 17/12/2026 a partir de:
- **Site hoje** (`LEIAME.md`, `marcacao.js`, `integracao-simulada.js`, funções do Supabase): fluxo de marcação direta e pré-marcação, regras das médicas e prazos.
- **Conversas antigas do chat/WhatsApp** (Supabase, tabelas `conversas` e `mensagens`, 29/10/2026 a 09/12/2026, sem conversas de teste): ~800 conversas, 6.682 mensagens de pacientes, 8.332 de atendentes. Só o conteúdo das perguntas e das respostas foi aproveitado; **nomes, telefones, e-mails, CPF e números de carteirinha foram retirados**.

## Como usar
Cada bloco abaixo (começa com `### [ID]`) é um trecho independente para indexar. Campos:
- **Perguntas**: como o paciente costuma escrever (use para a busca por semelhança).
- **Resposta**: o que o assistente deve responder.
- **Regra**: a regra de negócio por trás, para o assistente não inventar.
- **Frequência**: quanto aparece nas conversas (alta/média/baixa).
- **Status**: `vigente` (confere com o site de hoje) ou `confirmar` (veio de conversa de atendente e pode ter mudado; a clínica precisa validar).

O arquivo `docs/rag-marcacao.jsonl` é a mesma base, um bloco por linha, pronto para gerar embeddings.

**Regras para o assistente que usar esta base**
1. Nunca confirmar horário, valor ou cobertura de convênio que não esteja num bloco `vigente`; em caso de dúvida, mandar para o WhatsApp da equipe.
2. Pré-marcação **não garante** o horário. Enviar a mensagem no WhatsApp **não é** estar marcado.
3. Não pedir nem repetir CPF, carteirinha ou dados de saúde no texto da resposta.

---

## 1. Visão geral e fluxo do site

### [FLUXO-01] Como marcar uma consulta pelo site
- **Perguntas**: "como faço para marcar?", "quero agendar uma consulta", "como funciona o agendamento", "marcar pelo site"
- **Resposta**: Pelo site você entra com o acesso rápido (celular + PIN) e segue as etapas: forma de pagamento (Particular ou Convênio), plano de saúde e produto, carteirinha, consulta, médico(a) e horário. No fim confere o resumo, aceita as condições e confirma. Se tudo estiver certo e houver horário livre, a consulta fica **marcada na hora**. Se faltar alguma informação ou não houver horário que sirva, vira uma **pré-marcação**.
- **Regra**: ordem das etapas: pagamento → plano de saúde → produto → carteirinha → (pré-marcação Sim/Não, se não souber algo) → consulta → médico(a) → horário → condições → resumo → resultado. Só marca direto quem tem CPF próprio no cadastro do acesso rápido.
- **Frequência**: alta
- **Status**: vigente

### [FLUXO-02] Diferença entre MARCAÇÃO e PRÉ-MARCAÇÃO
- **Perguntas**: "já está marcado?", "o que é pré-marcação?", "minha consulta está confirmada?", "só recebi pré-marcação", "isso garante meu horário?"
- **Resposta**: **Marcação** é consulta confirmada, com horário reservado na agenda (selo verde, com protocolo). **Pré-marcação** é um pedido registrado quando não deu para concluir na hora (falta plano, carteirinha, CPF, não há horário livre etc.). Ela **não garante o horário**: você tem 24 horas para completar o que falta ou enviar a mensagem pelo WhatsApp; passado o prazo, o pedido é cancelado e é preciso fazer outro.
- **Regra**: selo verde "MARCAÇÃO confirmada" × amarelo "PRÉ-MARCAÇÃO registrada". Prazo configurável (hoje 24 h).
- **Frequência**: alta
- **Status**: vigente

### [FLUXO-03] Preciso criar acesso para marcar? (acesso rápido, PIN)
- **Perguntas**: "tenho que cadastrar?", "esqueci o PIN", "não consigo entrar", "não abre o acesso", "primeira vez, o que preciso?"
- **Resposta**: Sim. O acesso rápido usa o número de celular e um PIN e guarda os dados seus e dos seus filhos (nome, nascimento, CPF de cada pessoa). Quem já é cadastrado entra com celular + PIN. Se o PIN venceu ou o acesso não abriu, o site pede o PIN de novo ou oferece falar com a equipe pelo WhatsApp.
- **Regra**: cadastro completo em `acesso/` (nome, nascimento, filhos, CPF, PIN). PIN destravado vale 30 min.
- **Frequência**: média
- **Status**: vigente

### [FLUXO-04] Marcar para mais de um filho / irmãos
- **Perguntas**: "quero marcar para meus dois filhos", "minha outra filha também", "marcar outra consulta para o segundo filho", "duas consultas no mesmo horário"
- **Resposta**: Cada criança tem o próprio cadastro e a própria marcação. No site, escolha quem será atendido (você ou o filho) e repita o processo para o próximo. Cada pessoa precisa do **próprio CPF** no cadastro. Para dois irmãos juntos, marque um e depois o outro, escolhendo horários seguidos; se precisar de ajuda para encaixar, a equipe resolve pelo WhatsApp.
- **Regra**: CPF repetido entre pessoas do mesmo cadastro bloqueia a marcação direta e vira pré-marcação com pendência de CPF.
- **Frequência**: média
- **Status**: vigente

### [FLUXO-05] Acompanhar, remarcar e cancelar pelo site
- **Perguntas**: "como vejo minha marcação?", "quero remarcar", "quero cancelar", "preciso reagendar", "estou atrasado, posso remarcar para hoje?", "ver a minha marcação"
- **Resposta**: Em **Acompanhar solicitações** você vê o status, remarca (até 2 vezes) ou cancela. Cancelar ou remarcar com menos de 24 horas de antecedência só pelo telefone/WhatsApp da clínica. Marcações feitas pela equipe direto no agenda não mostram os botões: nesse caso fale com a clínica.
- **Regra**: limite de remarcações = 2; janela de cancelamento = 24 h (valores vêm do servidor).
- **Frequência**: alta
- **Status**: vigente

### [FLUXO-06] O status do pedido mudou sozinho / o que significam os status
- **Perguntas**: "o que é 'em análise'?", "o que é prazo encerrado?", "apareceu 'atendido pela equipe'", "o pedido sumiu"
- **Resposta**: **Em análise / Mensagem enviada**: a equipe vai verificar a disponibilidade; ainda não está marcado. **Marcado**: horário confirmado. **Presença confirmada / Atendido / Não compareceu / Cancelada pela clínica / Em remarcação**: acompanham a agenda. **Cancelada · prazo encerrado**: passou o prazo de 24 h; faça uma nova pré-marcação. **Atendido pela equipe / Encerrado pela equipe**: a equipe já tratou o pedido.
- **Regra**: a tela se atualiza sozinha (a cada ~15 s com a tela aberta).
- **Frequência**: média
- **Status**: vigente

---

## 2. Pré-marcação: prazo, WhatsApp e pendências

### [PRE-01] Por que o meu pedido virou pré-marcação?
- **Perguntas**: "por que não consegui marcar direto?", "fiquei só com pré-marcação", "por que preciso mandar mensagem no WhatsApp?"
- **Resposta**: Os motivos mais comuns (em ordem do que mais ocorre): falta informar o **produto do plano**; **consulta que só a equipe agenda**; falta a **foto da carteirinha**; **primeira consulta** com médica que tem regra própria; **sem horário livre** nos próximos 45 dias para aquele médico/pagamento; **retorno recente** na mesma especialidade; horários livres **a menos de 24 horas**; falta ou erro de **CPF** no cadastro. A própria tela mostra o motivo e o que falta.
- **Regra**: ranking dos motivos nos pedidos reais (dados do banco, até 09/12/2026): produto do plano (13), só a equipe agenda (10), foto da carteirinha (8), primeira consulta com a médica (8), sem horário em 45 dias (7), retorno recente (10 somando as duas redações), menos de 24 h (10 somando as duas redações), CPF (4+).
- **Frequência**: alta
- **Status**: vigente

### [PRE-02] Prazo de 24 horas
- **Perguntas**: "quanto tempo tenho para completar?", "meu pedido foi cancelado sozinho", "venceu o prazo", "ainda dá tempo?"
- **Resposta**: Você tem **24 horas** (prazo configurável pela clínica) para completar o que falta ou enviar a mensagem pelo WhatsApp. Ao voltar ao link, o site mostra quantas horas restam e o botão **Completar agora**. Passado o prazo, o pedido é cancelado e é preciso fazer uma nova pré-marcação.
- **Regra**: prazo e "aviso de prazo chegando" (padrão 6 h) são configuráveis no painel. O prazo original não renova ao completar parcialmente.
- **Frequência**: alta
- **Status**: vigente

### [PRE-03] Enviar a mensagem no WhatsApp
- **Perguntas**: "como envio no WhatsApp?", "cliquei e não abriu o WhatsApp", "a clínica recebeu?", "enviei e não responderam", "preciso mandar mensagem?"
- **Resposta**: O site **não envia sozinho**: ele abre o seu WhatsApp com a mensagem pronta (protocolo, paciente, consulta, médico, convênio, horário desejado e o que falta). **Você precisa tocar em Enviar** no WhatsApp. Depois volte e marque "Sim, enviei". Enviar a mensagem **não é estar marcado**: a equipe vai verificar a disponibilidade e responder por lá; quando marcarem, a tela do site muda sozinha.
- **Regra**: o site não consegue ver o envio; a confirmação é do paciente e a conferência real vem do Klingo. WhatsApp abre na mesma página.
- **Frequência**: alta
- **Status**: vigente

### [PRE-04] Foto da carteirinha na pré-marcação
- **Perguntas**: "preciso enviar a carteirinha?", "mandei a foto da carteirinha", "carteirinha com número e validade", "não tenho a carteirinha agora"
- **Resposta**: Em consulta por convênio, a foto (frente e verso) ou os dados da carteirinha ajudam a confirmar o plano. Você pode **tirar a foto na hora** ou escolher da galeria. Se não tiver agora, escolha "Não tenho agora": vira pré-marcação e você completa em até 24 h. **A foto não vai para o painel**: ao enviar a mensagem no WhatsApp, anexe a foto na conversa (clipe 📎).
- **Regra**: aviso "Antes de enviar: anexe os dados da carteirinha" aparece para todo pedido por convênio. Particular não precisa.
- **Frequência**: alta (muitos pacientes mandam número/validade da carteirinha direto no chat)
- **Status**: vigente

### [PRE-05] "Não sei qual é o meu plano / produto"
- **Perguntas**: "não sei qual é o meu plano", "não sei o produto", "onde vejo o produto?", "é Bradesco Saúde Empresa ou Bradesco Saúde?"
- **Resposta**: Primeiro escolha o **plano de saúde** (operadora: Amil, Bradesco, SulAmérica…). Depois o **produto** do plano, que está escrito na carteirinha (ex.: um nome como "Amil 400" ou "Especial 100"). Se não souber, toque em "Não sei": vira pré-marcação e você completa em 24 h com a foto da carteirinha.
- **Regra**: "Não sei" no convênio ou produto leva direto à pergunta "Quer deixar uma pré-marcação?". Operadoras como Bradesco, SulAmérica, Central Nacional Unimed, Unimed Seguros e Amor Saúde precisam do produto para consultar horários.
- **Frequência**: alta
- **Status**: vigente

### [PRE-06] Problema de CPF
- **Perguntas**: "pede CPF da criança", "meu filho não tem CPF", "usei o CPF do responsável", "dá erro no cadastro", "CPF repetido"
- **Resposta**: Cada pessoa precisa do **próprio CPF** no cadastro. Se o CPF falta, aparece em mais de uma pessoa do mesmo cadastro, usa o do responsável, ou o CPF e o nascimento não batem com o cadastro da clínica, o pedido **não marca direto**: vira pré-marcação com a pendência de CPF. Toque em **Atualizar o cadastro agora** (Meus dados), acerte o CPF e volte em **Completar agora** dentro das 24 h.
- **Regra**: casos `sem_cpf`, `cpf_repetido`, `nao_confere`. Em dados de 01/12/2026, de 379 crianças ativas, 97 usavam o CPF do responsável e 30 estavam sem CPF.
- **Frequência**: média
- **Status**: vigente

### [PRE-07] "Quer deixar uma pré-marcação?" — Sim ou Não
- **Perguntas**: "e se eu disser que não?", "prefiro deixar para depois", "não quero pré-marcar", "nenhum horário serve para mim"
- **Resposta**: Se escolher **Não**, nada é enviado e a equipe não é avisada; se já havia uma pré-marcação pendente, ela continua até o prazo. Se escolher **Sim**, você informa consulta, médico de interesse (ou "tanto faz"), melhor período e dias; confirma a ciência de que não garante o horário e envia a mensagem no WhatsApp.
- **Regra**: pop-up de ciência obrigatório (grava data/hora e aparelho).
- **Frequência**: média
- **Status**: vigente

---

## 3. Horários, agenda e disponibilidade

### [AGENDA-01] Qual o horário mais próximo / quais datas têm?
- **Perguntas**: "qual horário tem e dia mais próximo?", "quais datas e horários tem disponível?", "tem algum pediatra disponível para hoje?", "para semana que vem vocês têm?", "tem vaga ainda este mês?"
- **Resposta**: O site mostra os horários **reais da agenda**, ao vivo, dos próximos 45 dias (e, ao avançar o mês no calendário, até ~6 meses). Escolha o dia e depois o horário; filtros de médico(a), manhã/tarde e dia da semana ajudam. Para **hoje ou amanhã** o site não oferece (só marca com mais de 24 h de antecedência): para urgência fale com a equipe pelo WhatsApp.
- **Regra**: antecedência mínima = 24 h; agenda vem do Klingo com cache de 15 s.
- **Frequência**: alta
- **Status**: vigente

### [AGENDA-02] A agenda de dezembro/janeiro/2027 já abriu?
- **Perguntas**: "a agenda de janeiro já abriu?", "dezembro não está aberto ainda?", "já tem a agenda de 2027 da Dra. Lívia?", "a partir de que dia ela atende em janeiro?", "tem previsão de abertura de agenda?"
- **Resposta**: O site só mostra o que a agenda já liberou. Se a agenda do mês ainda não abriu, não há horário a escolher: faça uma **pré-marcação** com o período e os dias que prefere; a equipe responde pelo WhatsApp quando houver vaga. Em conversas anteriores, a equipe informava, por médica, quando abriria e o primeiro e último horário do dia (por exemplo, "primeiro 8:00 e o último 16:00").
- **Regra**: não prometer data de abertura; direcionar para pré-marcação/WhatsApp.
- **Frequência**: alta (principalmente no fim de novembro e dezembro)
- **Status**: confirmar (datas citadas nas conversas já passaram)

### [AGENDA-03] Atendimento aos sábados
- **Perguntas**: "tem pediatra aos sábados?", "só posso levar no sábado", "vai abrir agenda no sábado?"
- **Resposta**: Há atendimento de pediatria em alguns sábados, conforme a agenda de cada médica, não todos. Nas conversas, a equipe indicou sábados específicos com a Dra. Vanessa Reis. Veja no calendário do site os sábados com horário; se não houver, deixe uma pré-marcação informando que só pode aos sábados.
- **Regra**: filtro "dia da semana" no calendário; "só sábado" pode ser registrado nos dias preferidos.
- **Frequência**: média
- **Status**: confirmar

### [AGENDA-04] Quero um horário diferente, mais tarde, outro turno
- **Perguntas**: "teria um pouco mais tarde? em torno de 10:30?", "só posso à tarde", "ela estuda de manhã", "tem terça às 16h ou próximo?", "segunda, quarta ou sexta pela manhã?"
- **Resposta**: Use os filtros **Período** (manhã/tarde) e **Dia da semana** no calendário. Se não houver horário que sirva, escolha "Nenhum horário serve" e deixe uma pré-marcação com o melhor período e dias; a equipe verifica desistências e encaixes.
- **Regra**: período e dias ficam guardados como preferência no pedido.
- **Frequência**: alta
- **Status**: vigente

### [AGENDA-05] Lista de espera, desistência e encaixe
- **Perguntas**: "em caso de desistência vocês avisam?", "me coloca na lista de espera", "teve alguma desistência?", "não teria uma data mesmo que um pouco distante?", "consegue um encaixe extra?"
- **Resposta**: A pré-marcação funciona como o seu pedido na fila: informe médico de interesse, período e dias. A equipe pode avisar quando surgir vaga ou desistência, mas **não é garantia**. Se a agenda da médica estiver toda preenchida, a equipe oferece outra data ou outra médica.
- **Regra**: não há "lista de espera" formal no sistema; é a pré-marcação + atendimento pelo WhatsApp.
- **Frequência**: média
- **Status**: confirmar

### [AGENDA-06] Quero adiantar a consulta
- **Perguntas**: "é possível adiantar a consulta?", "tem como marcar antes?", "preciso de consulta com urgência", "estão muito gripadas, não queria levar na emergência"
- **Resposta**: Pelo site, remarque para um horário mais cedo se existir vaga (a regra de 24 h de antecedência continua valendo). Para **urgência ou sintomas**, a clínica não substitui emergência: procure pronto atendimento se houver sinais de gravidade e fale com a equipe pelo WhatsApp para ver encaixe.
- **Regra**: consulta em menos de 24 h só pela equipe.
- **Frequência**: média
- **Status**: vigente

### [AGENDA-07] Horário "já marcado" no site sumiu / não consigo confirmar
- **Perguntas**: "só quero confirmar o agendamento e não consigo", "o horário que escolhi não aparece mais", "deu erro depois de digitar a carteirinha"
- **Resposta**: O horário só é reservado quando você confirma no fim; antes disso outro paciente pode ocupá-lo. O site confere de novo antes de marcar e, se ocupou, volta para você escolher outro. Se der erro repetido, envie o protocolo pelo WhatsApp para a equipe conferir.
- **Regra**: resposta "perdida" do Klingo = resultado incerto; o sistema nunca marca de novo sozinho.
- **Frequência**: média
- **Status**: vigente

---

## 4. Médicos e consultas

### [MED-01] Nomes de médicos escritos de formas diferentes (aliases para busca)
- **Perguntas**: "Dra Geane", "Dr Jeane", "Dra Geanne", "Dr. Livia", "Dra Maina", "Dra Maiana", "Dr Alexandre Magno", "Dra Camila Lessa", "Dra Linley", "Dr Fabio ortopedista"
- **Resposta**: Os pacientes erram ou abreviam os nomes. Equivalências para o sistema: **Geane / Jeane / Geanne** = Dra. Geanne Christina Pinheiro (neuropediatra); **Maina / Maiana** = Dra. Maiana Maria Lessa Pinto Pitta (≠ Maira); **Maira** = Maira Sueli Souza; **Livia** = Lívia Nascimento Sena; **Ludmila** = Ludmila Mendonça Rosas Carneiro; **Alexandre Magno** = Alexandre Magno Teixeira Medeiros; **Fábio** = Fábio Silveira Matos (ortopediatra); **Camila Lessa** = Camila Carine Santos Lessa Dantas Silva; **Linley** = Linley Nathalie Teixeira Rocha; **Tharik**, **Vanessa Reis**, **Maria Celeste Cunha**, **Junieva Gomes**, **Cejana Xavier**, **Gabriel**, **Bianca**, **Mariana**.
- **Regra**: tratar "Dr./Dra." sem se prender ao gênero (pacientes trocam).
- **Frequência**: alta
- **Status**: vigente

### [MED-02] Qual médico(a) atende meu convênio? / "tanto faz"
- **Perguntas**: "qual pediatra atende o plano da minha filha?", "algum pediatra aceita Unimed?", "tem outra pediatra que atenda Cassi?", "quais atendem RN pelo convênio?", "tanto faz, qualquer médico"
- **Resposta**: Depois de escolher o convênio, o site lista só os médicos que atendem aquele plano (e Particular), com o número de horários livres. Pode escolher "Tanto faz" para a equipe escolher. Para saber quem atende RN (recém-nascido) pelo seu plano, escolha a consulta de pediatria e veja a lista; algumas médicas têm regras próprias (ver blocos de regras por médica).
- **Regra**: lista = agenda do Klingo para o pagador + cadastro `consulta_medicos`.
- **Frequência**: alta
- **Status**: vigente

### [MED-03] Meu filho já é paciente da Dra. X — quero retorno
- **Perguntas**: "gostaria de agendar um retorno com a Dra Geanne", "já sou paciente", "já foi atendido por ela", "a médica pediu retorno em dezembro", "quero retomar o acompanhamento"
- **Resposta**: Escolha a consulta e a mesma médica. Se você já foi atendido(a) por ela **nos últimos 365 dias**, é retorno (1 horário). Se **não** foi, é **primeira consulta** e valem as regras de primeira vez da médica (mais de um horário e limite por dia). Atenção: retorno na **mesma especialidade em menos de 30 dias** do último atendimento vira pré-marcação (exceção: Dra. Ludmila, ver regra dela).
- **Regra**: `primeira_consulta_dias` = 365; retorno recente = 30 dias (o dia 30 é bloqueado; libera do dia 31); a regra conta também consultas já marcadas e não feitas.
- **Frequência**: alta
- **Status**: vigente

### [MED-04] Consultas que só a equipe agenda
- **Perguntas**: "quero marcar cardiopediatra", "ortopediatra", "endocrinopediatra", "gastropediatra", "nutróloga ou nutricionista", "pneumopediatra", "avaliação neuropsicológica"
- **Resposta**: Algumas especialidades não aparecem com horário no site e seguem como **pré-marcação** (a equipe agenda pelo WhatsApp). Em novembro e dezembro de 2026 a equipe passou a liberar cardiopediatra, gastropediatra e ortopediatra pela pré-marcação com horário desejado. **Endocrinopediatra** tem poucos horários. **Nutrição, nutrologia, pneumopediatria e avaliação neuropsicológica** não fazem parte da equipe médica da clínica; nesse caso a equipe responde que não atende essa especialidade.
- **Regra**: config `pre_marcacao_consultas_extra` (cardio 416, gastro 1471, orto 1474). A API do Klingo só oferece horário de pediatria (inclui pré-natal), neurologia (neuropediatra) e radiologia.
- **Frequência**: média
- **Status**: confirmar (lista de especialidades pode mudar)

### [MED-05] Consulta de pré-natal pediátrica
- **Perguntas**: "preciso marcar consulta de pré-natal com pediatra", "estou grávida, quanto antes melhor", "meu bebê nasce em janeiro, o Dr Alexandre aceita plano?"
- **Resposta**: A consulta pediátrica de **pré-natal** existe no site (consulta "Pediátrica pré-natal"). Nas conversas, a equipe informou que o pré-natal é atendido **somente na modalidade particular** (valor citado: R$ 500,00). Confirme com a equipe antes de prometer.
- **Regra**: valor e modalidade vieram de resposta de atendente.
- **Frequência**: baixa
- **Status**: confirmar

### [MED-06] Qual a especialidade da médica? (neuropediatra × pediatra)
- **Perguntas**: "não é com neuro, fiquei em dúvida qual a especialidade da médica", "a Dra Linley é neuro?", "quero pediatra (neurodesenvolvimento)"
- **Resposta**: A **Dra. Geanne** é a neuropediatra; a **Dra. Ludmila** também faz neuropediatria e pediatria. A Dra. Linley, a Dra. Maiana e outros atendem **pediatria geral** (algumas com foco em neurodesenvolvimento). No site, "Consulta com neuropediatra" é um item próprio; "Consulta com pediatra" é a pediatria geral. Se não souber, escolha pediatria e informe no WhatsApp o motivo.
- **Regra**: a API do Klingo marca neuropediatria como neurologia (cód. 1096) e pediatria como cód. 1132.
- **Frequência**: média
- **Status**: confirmar

### [MED-07] Exames (ultrassom, eletro, EEG, raio-X, ressonância)
- **Perguntas**: "faz eletrocardiograma?", "quero agendar US abdome", "EEG digital + mapeamento cerebral", "raio-x de mão para idade óssea", "ultrassom do quadril infantil", "o exame só pego o resultado na próxima semana"
- **Resposta**: A clínica tem imagem e exames (existe também o prédio da Ressonância/Tomografia, no mesmo endereço). O **site novo de marcação é só para consultas**; para **exames** o paciente é atendido pela equipe pelo WhatsApp (envie o **pedido médico** e o convênio). O preparo, se houver, é passado pela equipe. Exemplo de valor citado: EEG sob sedação R$ 350,00 (confirmar).
- **Regra**: o site não oferece mais "Exame" na tela inicial.
- **Frequência**: média (≈29 mensagens "exame" no antigo chat)
- **Status**: confirmar

---

## 5. Regras por médica (valem na marcação pelo site)

> Quem não cumpre uma regra **não é barrado de vez**: o pedido vai para a **pré-marcação com aviso** e a equipe conclui. Vale só para o site, não para o chat antigo do WhatsApp. Atualizado em 16/12/2026.

### [REGRA-01] Primeira consulta: quantos horários ocupa
- **Perguntas**: "por que a consulta ocupa 2 horários?", "por que só aparecem horários seguidos?", "preciso de dois blocos?"
- **Resposta**: Para **primeira vez** com certas médicas, a consulta é mais longa: **Dra. Lívia** = 2 horários; **Dra. Ludmila** = 2 horários na consulta de neuropediatra (primeira ou não) e na primeira consulta de **recém-nascido (até 28 dias)**, senão 1; **Dra. Geanne** = 1 horário na primeira vez. O site só mostra horários com o bloco seguinte livre.
- **Regra**: config `primeira_consulta_blocos`. "Primeira vez" = sem atendimento com a médica nos últimos 365 dias.
- **Frequência**: média
- **Status**: vigente

### [REGRA-02] Limite de primeiras consultas por dia ou turno
- **Perguntas**: "não aparece nenhum horário da Dra. Geanne esse dia", "por que o dia está lotado?"
- **Resposta**: As médicas têm limite de **primeiras consultas**: Dra. **Geanne = 2 por dia**; Dra. **Lívia = 2 por turno** (manhã/tarde). Quando o dia ou turno enche para quem é primeira vez, ele some do calendário daquele paciente (quem já é paciente dela não é afetado). Escolha outro dia ou período.
- **Regra**: turno manhã = 1º bloco antes das 12:00. Conta o que o site marcou e o que está no Klingo com o profissional.
- **Frequência**: média
- **Status**: vigente

### [REGRA-03] Convênios que cada médico(a) não atende
- **Perguntas**: "a Dra Lívia atende Unimed?", "o Dr Fábio aceita Amil?", "Dra. Ludmila atende por plano?", "ela atende pelo plano?"
- **Resposta**: Regras vigentes: **Dra. Ludmila** = só **Particular** (convênio vira pré-marcação com aviso). **Dra. Lívia, Dra. Linley e Dra. Maira** não atendem Central Nacional Unimed e Promédica (a regra da Lívia vem de antes e segue em validação). **Dr. Fábio** não atende Cassi, SulAmérica e Amil. **Dr. Gabriel** não atende Cassi nem Central Nacional Unimed. **Dr. Tharik** atende só Saúde Caixa, TRT 5, Fachesf, Geap, Petrobras, Bradesco (as duas) e Camed, além de Particular. **Dra. Bianca e Dra. Mariana** = só Particular. Para os demais, o site mostra no seletor de médico quem atende o plano escolhido.
- **Regra**: config `medico_restricoes`. O Klingo também restringe por cadastro e prevalece.
- **Frequência**: alta
- **Status**: vigente

### [REGRA-04] Faixa de idade por médico
- **Perguntas**: "minha filha de 15 anos pode marcar pediatra?", "até que idade o Dr. Alexandre atende?", "a Dra Ludmila atende adolescente?"
- **Resposta**: Referência atual: **Dr. Alexandre** = 0 a 17 anos; **Dra. Ludmila** = primeira consulta de 0 a 13 anos e acompanhados de 0 a 16; **Dr. Gabriel** = a partir de 2 anos; **Dra. Maira** = a partir de 1 ano. Quem decide a regra final de idade é o cadastro no Klingo (o do Dr. Alexandre está com máximo de 16 anos lá). Fora da faixa, vira pré-marcação.
- **Regra**: idade em anos completos na data da consulta.
- **Frequência**: baixa
- **Status**: vigente

### [REGRA-05] Dr. Alexandre e planos Unimed: 10 dias de antecedência
- **Perguntas**: "Dr Alexandre atende Unimed para amanhã?", "por que não aparece horário próximo do Dr. Alexandre?"
- **Resposta**: Para planos **Unimed** (exceto Unimed Seguros), as consultas com o Dr. Alexandre exigem **10 dias** de antecedência, contados da solicitação até a consulta.
- **Regra**: `antecedencia` = {"dias":10,"contem":"UNIMED","exceto":["UNIMED SEGUROS"]}.
- **Frequência**: média
- **Status**: vigente

### [REGRA-06] Limite diário de convênios da Dra. Geanne
- **Perguntas**: "por que não tem Camed no dia que eu quero?", "Seguros Unimed lotou?"
- **Resposta**: A Dra. Geanne atende **1 paciente por dia** de **Seguros Unimed** e **1 por dia** de **Camed** (cada convênio separado, para qualquer paciente). Se aquele dia já tem um, escolha outro dia.
- **Regra**: `limite_convenio_dia` com `"pacientes":"todos"`; retorno `convenio_lotado` volta à escolha do dia.
- **Frequência**: baixa
- **Status**: vigente

### [REGRA-07] Retorno em menos de 30 dias e a exceção da Dra. Ludmila
- **Perguntas**: "a médica pediu retorno em um mês, tem em dezembro?", "posso voltar antes de 30 dias?", "quanto custa o retorno antes do prazo?"
- **Resposta**: Em geral, retorno na **mesma especialidade em menos de 30 dias** vira pré-marcação. A **Dra. Ludmila** é a exceção: atende retorno antes de 30 dias, **sem custo até 15 dias** e **R$ 100,00 entre 16 e 30 dias**, cobrados na recepção. O site mostra "seu último atendimento foi em X; você pode marcar a partir de Y".
- **Regra**: `retorno_excecao` = gratis_dias 15, pago_ate_dias 30, valor 100.
- **Frequência**: média
- **Status**: vigente

---

## 6. Valores, pagamento e convênio

### [VALOR-01] Quanto custa a consulta particular?
- **Perguntas**: "qual o valor da consulta?", "valor da consulta com pediatra", "quanto é particular?", "qual o valor da consulta do Dr Fábio ortopedista?", "preciso saber os valores"
- **Resposta**: O valor depende do médico e da consulta. Valores que a equipe informou nas conversas: **pediatria ≈ R$ 400,00** (parcelado em até 8x sem juros); **gastropediatra R$ 300,00** (só particular, até 6x); **pré-natal R$ 500,00** (só particular); **Dra. Ludmila R$ 500,00** (R$ 350,00 pelo cartão Meu Tesouro); **cardiopediatra R$ 400,00**; **Dr. Fábio / Dr. Tharik (ortopedia) R$ 580,00**; consultas de neuro e outras aparecem em R$ 500,00, R$ 800,00 etc. Sempre diga que o valor final é **confirmado pela equipe** antes de agendar.
- **Regra**: o site **não mostra valor** na marcação. Aceita Pix, débito e crédito; parcelamento "sem juros" em até 6x, 8x ou 10x conforme o valor.
- **Frequência**: alta (a pergunta mais direta de custo)
- **Status**: confirmar (valores vêm de atendentes, variam por médico e podem ter mudado)

### [VALOR-02] Meu Tesouro (plano de benefícios da clínica)
- **Perguntas**: "se eu aderir ao plano esmeralda quanto fica a consulta?", "o que é Meu Tesouro?", "desconto Meu Tesouro"
- **Resposta**: O **Meu Tesouro** é o programa de benefícios da clínica, que dá valor reduzido nas consultas particulares. Exemplos informados: pediatria R$ 150,00 e Dra. Ludmila R$ 350,00 (em vez de R$ 500,00). Detalhes de planos e adesão são tratados pela equipe.
- **Regra**: valores vindos de atendente.
- **Frequência**: baixa
- **Status**: confirmar

### [VALOR-03] Paguei o plano de saúde há pouco / carência
- **Perguntas**: "fiz o plano para meu filho mas entrou em carência de 1 mês, posso deixar marcado?", "o plano autoriza uma nova consulta?", "o plano cobre?", "não tem essa especialidade pelo convênio?"
- **Resposta**: Cobertura, carência e autorização são do **plano de saúde**, não da clínica; confirme com a operadora. A clínica só informa se a consulta é aceita pelo convênio e pode deixar uma pré-marcação para a data pós-carência. Se a especialidade não é atendida pelo convênio na clínica, a equipe informa as opções (particular ou outra médica).
- **Regra**: a pré-marcação não garante horário; prazo de 24 h.
- **Frequência**: baixa
- **Status**: vigente

### [VALOR-04] Convênios mais citados e dúvidas por operadora
- **Perguntas**: "vocês aceitam SulAmérica?", "aceitam Bradesco Saúde?", "Central Nacional Unimed", "Unimed Seguros", "Amil", "Hapvida", "Planserv", "Cassi", "Promédica", "Camed", "SUS"
- **Resposta**: Os convênios mais citados nas conversas: **SulAmérica** (119), **Bradesco Saúde** (94), **Central Nacional Unimed** (55), **Unimed Seguros** (48), **Amil** (41), **Planserv** (19), **Bradesco Saúde Empresa** (17), **Hapvida** (16). A lista oficial e atualizada vem do site (convênios ativos). **Hapvida** foi citado como **não credenciado** na neuropediatria com a Dra. Geanne. Convênio fora da lista: informe "Outro convênio" e faça pré-marcação.
- **Regra**: lista = `klingo_plano_map` com `convenio_ativo`; SUS e SUS Curso aparecem no site. Seis operadoras (Amor Saúde, Bradesco ×2, CNU, SulAmérica, Unimed Seguros) exigem o produto do plano.
- **Frequência**: alta
- **Status**: vigente (lista) / confirmar (credenciamento específico)

---

## 7. Endereço, atendimento e contato

### [CLINICA-01] Onde fica a clínica
- **Perguntas**: "qual o endereço?", "onde fica?", "tem estacionamento?", "como chegar", "é em frente a quê?"
- **Resposta**: **Desenvoar Núcleo Pediátrico** — Rua Teixeira Barros, 37, 1º andar, Brotas, Salvador-BA (CEP 40279-090), em frente ao cemitério municipal de Brotas, no mesmo prédio da Ressonância (CSI). Há horários também em unidades como CSI (imagem) e RM/TC.
- **Regra**: endereço extraído das respostas da equipe e da confirmação de marcação.
- **Frequência**: média
- **Status**: vigente

### [CLINICA-02] Telefone e WhatsApp
- **Perguntas**: "nenhum atendente me responde, só o robô", "tem previsão de quando falo com vocês?", "o telefone não completa", "estão por aí?"
- **Resposta**: O contato da equipe é o **WhatsApp da clínica** (número configurável no painel; padrão (71) 99980-3806). Muitos pacientes reclamaram da demora do atendente humano: avise que o horário de resposta é por ordem de chegada, que a mensagem pronta do site traz protocolo e dados e agiliza, e que a equipe responde por lá. A linha telefônica funciona normalmente: tente de novo se não completar.
- **Regra**: 346 de 807 conversas terminaram como "não respondido"; 216 como "agendado". Manter a resposta honesta sobre o tempo de espera.
- **Frequência**: alta
- **Status**: vigente

### [CLINICA-03] Chegar atrasado, chuva, imprevistos no dia
- **Perguntas**: "estou no engarrafamento, posso remarcar para hoje?", "muita chuva, posso remarcar ainda este mês?", "vou me atrasar", "não vou conseguir ir"
- **Resposta**: Avise a clínica o quanto antes pelo WhatsApp/telefone. Menos de 24 h antes, o cancelamento e a remarcação são **só pela equipe**. A equipe verifica vaga ainda no mês; se não houver, informa a próxima data.
- **Regra**: cancelamento ≥ 24 h pelo site; < 24 h só pelo telefone.
- **Frequência**: média
- **Status**: vigente

### [CLINICA-04] Documentos e comprovantes (atestado, peso/altura, histórico)
- **Perguntas**: "preciso da altura e do peso das duas últimas consultas", "vocês fornecem documento da consulta?", "preciso da informação para mostrar ao endocrinologista", "atestado"
- **Resposta**: Informações do prontuário (peso, altura, relatórios) e atestados são solicitados à **equipe da clínica**, pelo WhatsApp, informando o nome do paciente e a data da consulta. O site de marcação não emite documentos.
- **Regra**: fora do escopo do site; encaminhar.
- **Frequência**: baixa
- **Status**: vigente

### [CLINICA-05] Dúvida sobre sintomas, medicamento, reação
- **Perguntas**: "depois do remédio apareceu empolação", "meu filho está passando mal", "preciso falar com a Dra urgente sobre o remédio"
- **Resposta**: O assistente de marcação **não orienta tratamento**. Em caso de reação ou piora, procure atendimento de urgência; para falar com a médica, envie a mensagem pelo WhatsApp da clínica descrevendo a situação, ela é encaminhada à equipe.
- **Regra**: encaminhar para humano; nunca dar conduta clínica.
- **Frequência**: baixa
- **Status**: vigente

---

## 8. Padrões de linguagem dos pacientes (para entender a intenção)

### [LING-01] Mensagens curtas e botões mais frequentes no chat antigo
- **Perguntas**: "consulta", "exame", "outro assunto", "oi", "bom dia", "?", "ok", "obrigada", "está tudo certo", "quero falar com um atendente", "enviar o meu pedido para a equipe", "tanto faz", "prefiro deixar para depois", "quero reabrir este pedido", "pode sim"
- **Resposta**: Interpretar: **"consulta"** (652×) = quer marcar consulta; **"quero falar com um atendente"** (175×) = quer humano; **"está tudo certo"** (215×) = confirma resumo; **"tanto faz"** (74×) = qualquer médico; **"prefiro deixar para depois"** = não quer pré-marcar agora; **"quero reabrir este pedido"** = voltar a um pedido encerrado; **"?"** = quer saber o andamento.
- **Regra**: as frases "Pedido de consulta: • …", "Escolhi terça-feira, 10/11 às 14:45 — DESENVOAR" e "Usei os dados salvos no meu acesso rápido" são **geradas pelo sistema**, não são dúvidas. Estatísticas: consultas mais pedidas = pediatria (≈370), neuropediatria (≈126), ortopediatria (≈47), endocrinopediatria (17).
- **Frequência**: alta
- **Status**: vigente

### [LING-02] Perguntas típicas em uma frase (modelos de intenção)
- **Perguntas**: "Gostaria de agendar consulta com a neuropediatra", "Quero marcar com Dr Fábio para meus filhos", "Já tem a agenda do Dr Alexandre?", "Tem vaga a partir do dia 14/12?", "Será na modalidade particular?", "A consulta está confirmada?", "Eu tenho um agendamento, está mantido?"
- **Resposta**: Classificar a intenção em: (1) **marcar** → FLUXO-01; (2) **disponibilidade/agenda** → AGENDA-01/02; (3) **valor/convênio** → VALOR-01/04 e REGRA-03; (4) **confirmar/ver marcação** → FLUXO-05/06; (5) **remarcar/cancelar** → FLUXO-05; (6) **documento/informação** → CLINICA-04; (7) **sintomas** → CLINICA-05.
- **Regra**: a equipe sempre faz perguntas de triagem antes de oferecer horário: "primeira vez ou já é paciente?", "qual o convênio?", "manhã ou tarde?". O assistente deve pedir esses três dados.
- **Frequência**: alta
- **Status**: vigente

### [LING-03] Roteiro de triagem da equipe (o que o atendente sempre pergunta)
- **Perguntas**: "tem vaga?", "quero marcar", "tem horário?"
- **Resposta**: Antes de oferecer horário, perguntar: **1)** Para quem é (nome do paciente, idade)? **2)** É a **primeira vez** com a médica ou já é paciente? **3)** Particular ou **convênio** (qual e produto)? **4)** **Manhã ou tarde**? **5)** Algum dia da semana específico? Depois oferecer 1 ou 2 datas e perguntar "Posso agendar?".
- **Regra**: padrão observado nas respostas dos atendentes ("Qual o convênio?", "Será a primeira vez com a Dra. Geanne?", "Manhã ou tarde?", "Posso agendar?").
- **Frequência**: alta
- **Status**: vigente
