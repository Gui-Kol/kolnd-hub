# Big Picture (frontend vanilla ESM)

Modo tela cheia para jogar do Kolnd Hub Rust, com paridade razoável frente ao
`components/bigPicture/*` do Electron.

## Arquivos

| Arquivo               | Conteúdo                                                         |
| --------------------- | ---------------------------------------------------------------- |
| `bigPicture.mjs`      | Controlador do overlay, helpers puros, SFX WebAudio e eventos    |
| `bigPicture.css`      | Overlay em tela cheia, carrossel, opções, dicas e reduced motion |
| `bigPicture.test.mjs` | Testes Node com fake DOM/invoke/eventos (sem Tauri real)         |

## Entradas

- Botão **Big Picture** na topbar (`topbar.mjs`, opção `onEnterBigPicture`,
  `aria-label="Abrir Big Picture"`), com ícone de controle e texto oculto
  abaixo de 1100 px.
- Item **Big Picture** no mega menu ("Mais" → Ações).
- Atalho global `bigPicture` (backend `shortcuts.rs` → alterna o modo e emite
  eventos).
- `?bigpicture=1` na URL ou `--bigpicture`/`--big-picture` na inicialização
  (consumido uma vez após a primeira carga da janela).

## Backend e contrato IPC

Todos os comandos devolvem `IpcResponse` (`{ success, data?, error? }`), com
mensagens de erro fixas em pt-BR e validação Task 04:

| Comando                    | Uso                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `big_picture_get_prefs`    | Preferências `bigPicture` (`monitorId`, `hudButton`, `sounds`)                      |
| `big_picture_set_prefs`    | Patch parcial estrito (`{ patch: { ... } }`) validado/normalizado                   |
| `big_picture_get_monitors` | Monitores reais do Windows (id estável, rótulo, tamanho, posição, primário, escala) |
| `big_picture_enter`        | Entra em tela cheia no monitor resolvido (prefs → primário → 1º)                    |
| `big_picture_exit`         | Restaura a janela ao snapshot anterior (idempotente)                                |
| `big_picture_status`       | `{ active, monitorId }`                                                             |

Eventos emitidos pelo backend (fora da thread do IPC): `big-picture:entered`
(`{ active, monitorId, captureDataUrl: null, ... }`), `big-picture:exited`
(`{ active: false }`), `big-picture:fullscreen-changed` (`{ active }`) e
`big-picture:enter-requested` (entrada pelo atalho). `big-picture:toggle`
continua sendo emitido pelo atalho por compatibilidade; o backend alterna o
estado (entra se inativo, sai se ativo) numa thread própria.

A biblioteca é lida pelos comandos existentes (`games_get`, `games_running`,
`games_launch`, `games_stop`, `games_get_icon`, `games_get_cover`) — nada de
novo contrato para jogos.

## Teclado e gamepad

| Entrada                    | Ação                                                |
| -------------------------- | --------------------------------------------------- |
| `←` / `→` / `Home` / `End` | Navega o carrossel (sem wrap-around)                |
| `Enter` / `Espaço`         | Inicia o jogo focado ou encerra se estiver rodando  |
| `M`                        | Abre/cancela as opções                              |
| `Esc` / `B`                | Fecha opções (volta um nível) ou sai do Big Picture |
| `Tab` / `Shift+Tab`        | Foco preso no overlay / painel de opções            |

Gamepad via Gamepad API do WebView2 (polling em `requestAnimationFrame`, ou
intervalo de 100 ms quando ausente): A confirma, B volta/sai, LB/RB movem ±5,
D-pad/analógico esquerdo navegam, Menu abre opções, View ignora, botão
configurado do HUD (`hudButton`) é aceito sem erro, conexão/desconexão são
anunciadas em região viva. Sem controle ou sem API, o modo segue no teclado.

## Opções e preferências

O painel de opções (diálogo local com backdrop) tem:

