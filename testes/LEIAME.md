# Testes da marcação real (Klingo) e do interruptor de teste

Nenhum deles toca na internet nem no Klingo: usam respostas inventadas.

```
cd testes && npm i --no-save jsdom@24     # só para os testes de tela
node marcacao-real-integracao.test.cjs     # camada de integração do paciente
node marcacao-real-telas.test.cjs          # telas do paciente (DOM simulado)
node marcacao-medico.test.cjs              # tela de médicos (lista ao vivo, cadastro, atualizar)
node regras-horarios.test.cjs            # filtro dos horários: 2 blocos seguidos (1ª consulta) e "a partir de" (retorno recente)
node pre-marcacao-prazo.test.cjs           # aviso de 24 h, plano → produto, pop-up ao voltar ao link, dia e horário
node pre-marcacao-completar.test.cjs      # completar: pula horário/condições se o horário segue livre; foto da carteirinha pelo WhatsApp
node pre-marcacao-cpf.test.cjs             # problema de CPF: aviso ao responsável, pendência, Completar agora, pedidos antigos, motivo no painel
node painel-modo-teste.test.cjs            # painel: ligar/desligar o teste e cancelar no Klingo
node painel-agendar-klingo.test.cjs        # painel: agendar no Klingo de verdade e AVISAR quando não marca
node painel-indicadores.test.cjs          # painel: aba Indicadores (números, período, origem, rankings)
node painel-whatsapp-config.test.cjs     # painel: número do WhatsApp e prazos nas Configurações
node marcacao-whatsapp-config.test.cjs    # site: número vindo do servidor, padrão seguro e cópia no aparelho
node pre-marcacao-whatsapp-envio.test.cjs # fase 2: botão do WhatsApp, mensagem pronta, "Você enviou?" e pendência de envio
node atualizacao-forcada.test.cjs        # versão antiga abre a nova sozinha (site e painel), uma vez por versão
node acesso-cadastro.test.cjs              # cadastro do acesso rápido: sexo, mãe, CPF repetido, Meus dados
./rodar-funcao.sh                          # função de servidor pre-marcacao-klingo (precisa de Node 22+)
```
