# Testes da marcação real (Klingo) e do interruptor de teste

Nenhum deles toca na internet nem no Klingo: usam respostas inventadas.

```
cd testes && npm i --no-save jsdom@24     # só para os testes de tela
node marcacao-real-integracao.test.cjs     # camada de integração do paciente
node marcacao-real-telas.test.cjs          # telas do paciente (DOM simulado)
node marcacao-medico.test.cjs              # tela de médicos (lista ao vivo, cadastro, atualizar)
node marcacao-correcoes.test.cjs          # correções do relatório de 01/12/2026 (adulto, rascunho, etapas, calendário, janelas)
node painel-modo-teste.test.cjs            # painel: ligar/desligar o teste e cancelar no Klingo
node acesso-cadastro.test.cjs              # cadastro do acesso rápido: sexo, mãe, CPF repetido, Meus dados
./rodar-funcao.sh                          # função de servidor pre-marcacao-klingo (precisa de Node 22+)
```