- **Continuar**, **Configurações do Big Picture** e **Sair do Big Picture**;
- em Configurações: **Monitor** (cicla entre automático, monitores reais e um
  id salvo desconectado marcado como "Indisponível"), **Botão do HUD** (cicla
  0..=15) e **Sons** (Ligados/Desligados), além de **Voltar**.

Cada ajuste chama `big_picture_set_prefs` com patch parcial e mostra feedback
`role=status` ("Ajuste salvo.") ou `role=alert` com o erro do backend; o
renderer revalida a resposta com `normalizeBigPictureConfig`.

## Fundo em tela cheia

O fundo replica o `BigPictureCarousel.tsx` do Electron (classe do `<img>` e
gradientes iguais) e é recalculado a cada troca de foco/arte:

- **Prioridade da arte**: capa (`games_get_cover`) → ícone (`games_get_icon`) →
  gradiente da superfície (`linear-gradient(160deg, var(--surface-3),
var(--bg-base))`). Sem jogo focado, o fundo fica vazio (`kind="none"`) e os
  scrims somem.
- **Capa** (`.kolnd-bp__bg-art--cover`): `object-fit: cover`, `opacity: 0.85`,
  `blur(2px)`, `transform: scale(1.02)`.
- **Ícone** (`.kolnd-bp__bg-art--icon`): `object-fit: cover`, `opacity: 0.35`,
  `blur(34px)`, `transform: scale(1.15)`.
- **Leitura** (`.kolnd-bp__scrim--vertical` / `--radial`, `aria-hidden`):
  escuro no topo/base (5%→transparente 60%→topo 100%) e vinheta radial
  (transparente 15% → `--bg-base` 85%) usando os tokens `--bg-base`.
- **Troca suave/determinística**: cada foco/arte gera uma camada
  `.kolnd-bp__bg-layer--current`; a anterior vira `--leaving` e é removida após
  o timeout de 400 ms (`data-bp-bg-kind`/`data-bp-bg-game` no contêiner e
  `getState().background`). Re-renderizações com o mesmo foco/arte não
  recriam a camada. `prefers-reduced-motion` desliga o fade.
- **Privacidade/acessibilidade**: imagens com `alt=""`/`draggable="false"` e
  contêiner/scrims `aria-hidden="true"`; sem requisições externas (data URLs do
  backend).

## Acessibilidade

- Overlay `role="dialog"`, `aria-modal="true"`, `aria-label="Big Picture"`,
  `tabindex="-1"`; shell fica `inert`/`aria-hidden` enquanto aberto.
- Trap de foco no overlay e no painel de opções; foco devolvido ao elemento
  anterior ao sair.
- Regiões vivas (`aria-live="polite"`) anunciam jogo selecionado, início/fim
  de jogo, conexão/desconexão do controle e erros (`role="alert"`).
- `prefers-reduced-motion` desliga animação/transição; foco visível nos botões.

## Simplificações frente ao Electron

- Transição de entrada é um fade/zoom CSS leve (sem WebGL, partículas ou
  captura de tela; os campos de captura do contrato viajam como `null`).
- SFX são tons sintetizados por WebAudio (sem arquivos de áudio novos), e o
  `sounds: false` desliga os efeitos.
- O menu de opções traz só Continuar, Configurações (monitor/botão do HUD/sons)
  e Sair — sem definir/remover banner, desligar o PC ou fechar o Hub.
- HUD não é alternado pelo Big Picture (a preferência `hudButton` é mantida e
  exibida nas dicas; o toggle do HUD continua no atalho próprio).
- Encerrar o jogo focado usa o mesmo `Enter`/botão primário quando ele está em
  execução (o Electron só lança; o requisito aqui inclui permitir encerrar).

## Testes

```powershell
node --test kolnd-hub-rust/src/screens/bigPicture/bigPicture.test.mjs
node --test --experimental-test-coverage kolnd-hub-rust/src
```
