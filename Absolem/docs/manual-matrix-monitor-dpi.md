# Checklist manual - múltiplos monitores e DPI (overlay)

Complementa os testes automatizados de `src/main/overlay/geometry.test.ts` e
`src/main/overlay/displays.test.ts`. Os testes provam a matemática em DIPs com
`screen` dublado; este roteiro cobre o que só aparece no Electron real: escala do
Windows, arranjo físico dos monitores, barra de tarefas e tela cheia.

Nenhum item abaixo foi executado neste documento. A coluna **Resultado** fica
`pendente` até alguém rodar o passo e registrar o que viu; não marcar "aprovado"
por inferência do código.

## Preparação

- Windows 10/11 com o app em `npm run dev` (ou build local) e o overlay visível.
- Layout inicial: avatar no canto inferior esquerdo, tamanho 100% (120x120
  DIPs), sem offsets. O overlay deve estar não interativo (clique atravessa).
- Anotar no registro: data, versão/commit, Windows, GPU, monitores (resolução
  física + escala) e o arranjo em Configurações > Sistema > Tela.
- Mudanças de escala e de arranjo são aplicadas ao vivo pelo evento
  `display-metrics-changed`; não é necessário reiniciar o app. Se o Windows
  pedir para sair da sessão após mudar a escala, registrar e repetir.
- Arrastar o avatar para testar o reposicionamento; usar o atalho
  `Control+Alt+A` para mostrar/ocultar.
- O tamanho do overlay é em DIPs: a 150% ele ocupa mais pixels físicos, mas a
  margem lógica continua 16 DIPs e o frame não deve ser cortado.

## Matriz de execução

| #   | Cenário                                    | Passos                                                                                             | O que observar                                                                                          | Resultado esperado                                                                                                    | Resultado |
| --- | ------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------- |
| 1   | 1 monitor 1920x1080 a 100%                 | Escala 100%; mostrar o overlay; alternar entre os quatro cantos pelo layout                        | Margem de ~16 DIPs no canto escolhido; avatar inteiro visível; posição estável ao ocultar/mostrar       | Canto inferior esquerdo em x=16, y=1080-360-16; nenhum pixel cortado                                                  | pendente  |
| 2   | 1 monitor a 125%                           | Mudar a escala para 125%; repetir os quatro cantos e arrastar até cada borda                       | Margem lógica de 16 DIPs; frame não é cortado nem deslocado para fora; clique continua atravessando     | Overlay reposiciona sozinho após o evento de métrica; centro do frame pode chegar à borda, no máximo metade fica fora | pendente  |
| 3   | 1 monitor a 150%                           | Mudar a escala para 150%; repetir os quatro cantos                                                 | Texto/avatar nítidos ou levemente ampliados; janela sem faixa preta; margem equivalente                 | Mesmo comportamento do item 2, sem multiplicar o tamanho do overlay pela escala                                       | pendente  |
| 4   | 1 monitor a 200%                           | Mudar a escala para 200%; repetir os quatro cantos e o arrasto                                     | Avatar não sai da tela; clamp de metade funciona nas quatro bordas; não pisca ao reaplicar              | Mesmo comportamento dos itens 2 e 3; overlay não desaparece                                                           | pendente  |
| 5   | 1 monitor 4K a 150% e 200%                 | Repetir com um monitor 4K (3840x2160) em 150% e depois 200%                                        | Nitidez, tamanho físico do avatar e posição relativa ao canto; conferir se some ao mudar a escala       | WorkArea em DIPs (2560x1440 a 150%; 1920x1080 a 200%); overlay permanece no canto e inteiro                           | pendente  |
| 6   | 2 monitores lado a lado, 100%              | Arranjo à direita do primário; arrastar o avatar para o segundo monitor; ocultar/mostrar           | Em qual monitor ele reaparece; posição relativa ao canto; clamp nas bordas entre os monitores           | Permanece no monitor onde foi solto; não salta para o primário ao mostrar                                             | pendente  |
| 7   | 2 monitores com tamanhos/escala diferentes | Um 1920x1080 a 100% e outro 4K a 150%; arrastar entre os dois; mudar a ordem no arranjo            | Alinhamento vertical, canto inferior direito e clamp no monitor de altura diferente                     | Overlay usa a workArea do monitor do cursor/bounds; sem corte na borda compartilhada                                  | pendente  |
| 8   | Origem negativa                            | Colocar um monitor à esquerda e/ou acima do primário (coordenadas negativas); arrastar para ele    | Se o overlay aceita coordenadas negativas; canto inferior direito do monitor negativo; clamp nas bordas | Overlay aparece no monitor escolhido, inclusive com x/y negativos; não volta para o primário                          | pendente  |
| 9   | Troca de monitor padrão                    | Com o overlay no monitor secundário, definir o primário como principal em Configurações > Tela     | O overlay muda de monitor sozinho? Mantém o monitor de origem? Reiniciar o app depois e repetir         | Sem mudança de escala/arranjo, o overlay permanece no monitor onde estava; após reiniciar, registrar onde abriu       | pendente  |
| 10  | DPI em runtime no secundário               | Com o overlay no monitor da direita, mudar a escala dele de 100% para 200% (ou 150% para 200%)     | Se o overlay pula para o monitor primário ou continua no monitor de origem                              | Continua no monitor de origem e apenas reaplica a margem/clamp na nova workArea em DIPs                               | pendente  |
| 11  | Barra de tarefas / workArea                | Alternar barra de tarefas entre inferior, superior e laterais; com auto-ocultar ligado e desligado | Se o overlay invade a barra ou respeita a área útil; reposicionamento ao vivo                           | Usa `workArea` (não `bounds`): margem medida a partir da área útil, sem ficar sob a barra                             | pendente  |
| 12  | Overlay em tela cheia                      | Abrir vídeo/jogo em janela cheia sem borda (ou F11 no navegador) com o overlay visível             | Se o overlay fica por cima, atrás ou some; clique atravessa; auto-hide ligado/desligado                 | Com `hideOnFullscreen=false` (padrão) o overlay continua visível; com `true` ele oculta e volta ao sair da tela cheia | pendente  |
| 13  | Fullscreen exclusivo                       | Repetir o item 12 com um jogo em fullscreen exclusivo                                              | Se o overlay é coberto pelo jogo; se volta ao alternar para janela                                      | Registrar o observado: o modo `screen-saver` pode não cobrir fullscreen exclusivo                                     | pendente  |
| 14  | Reinício do app                            | Com o overlay no monitor secundário e origem negativa, fechar e reabrir o app                      | Em qual monitor ele abre; offsets/canto preservados?                                                    | Registrar o observado: o monitor de origem não é persistido entre sessões; os offsets são reaplicados no primário     | pendente  |

## Cobertura automatizada correspondente

| Cenário manual                              | Teste automatizado                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| Itens 1 a 4 (100/125/150/200%, 1 monitor)   | `geometry.test.ts` - workAreas em DIPs e quatro cantos                              |
| Item 5 (4K a 150/200%)                      | `geometry.test.ts` - 2560x1440 e 1920x1080; `displays.test.ts` - bounds em DIPs     |
| Itens 6 a 8 (2 monitores e origem negativa) | `displays.test.ts` - lado a lado, origem negativa, alturas e alinhamento diferentes |
| Item 10 (DPI em runtime)                    | `displays.test.ts` - troca de escala sem perder o display de origem                 |
| Item 11 (workArea x bounds)                 | `displays.test.ts` - barra de tarefas; `geometry.test.ts` - clamp                   |

## Registro

| Campo                       | Valor |
| --------------------------- | ----- |
| Data                        |       |
| Commit / versão             |       |
| Windows                     |       |
| GPU / driver                |       |
| Monitores (física x escala) |       |
| Arranjo                     |       |
| Observações                 |       |
