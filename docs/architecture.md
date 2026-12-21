# Arquitetura do Kolnd Hub

> Visão técnica do app em `kolnd-hub/` — documenta o que **existe** no código, não o ideal.
> Para comandos de desenvolvimento e release, veja [`kolnd-hub/README.md`](../kolnd-hub/README.md);
> para regras operacionais de agentes, [`kolnd-hub/AGENTS.md`](../kolnd-hub/AGENTS.md);
> para o processo de release, [`RELEASE.md`](RELEASE.md) (nesta pasta).
>
> **Status: preliminar — pendente de revisão do usuário (tarefa 11-11.1, etapa T5).**

## 1. Visão geral

O Kolnd Hub é a central de controle do ecossistema Kolnd: inicia/para/monitora os
programas (Kloud Games e Absolem), gerencia a inicialização do PC, a biblioteca de
jogos (Steam, Epic Games e Minecraft Launcher) e a própria desinstalação. É um app
Electron empacotado como instalador NSIS único.

Stack (ver [`kolnd-hub/package.json`](../kolnd-hub/package.json)):

- **Electron 28** + **electron-vite 2** (build/dev HMR) + **electron-builder** (NSIS)
- **React 18** + **TypeScript 5** (modo `strict`, projetos `tsconfig.node.json` e `tsconfig.web.json`)
- **Tailwind CSS 3** + **Framer Motion** + **lucide-react**
- **electron-store 8** (config persistente) + **Vitest** (testes) + **ESLint 10** (flat config) + **Prettier**

Entry do main: `./out/main/index.js` (campo `main` do `package.json`; gerado pelo electron-vite).
O appId é `com.kolnd.hub` (`electron-builder.yml`; `app.setAppUserModelId` em `index.ts`).

## 2. Processos

```
┌─────────────────────────────── Máquina do usuário ───────────────────────────────┐
│                                                                                  │
│  ┌──────────────┐   contextBridge    ┌──────────────┐    ipcRenderer.invoke      │
│  │   RENDERER   │ ◄───────────────►  │   PRELOAD    │ ◄────── sandbox ──────┐    │
│  │  React (TSX) │   window.api.*     │  index.ts    │                       │    │
│  └──────┬───────┘                    └──────────────┘                       │    │
│         │                                                                    ▼    │
│         │ webPreferences: sandbox + contextIsolation + nodeIntegration: false     │
│         │                                                                       │
│  ┌──────▼────────────────────────────────────────────────────────────────────┐  │
│  │                            MAIN (Node/Electron)                            │  │
│  │  index.ts — janela, tray, single-instance, IPC, first-run, desinstalação   │  │
│  │  store.ts — config persistente (electron-store + migrações)                │  │
│  │  processManager.ts — launch/stop/status, eventos status-change/output      │  │
│  │  firstRun*.ts — fluxo de primeira execução                                 │  │
│  │  logger.ts — logs com rotação e redação                                    │  │
│  │  crashReporting.ts — crashReporter local (uploadToServer: false)           │  │
│  └────────────────────────────────────────────────────────────────────────────┘  │
│                                                                                  │
│  Disco (%APPDATA%\kolnd-hub): config.json · first-run-complete.flag · logs\      │
│                               Crashpad\ (minidumps) · game-icons\                │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### Main (`src/main/`)

Processo Node completo. Responsabilidades principais:

- **Janela** (`index.ts`): `frame: false` + `titleBarStyle: 'hidden'` (title bar customizada
  no renderer), 1280×800 (mín. 900×600), `show: false` → mostra em `ready-to-show`.
- **Single instance**: `app.requestSingleInstanceLock()` é pedido **antes** de qualquer
  bootstrap; sem o lock, `app.quit()` roda imediatamente e nada é tocado. Uma segunda
  instância restaura/focaliza a janela existente (ou cria uma, se ela inexistir).
- **Segurança de navegação**: `setWindowOpenHandler` nega tudo e só abre externamente
  URLs `https:`/`http:`/`mailto:` (allowlist `isAllowedExternalUrl`); `will-navigate`
  é bloqueado sempre — em dev permite apenas a origem do dev server (HMR).
- **Tray**: ícone 32×32 em `resources/tray-icon.png` (`extraResources`; sem o arquivo,
  cai numa imagem vazia + aviso no log) e menu "Abrir Kolnd Hub" / "Sair". "Abrir"
  mostra/focaliza a janela (recria se ela não existir); "Sair" marca a saída
  (`markQuitting`), chama `processManager.killAll()` + `app.quit()` e fica **inerte
  durante uma desinstalação**. O evento `window-all-closed` não encerra o app (fica na
  bandeja).
- **Fechar a janela (X/Alt+F4/close do SO)**: o handler `close` é anexado **dentro de
  `createWindow`** (em `whenReady`, antes da criação, `mainWindow` ainda é `null`). Sem
  `isQuitting()`, ele chama `event.preventDefault()` e `hide()` — vai para a bandeja, sem
  diálogo e sem encerrar. O IPC `window:close` (X da title bar customizada) faz o mesmo.
  Encerrar de verdade só pelo **Sair explícito**: Mais → Encerrar Hub (modal → IPC
  `app:shutdown` → `shutdownHub`) ou Sair da bandeja. Durante desinstalação, o close fica
  inerte (não oculta). `query-session-end`/`session-end` marcam a saída para não bloquear
  logoff/shutdown do Windows. O antigo diálogo nativo `confirmAndQuit` foi removido.
- **Instância única + `activate`** (macOS): reexibe a janela oculta na bandeja ou cria
  uma nova, se não houver nenhuma.
- **Pré-requisito de caminho**: `setBaseDir(is.dev ? process.cwd() : dirname(app.getPath('exe')))`
  — caminhos relativos da config resolvem a partir do diretório do Hub, nunca do cwd herdado.
- **Atualização do app** (`appUpdates.ts`): a cada abertura o renderer chama
  `updates:check`, que faz **um** GET na API pública do GitHub
  (`/repos/Gui-Kol/kolnd-hub/releases/latest`). O banner "Nova atualização disponível"
  compara a tag `vX.Y.Z` da release com `app.getVersion()` por **SemVer** (prerelease
  ordena antes da release correspondente; tag fora do formato não vira banner). O
  banner some só para a sessão em "Depois".
  `updates:install` reconsulta a release pelo ID, exige `.exe` de instalação **e**
  `digest` SHA-256 publicado (release sem hash só oferece a página), baixa o `.exe` para
  `%TEMP%\kolnd-hub-updates` com allowlist de host + SHA-256 do download, verifica a
  assinatura Authenticode (aceita `NotSigned` porque o projeto não assina; recusa
  `HashMismatch`, `NotTrusted` e saída ilegível) e revalida o hash do arquivo em disco
  imediatamente antes de abrir o NSIS, encerrando o Hub para liberar os arquivos.
  `updates:cancel` interrompe o download. Falha de rede é silenciosa; nenhum dado sai
  da máquina além do GET.
- **Kloud Games sempre elevado** (`kloudGames.ts`): `kloud-games:launch` usa
  `launchKloudGamesElevated()` (PowerShell `Start-Process -Verb RunAs`) em vez do
  `processManager`, em qualquer conta do Windows. O estado do app vive em
  `C:\Program Files\KLOUD_GAMES\config` (log, `apps.json`, certificados em
  `config\credentials`), que usuários comuns não conseguem escrever nem ler; sem UAC o
  app morre com `use_certificate_chain_file: Acesso negado`. Como o processo elevado não
  é filho do Hub, o status vem do `tasklist` e o `app:stop` também eleva (`taskkill`).
- **Aplicações padrão do Kloud** (`kloud-games/src_assets/windows/assets/apps.json`): a lista
  abre o **Kolnd Hub em Big Picture** como primeira opção, seguida de **Desktop** e **Steam Big
  Picture** (mantida para Steam Deck/Link). O `cmd` usa o token `{{KOLND_HUB}}`, resolvido no
  Kloud por `config\hub-path.txt` (escrito pelo Hub na mesma elevação do `kloud-games:launch`,
  UTF-8 sem BOM) → `%ProgramFiles%` → `%ProgramFiles(x86)%`; sem caminho resolvido o Kloud loga
  e mantém a linha original, nunca executa outro binário. O arquivo só é copiado para
  `config\apps.json` na primeira execução; numa atualização, o Kloud troca o arquivo pelo novo
  padrão **apenas** quando ele ainda é semanticamente igual ao `apps-legacy.json` embarcado —
  JSON editado pelo usuário é preservado.

### Preload (`src/preload/`)

`index.ts` expõe uma única superfície — `window.api` — via `contextBridge`, com um método
por canal IPC (invocações) e helpers de assinatura/remoção para eventos
(`onStatusChanged`, `onAppOutput`, `onFirstRunProgress`…). O renderer **nunca** vê
`ipcRenderer`, `require` ou Node. `index.d.ts` tipifica `window.api` para o renderer.

### Renderer (`src/renderer/`)

React puro (sem acesso a Node/DOM do main). Estrutura:

- `components/` — Dashboard, Settings, Inicializacao (startup do PC), Biblioteca,
  Chat (`Chat.tsx`, `<webview>` do Go Live em partição própria, fora das transições
  animadas e mantido montado ao trocar de página), FirstRunInstall, Uninstall* (zona
  de perigo), etc.
- `hooks/` — `useGamesRunning.ts`
- `lib/` — lógica pura e testável (`appsConfig.ts`, `hubConfig.ts`,
  `startup.ts`, `uninstall.ts`…). Testes Vitest co-localizados
  (`*.test.ts`).
- `config/apps.ts` — definição estática dos apps padrão do Hub.

A topbar expõe **5 páginas**: Ferramentas, Biblioteca, Chat, Meu PC (Inicialização) e
Configurações. Só a página **Chat** renderiza um `<webview>` (Go Live) e fica fora das
transições animadas; as demais seguem no `AnimatePresence` do `App.tsx`. Depois da
primeira visita o Chat **permanece montado** ao trocar de aba — fica escondido com
opacidade ~0, `pointer-events: none` e `inert` (nunca `visibility: hidden`/`display: none`,
que podem marcar a página do site como oculta) e o guest não é destruído: a sessão, o
login e o scroll do site continuam intactos, e a Page Visibility e os timers seguem
ativos. O `<webview>` recebe `backgroundThrottling: false` em `will-attach-webview`
(`src/main/chat.ts`), então a chamada continua com a aba inativa, com a janela oculta na
bandeja ou minimizada. Nesses dois últimos estados o Chromium ainda reporta
`document.visibilityState === 'hidden'` ao guest, mas os timers não são estrangulados —
coberto pelo E2E do Chat. Falhas do guest também são tratadas no renderer:
`did-fail-load` passa por `describeChatLoadError` (offline, DNS, timeout, recusa,
certificado, bloqueio — mensagens e retry em pt-BR), cada navegação tem timeout de 45 s,
falhas repetíveis têm no máximo duas recargas automáticas e crash/travamento mostram uma
tela de erro com **Reiniciar Chat** (recria o `<webview>` na mesma partição) e **Abrir no
navegador**. Eventos `online`/`offline` só mostram a faixa de status; uma página já
carregada nunca é recarregada por um evento tardio. Em tela cheia HTML
(`enter-html-full-screen`/`leave-html-full-screen`) o root do Chat vira `fixed inset-0`,
o cabeçalho do Hub é ocultado e o guest ocupa a viewport; ao sair, o layout e o
`fullBleed` voltam ao normal sem recriar o `<webview>`. O estado é só de sessão (não vai
para o store). Como o Electron 28 compõe a superfície do `<webview>` em fullscreen acima
do HTML do embedder, o Hub não consegue desenhar um botão flutuante por cima do vídeo: a
saída visível é o controle nativo do site, e Esc é tratado no main. As ações do
cabeçalho que derrubam a chamada (**Recarregar**, **Início**, **Voltar** e
**Avançar**) passam por `shouldConfirmChatExit`: confirmam quando o `pathname`
atual é de sala (`isChatRoomPath`: `/rooms/<id>`, `/room/<id>`, `/watch/<id>`,
`/stream/<id>`, `/cam/<id>` — nunca `/rooms` nem `/groups`) ou quando
`view.isCurrentlyAudible()` indica áudio ativo, salvo se o usuário marcou
"Não perguntar nesta sessão". A decisão é lida no clique (a SPA muda de rota
sem reload) e o diálogo reutiliza `Modal`/`useFocusTrap`: foco inicial em
Cancelar, Esc fecha, foco volta ao botão de origem e o `<webview>` não é
recriado. O checkbox é só de sessão (memória do componente), nunca do store.
`isCurrentlyAudible()` pode ser falso com o usuário mudo/silêncio total; por
isso o caminho de sala é o sinal primário e a heurística não bloqueia a
navegação normal do site. O clique direito no guest abre um menu nativo montado
pelo main a partir de `buildChatContextMenuModel` (`shared/chat.ts`): sugestões
de ortografia, Copiar/Colar/Selecionar tudo, Copiar link e — só quando
`classifyChatNavigation` devolve `external` — Abrir link no navegador. A ação
roda no main com APIs do `WebContents`/`clipboard` (limite de 4 KB), nunca
executa JavaScript de `params` e o menu fecha sem tirar o foco do guest. A
sessão do Chat recebe `setSpellCheckerLanguages(['pt-BR'])` quando o dicionário
já existe no Electron; se não existir, mantém o padrão e loga, sem baixar nada.
"Inspecionar elemento" só é incluído em build não empacotado com
`KOLND_HUB_LOG_LEVEL=debug`. Os controles do cabeçalho são de sessão e não vão
para o store: **Avançar** espelha `canGoForward`/`goForward` (sincronizados em
`did-navigate`, `did-navigate-in-page` e `did-stop-loading`), o **zoom** vai de
0,5× a 2,0× em passos de 0,1 (`getZoomFactor`/`setZoomFactor`, reset no
percentual), o **mudo** usa `setAudioMuted`/`isAudioMuted` e silencia todo o
áudio do guest — não é o microfone do site — e **Copiar link da sala** lê
`view.getURL()`, valida com `isChatUrl`/`isChatNavigationUrl` e envia ao main
por `window.api.copyText` (`clipboard:write`, string ≤ 8 KB); o log guarda só o
tamanho, nunca a URL. O feedback “Link copiado”/“Falha ao copiar o link” usa
`role="status"`/`aria-live` por 2 s. O título de `page-title-updated` é limpo
(sem ` | Go Live`, máximo de 80 caracteres) e vira o subtítulo, com fallback
“Grupos e salas do Go Live”. Em larguras estreitas os textos dos botões
primários somem e o `aria-label` permanece; o cabeçalho não quebra linha nem
cria overflow horizontal (testado em 900 e 1280 px). O compartilhamento de tela
também é escolhido no renderer: quando o site chama `getDisplayMedia`, o main
lista telas/janelas com
`desktopCapturer` (320×180, `fetchWindowIcons`, até 50 fontes), normaliza os
dados e envia `chat:display-request`; o `ChatScreenShareModal` reutiliza
`Modal`/`useFocusTrap`, separa **Telas** e **Janelas**, seleciona uma fonte
(foco inicial na primeira tela) e oferece o checkbox de áudio do sistema — só
quando o main informa que o loopback está disponível (Windows). **Cancelar**/Esc
responde `sourceId: null`; **Compartilhar** devolve apenas o id escolhido, e
nada é capturado antes dessa resposta explícita. O item **Chat** da topbar e do mega
menu mostra **não lidas** a partir do `page-title-updated` do guest: o main converte
`(N) …`, `[N] …`, `•`/`*`, “N mensagens” e “nova mensagem” em
`{ count, hasUnread }` com `parseChatUnread` (`shared/chat.ts`) e envia `chat:unread`
só quando o valor muda; o título do site (que pode conter nome de grupo/canal) nunca
atravessa o IPC nem vai para o log. O `App.tsx` assina `window.api.onChatUnread`,
ignora eventos enquanto a página Chat está ativa, zera o indicador ao navegar para o
Chat e só re-renderiza quando o valor calculado muda. Sem número, o badge vira um
ponto; acima de 9, `9+`; o estado é só de sessão (não vai para o store) e não há
animação piscando. O clique da notificação nativa é tratado pelo Chromium/Windows —
o Hub não o intercepta. A última sala do Chat é persistida localmente pelo main
em `chatPrefs.lastPath` (`normalizeChatLastPath` em `shared/chat.ts`): só o
`pathname`, sem query/hash, nunca hosts/caminhos de login/OAuth/convite e no
máximo 300 caracteres. O `Chat.tsx` busca `chat:get-preferences` **antes** de
criar o `<webview>`, revalida com `isChatUrl`/`normalizeChatLastPath` e usa
`https://golive.nemtudo.me<lastPath>` como `src`; qualquer valor inválido cai em
`CHAT_URL` e o **Início** continua indo para `/groups`. O menu **Mais opções** do
cabeçalho expõe **Abrir no navegador** (URL fixa, sem query) e **Limpar sessão do
Chat**: um modal pt-BR avisa que o usuário vai sair da conta e perder a sala; ao
confirmar, o IPC `chat:clear-session` (só a janela principal) limpa
`session.fromPartition('persist:golive')` com `clearStorageData()` + `clearCache()`,
zera `chatPrefs.lastPath` e o renderer recria o guest em `CHAT_URL`. Durante a
operação a UI mostra **Limpando…** e não aceita duplo clique; nenhuma outra
partição/sessão do Hub é apagada. Na acessibilidade, o `<webview>` tem nome
explícito **Chat do Go Live** (`title` + `aria-label`, sem `role="application"`
para não prender o leitor), o `<h1>` nomeia a região do guest e os estados usam
regiões vivas: carregamento `role="status"`/`aria-live="polite"`, erro
`role="alert"` com foco na ação de recuperação, offline/travamento
`role="status"` e uma região curta para “Link copiado”, zoom e mudo. Com a aba
inativa, `inert` + `aria-hidden` impedem Tab/mouse no guest; ao voltar, o foco
vai ao cabeçalho (nunca ao site). Os controles expõem `aria-label`/`title`,
`aria-pressed` no mudo, valor atual no zoom e `aria-haspopup`/`aria-expanded`
em **Mais opções**; o badge de não lidas leva o rótulo “Chat, N não lidas” no
botão e o número/ponto é decorativo (`aria-hidden`). Os três modais reutilizam
`Modal`/`useFocusTrap` com título/descrição vinculados, foco inicial em
Cancelar (no seletor de tela, na primeira fonte), Esc fechando e devolvendo o
foco, checkbox com label e radiogroup com foco “roving” por setas/Home/End.
O contrato funcional completo do Chat — permissões, login/OAuth, segundo
plano, downloads, não lidas, última sala, matriz E2E × manual e limitações —
está em [`chat.md`](chat.md).

O **Big Picture** (`components/bigPicture/`) **não é uma segunda `BrowserWindow`**:
é um overlay `position: fixed` da janela principal, montado no `App.tsx` como
sibling do `Layout`. O `Layout` (e o `<webview>` do Chat, se já montado) continua
montado atrás do overlay — o shell recebe `inert`/`aria-hidden`/`pointer-events-none`
(nunca `display: none`, que redimensionaria o guest) e o main coloca a janela em
tela cheia no monitor escolhido, guardando bounds/maximizado/tela cheia para
restaurar na saída. A máquina de estados `entering → active → exiting` fica no
`App.tsx`; o shell do modo desenha o carrossel, a transição (≈1,2 s, coreografia
em camadas — backdrop, letterbox com fio accent, feixe, anéis, foco e vizinhos —
que termina na geometria exata do carrossel para um match cut sem pulo de
tamanho nem título duplicado; pulável por qualquer tecla e fade de 150 ms com
`prefers-reduced-motion`), as opções
(Menu/Start **ou Esc**), as dicas e o aviso de controle desconectado. A biblioteca chega por
`useBigPictureLibrary` (jogos, ícones, capas e banners do foco ±2 e "em execução"); o
controle é lido pela Gamepad API em `hooks/useGamepad.ts` + `lib/gamepad/`
(mapeamento `standard`) e traduzido em intenções puras por
`lib/bigPictureControls.ts`. O atalho do HUD (padrão R3, configurável) chama o
IPC existente `hud:toggle`; `H` faz o mesmo pelo teclado.

**Menu de opções e energia:** Esc com o menu fechado **abre** o menu (Start do
controle faz o mesmo); Esc/B com o menu aberto voltam um nível — cancelam a
confirmação pendente ou fecham o menu. `B` com o menu fechado continua saindo do
modo. O menu é data-driven por `id` (`BigPictureOptions.tsx`) e navega por
↑/↓, ←/→, `A`/`D` (teclado) e D-pad/analógico (controle). "Desligar o PC" e
"Fechar o Kolnd Hub" confirmam dentro do próprio menu antes de chamar o IPC:
`power:shutdown-now` (novo, sem argumentos) e `app:shutdown` (existente).

**Fundo do carrossel:** prioridade **capa** (`games:get-cover`) → **banner
online** (`games:get-banner`) → **ícone** (`games:get-icon`). Com capa/banner o
blur é leve (6,8 px) e a opacidade maior; sem os dois, o visual é o anterior com
**15% menos blur** (ícone com `blur-[34px]` + `opacity-35` + `scale-[1.15]`). O banner personalizado
por jogo é a **mesma capa da Biblioteca**: o menu chama `games:pick-cover` →
`games:set-cover` → `games:update({ coverPath })` e invalida a entrada do
`useBigPictureLibrary` (`refreshCover`) para o fundo trocar na hora.

**Banner online por appid:** `games/get-banner` (`main/games/banners.ts`) valida
o id, confere que o jogo existe e tem `steamAppId` inteiro > 0 — sem appid
devolve `null` **sem tocar na rede** — e delega a `fetchSteamBanner` em
`main/games/iconOnline.ts`, que reaproveita a allowlist de hosts
(`cdn.cloudflare.steamstatic.com`), o redirect validado, o timeout de 6 s, o teto
de 4 MB e a validação de content-type, tentando `library_hero.jpg` e caindo para
`header.jpg`. Só o appid numérico sai na URL; não há busca por nome, Wikipédia,
host novo, escrita em disco nem chave de store. O cache é em memória por sessão
(inclusive negativo) com deduplicação de chamadas simultâneas. O main devolve
sempre um `data:` URL e o renderer confere o prefixo `data:image/` antes de usar
— por isso a CSP (`img-src 'self' data:`) não muda.

**Arrasto e seleção:** nenhuma imagem do overlay pode ser arrastada nem
selecionada: `draggable={false}` em todas as `<img>`, `preventDefault()` no
`dragstart` do overlay e do carrossel, e uma regra CSS em `index.css`
(`-webkit-user-drag: none` + `user-select: none`) como rede de segurança.

A página **Ferramentas** agrupa os
programas por categoria e permite criar tabelas personalizadas (`shared/sections.ts`,
persistidas em `sections`).

Fallback de config no renderer: `lib/hubConfig.ts` lê/grava via IPC (`config:*`); se o
store estiver indisponível/corrompido, cai no `localStorage` (e na primeira abertura
migra o legado `localStorage` → electron-store via `config:migrate`, renomeando as
chaves antigas para `.bak`).

## 3. IPC + validação

Todo canal é `ipcMain.handle` (request/response) ou `ipcMain.on` via eventos
`webContents.send` (progresso de first-run/desinstalação, saída de processos).
Os canais são registrados por funções `register*Ipc()` chamadas em `app.whenReady()`,
mais handlers inline em `index.ts`:

| Registro                                 | Arquivo                                                                        | Canais (exemplos)                                                                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registerConfigIpc` / `registerPrefsIpc` | `store.ts`                                                                     | `config:get`, `config:setApps`, `config:setSections`, `config:migrate`, `prefs:get`/`prefs:set`                                                                                                                                                      |
| `registerFirstRunIpc`                    | `firstRunInstaller.ts`                                                         | `firstRun:start`/`cancel`/`retry-kloud-games` + eventos `firstRun:*`                                                                                                                                                                                 |
| `registerWingetIpc`                      | `wingetUpdater.ts`                                                             | `winget:list-upgrades`, `winget:upgrade-one`, `winget:kill-upgrade`                                                                                                                                                                                  |
| `registerTempCleanerIpc`                 | `tempCleaner.ts`                                                               | `system:clean-temp`                                                                                                                                                                                                                                  |
| `registerGameCachesIpc`                  | `ipc/gameCaches.ts`                                                            | `game-caches:preview`, `game-caches:clean`                                                                                                                                                                                                           |
| `registerRamMonitorIpc`                  | `ramMonitor.ts`                                                                | `ram:info`                                                                                                                                                                                                                                           |
| `registerRamOptimizerIpc`                | `ramOptimizer.ts`                                                              | `ram:optimize`, `ram:purge-standby`                                                                                                                                                                                                                  |
| `registerRamAutoIpc`                     | `ramAutoOptimizer.ts`                                                          | `ram:auto-get`, `ram:auto-set`                                                                                                                                                                                                                       |
| `registerGameSuspensionIpc`              | `ipc/gameSuspension.ts`                                                        | `game-suspension:get`/`set` + evento `game-suspension:change`                                                                                                                                                                                        |
| `registerDisplayIpc`                     | `displaySettings.ts`                                                           | `display:get`, `display:set-resolution`, `display:set-scale`, `display:confirm-change`, `display:revert-change` + evento `display:change-reverted`                                                                                                   |
| `registerPreJogoIpc`                     | `ipc/pre-jogo.ts`                                                              | `pre-jogo:check`, `pre-jogo:open-settings` (somente leitura; sem chave no store)                                                                                                                                                                     |
| `registerHudIpc`                         | `hud/index.ts`                                                                 | `hud:get`/`set-shortcut`/`set-visible`/`toggle`/`set-size`/`set-background`/`set-items`/`report-size` + `hud:status`/`hud:update`; `shortcuts:get`/`shortcuts:set` (HUD, Big Picture e foco)                                                         |
| `registerBigPictureIpc`                  | `bigPicture.ts`                                                                | `bigPicture:get-prefs`/`set-prefs`/`get-monitors`/`enter`/`exit`/`status` + eventos `bigPicture:fullscreen-changed` e `bigPicture:enter-requested`                                                                                                   |
| `registerFocusModeIpc`                   | `focusMode.ts`                                                                 | `focus:get`/`set-active`/`set-auto-exit` + evento `focus:changed`                                                                                                                                                                                    |
| `registerGamesIpc`                       | `games.ts`                                                                     | `games:get`/`add`/`update`/`remove`/`launch`/`stop`/`get-cover`/`get-banner`/…                                                                                                                                                                       |
| `registerPowerScheduleIpc`               | `powerSchedule.ts`                                                             | `power:get-schedule`, `power:schedule-shutdown`, `power:cancel-shutdown`, `power:shutdown-now` (desligamento imediato, sem argumentos)                                                                                                               |
| `registerGameImportIpc`                  | `gameImport.ts` (+ `steamScanner.ts`, `epicScanner.ts`, `minecraftScanner.ts`) | `games:import-all`                                                                                                                                                                                                                                   |
| `registerRemoteAccessIpc`                | `ipc/remoteAccess.ts`                                                          | `remote:status`/`get-mode`/`set-mode`/`public-ip`/`install-zerotier`/`open-zerotier`/`set-zerotier-open`/`open-kloud-web`/`copy`                                                                                                                     |
| `registerProntidaoStreamingIpc`          | `ipc/prontidaoStreaming.ts`                                                    | `prontidao-streaming:check` (somente leitura; `gateway` ou IPv4 manual; sem chave no store)                                                                                                                                                          |
| `registerUpdatesIpc`                     | `ipc/updates.ts`                                                               | `updates:check`, `updates:install`, `updates:cancel` + evento `update:progress`                                                                                                                                                                      |
| `registerUninstallIpc`                   | `uninstaller.ts` (barrel; domínio em `uninstall/{shared,kloud,hub}.ts`)        | `uninstall:kloud-status`/`kloud-games`/`kloud-orphan`/`remove-kloud-service`, `uninstall:hub-status`, `uninstall:backup-data`, `uninstall:open-logs` + eventos `uninstall:progress/log/complete`                                                     |
| inline em `index.ts`                     | —                                                                              | `app:launch`/`stop`/`status`/`all-status`/`logs`/`shutdown`/`preview-icon`, `kloud-games:launch`/`status`, `window:*`, `shell:*`, `system:*`, `startup:*`, `dialog:pick-path`, `diagnostic:export`, `firstRun:check`/`markComplete`, `uninstall:hub` |

O checklist pré-jogo é somente leitura e **não cria chave no store** (nem migração): o cache é em memória por 30 s. `pre-jogo:check` aceita no máximo `{ force?: boolean, gameId?: string }`, validado por `normalizePreJogoCheckParams`; `pre-jogo:open-settings` só aceita as chaves fixas do contrato e o main resolve a URI `ms-settings:` — nenhuma URI vinda do renderer atravessa o IPC.

A prontidão para streaming também é somente leitura e **não cria chave no store** (nem migração). `prontidao-streaming:check` aceita no máximo `{ alvo?: { tipo: 'gateway' } | { tipo: 'manual'; ip: IPv4 } }`, validado por `normalizeProntidaoCheckParams`; o IP manual existe apenas no estado do modal, o main devolve só o agregado de rede (nunca o endereço) e o log registra apenas a contagem de itens. UDP 47998–48002 é sempre `nao_verificado` — o Hub nunca declara UDP aberto.

**Big Picture:** `bigPicture:set-prefs` recebe `unknown` e passa por
`normalizeBigPictureConfig` (`shared/bigPicture.ts`) antes de gravar — só
`monitorId` no formato de id do Electron, `hudButton` inteiro 0–15 ou `null`
(desligado) e `sounds` boolean. `bigPicture:enter`/`exit` não aceitam monitor,
bounds nem coordenadas do renderer: o main resolve o monitor com
`resolveBigPictureMonitor` (id salvo → primário → primeiro), tira o snapshot da
janela antes de `unmaximize`/`setBounds`/`setFullScreen(true)` e restaura no
`leave-full-screen` (com fallback de 1 s e token que invalida um restore
anterior). Se o SO derrubar a tela cheia (Esc/atalho do Windows), o main emite
`bigPicture:fullscreen-changed { active: false }` e o renderer desmonta o
overlay; `bigPicture:status` permite reidratar o modo após um reload. O handler
é idempotente (entrar duas vezes não sobrescreve o snapshot original) e fica
bloqueado durante a desinstalação destrutiva. Quando a entrada acontece pelo
atalho global, `toggleBigPicture(ctx)` chama a **mesma** `enterBigPicture` e o
main emite `bigPicture:enter-requested` para o renderer montar o overlay.
`--bigpicture` (`main/cliArgs.ts`, parse puro testado): no cold start o main carrega a
janela com `?bigpicture=1` e o `App.tsx` pede a entrada **uma vez**, depois do shell
carregar; numa segunda instância, o handler foca a janela existente e chama
`toggleBigPicture`, ou recria a janela já com a query. A flag vence `--hidden` e é
ignorada na primeira execução (o assistente sempre aparece).

**Atalhos globais e modo foco:** `hud/index.ts` é o **único** dono de
`globalShortcut` — a tabela cobre `hud`, `bigPicture` e `focus`, com conflito
interno comparado pela forma canônica de `normalizeAccelerator`, rollback do
anterior em falha de registro e `unregisterAll()` único no `will-quit`.
`shortcuts:get`/`shortcuts:set` devolvem o status das três ações; `null`/`''`
desativam sem virar erro. O `hud.shortcut` é anulável; as ações novas vivem em
`atalhos` (default `{ bigPicture: null, modoFoco: null }`). O estado do foco
(`modoFoco = { ativo, sairNoFimDoJogo }`) é do main (`focusMode.ts`), persiste no
store e é publicado por `focus:changed`. O gate
`shouldSuppressHubNotification()` fica imediatamente antes do **único**
`new Notification` do app (`ipc/processEvents.ts`) e silencia só a notificação
nativa do Hub; status e registro de uso continuam.

### Atualizações do PC (winget)

`winget:list-upgrades` passa por `listUpgradableCached(force)`: uma lista bem-sucedida fica
em memória por **10 min** (`WINGET_LIST_CACHE_TTL_MS`) e é reutilizada ao reabrir a aba sem
rodar o winget — nem o probe `winget --version`. O argumento opcional `{ force: true }`
(botão "Verificar novamente") ignora o cache. Erros não são cacheados; chamadas
concorrentes compartilham a mesma promessa em voo; e o sucesso de `winget:upgrade-one`
chama `invalidateUpgradableCache()`, forçando a próxima lista a ser real.

### Acesso remoto (ZeroTier)

`remoteAccess.ts` lê `zerotier-cli -j info|listnetworks`, `sc.exe query ZeroTierOneService` e
`tasklist` da GUI **em paralelo** (timeout curto, sempre `execFile` assíncrono — nada de
`execFileSync`). O selo do card combina serviço + janela: **Aberto**, **Aberto em segundo
plano**, **Fechado**, **Não instalado**; o estado de rede existente (Conectado/Sem rede/Acesso
negado…) continua separado. `remote:set-zerotier-open` recebe `unknown`, valida boolean e
abre/fecha pelo `setZeroTierOpen`: abrir liga o serviço (se parado) e a GUI oficial; fechar
encerra a GUI (best-effort, sem elevação) e para o serviço. A elevação vai por
`Start-Process powershell -Verb RunAs -Wait -PassThru` com `-EncodedCommand`; UAC recusado vira
`cancelled: true` e a ação sempre devolve `info` relida. A instalação continua sendo winget **no
clique** (o card instala e re-tenta quando o main responde `zerotier-missing`); o tutorial
PC/celular só mostra IPs e ID da rede vindos de `remote:status`.
**Regra de ouro: o main nunca confia no que chega por IPC, e o renderer também não confia
no main sem checagem.** Os handlers recebem os argumentos como `unknown` (ou validam de
imediato) e aplicam, conforme o canal:

- **Tipo + tamanho**: ex. `app:launch` — `appId` string ≤ 100, `command` string ≤ 4096,
  `cwd` string ≤ 1024; `shell:openPath` — string ≤ 1024; `app:stop`/`app:status`/`app:logs`
  exigem string.
- **Whitelists/enums**: `isAllowedExternalUrl` (apenas `https:`/`http:`/`mailto:`);
  categorias de app (`APP_CATEGORIES`), níveis de importância e origens de jogo.
- **Validadores dedicados**: `isValidId` / `isValidExePath` (`games.ts`); caminhos de ícone
  resolvidos com `resolveIconInsideGameIcons` — só aceita absoluto **dentro** de
  `%APPDATA%\kolnd-hub\game-icons`; `store.ts` normaliza tudo que entra/sai do disco
  (`normalizeAppConfigs`, `normalizeGames`, …).
- **Booleanos e objetos estritos**: `prefs:set` exige boolean; `hud:*` valida atalho,
  largura e escala.
- **Invariantes de fluxo**: durante desinstalação destrutiva, `app:shutdown`,
  `window:close`, o X da janela e tray "Sair" são travados (`isAnyUninstallInProgress`);
  `uninstall:hub` recusa reentrância (`uninstaller.isBusy()`).

No renderer, o reverse também vale: dados do main (status, listas, config) são tratados
como não confiáveis quanto ao formato — os normalizadores do `store.ts` existem justamente
para o caso de `config.json` corrompido/editado à mão.

## 4. Store + migrações

Configuração persistente via **electron-store** (`name: 'config'` → arquivo
`%APPDATA%\kolnd-hub\config.json`), com **schema ajv** declarado em `store.ts` e
**migrações versionadas** executadas pelo próprio electron-store
(`__internal__.migrations`, baseadas na versão do app).

Chaves do schema (`HubStoreSchema`):

| Chave                | Conteúdo                                                                   |
| -------------------- | -------------------------------------------------------------------------- |
| `apps`               | lista de `StoredAppConfig` (id, command, cwd, category, …)                 |
| `sections`           | tabelas personalizadas da página Ferramentas (`AppSection[]`, máx. 20)     |
| `startupImportance`  | `Record<string, 'critico' \| 'recomendado' \| 'opcional' \| 'inutil'>`     |
| `games`              | lista de `StoredGame` (Biblioteca; `origin` steam/epic/minecraft/custom)   |
| `launchKloudOnStart` | boolean, default `false`                                                   |
| `hud`                | atalho global (`string \| null`), visibilidade e tamanho da sobreposição   |
| `atalhos`            | `{ bigPicture, modoFoco }` (`string \| null`) — atalhos auxiliares         |
| `modoFoco`           | `{ ativo, sairNoFimDoJogo }` do modo foco                                  |
| `chatPrefs`          | `{ lastPath, adBlock, whatsapp }` do Chat (Go Live + WhatsApp Web)         |
| `bigPicture`         | `{ monitorId, hudButton, sounds }` do Big Picture (monitor, atalho do HUD) |
| `gameSuspension`     | `{ enabled, notifyOnEnter }` da suspensão durante o jogo (opt-in)          |
| `saudeHistory`       | série local de amostras de saúde (máx. 500 / 30 dias, sem dado pessoal)    |
| `saudeAlertas`       | `{ habilitado, estados }` do opt-in de alertas + dedupe por tipo/dia       |

Migrações lançadas (`migrations` em `store.ts`) — a mais recente é **`'1.15.0'`**:

- `1.0.0` — baseline (nada a fazer; defaults vêm do schema)
- `1.1.0` — normaliza `apps` (campos faltantes/`useShell`) e `startupImportance`
- `1.2.0` — garante a chave `games`
- `1.3.0` — garante o default de `launchKloudOnStart`
- `1.4.0` — garante `gamepad` (null se ausente/inválido) e `bigPicture` (`{ sounds: true }`)
- `1.5.0`/`1.6.0`/`1.7.0` — `benchmarkHistory` e `hud` (atalho/tamanho)
- `1.8.0`/`1.9.0` — `remoteAccess` (IP público e "Modo remoto")
- `1.10.0` — chaves do OpenOffice (recurso removido; hoje no-op)
- `1.11.0` — `usageLog` (registro de uso local)
- `1.12.0` — `ramAuto` (otimização automática de RAM)
- `1.13.0` — `sections` (tabelas personalizadas da página Ferramentas)
- `1.14.0` — remove `gamepad`/`bigPicture` (modo Big Picture removido)
- `1.15.0` — `whatsNewSeenVersion` (modal de novidades após atualizar)

A chave `chatPrefs` (última sala do Go Live + preferências do WhatsApp) entra
**só pelo default do schema** + `normalizeChatLastPath`/`normalizeWhatsAppPrefs`
na leitura/escrita — **sem migração**: o app está na versão 1.3.3 e o
electron-store ignora migrações acima da versão do projeto. O default de
`whatsapp` é `{ enabled: false, sound: true, muted: false }`; os setters
existentes preservam a chave ao gravar `lastPath`/`adBlock`.

A chave **`gameSuspension`** também entra só pelo default do schema
(`{ enabled: false, notifyOnEnter: false }`) + `normalizeGameSuspensionPrefs` na
leitura/escrita, **sem migração**. É preferência de comportamento (não de
energia/desligamento); o estado da sessão — suspenso, início, contadores de
trabalho evitado e última sessão — fica só em memória no main. Um `config.json`
editado à mão com lixo nessa chave continua abrindo e cai no default.

A chave **`bigPicture`** segue a mesma regra: `{ monitorId: string | null,
hudButton: 0–15 | null, sounds: boolean }`, default do schema + normalizador
(`normalizeBigPictureConfig`) na leitura **e** na escrita, **sem migração**. O
formato antigo (`{ sounds }`, das versões em que o Big Picture foi removido) é
aceito e completado com os defaults. Como `projectVersion` é `app.getVersion()`
= **1.3.3**, as migrações lançadas acima dela (`1.4.0`…`1.15.0`, incluindo a
`1.14.0`, que apagava as chaves antigas de `gamepad`/`bigPicture`) **não rodam**
nesta versão; criar uma `1.16.0` também não teria efeito. Numa versão futura em
que a `1.14.0` venha a rodar, a leitura cai no default do schema e a próxima
escrita recria a chave normalizada — o modo não depende de migração.

As chaves **`atalhos`** e **`modoFoco`** seguem exatamente o mesmo padrão:
default no schema + normalizadores (`normalizeShortcutPrefs`/
`normalizeFocusModeConfig`) na leitura **e** na escrita, **sem migração** no app
1.3.x. `null`/`''` em um atalho significa desativado (não é erro), e um valor
inválido no `config.json` vira `null` sem derrubar a leitura. O `hud.shortcut`
passou a aceitar `null` (desativado) mantendo `additionalProperties: false` e
sem campos novos no objeto `hud`. O modo foco persiste `ativo` e
`sairNoFimDoJogo` (default ligado) e sobrevive ao reinício.

As chaves **`saudeHistory`** e **`saudeAlertas`** (tendência e alertas de
saúde) também entram **só pelo default do schema + normalizador — sem
migração**: `saudeHistory` é `[]` e `saudeAlertas` é
`{ habilitado: false, estados: {} }`. O schema é de propósito frouxo (sem
`items`/`properties` internas) para um `config.json` editado à mão nunca
invalidar a criação do arquivo; `normalizeSaudeHistory`/`normalizeSaudeAlertas`
descartam o que for inválido, aplicam o cap de 500 amostras/30 dias e só
persistem métricas agregadas — nunca nome de PC/usuário, serial, nome de disco,
rótulo de volume, IP ou MAC. O IPC expõe `saude-tendencia:get-history`,
`saude-tendencia:clear-history`, `saude-tendencia:get-alertas` e
`saude-tendencia:set-alertas` (exatamente um booleano); o clique da notificação
usa o evento `saude:open` com a seção (`visao`/`discos`).

Regras para quem mexer no store:

1. **Nunca editar uma migração já lançada.** Adicione uma nova com chave maior que
   `'1.14.0'` — clientes antigos aplicam as migrações pendentes em ordem na primeira
   abertura da versão nova.
2. Toda chave nova entra no schema **e** na migração que a introduz (com default seguro).
3. Toda leitura passa pelos `normalize*` — entrada inválida nunca derruba a leitura;
   cai no default (`store.ts` inteira segue esse padrão).
4. Se o store falhar na construção (arquivo corrompido/sem permissão), `createStore()`
   retorna `null`: GETs devolvem "vazio", SETs reportam erro e o renderer cai no
   `localStorage` — o app nunca quebra por causa do store.
5. Migração do legado `localStorage` → store acontece via IPC `config:migrate`
   (renderer envia o que tinha; main normaliza e grava; chaves antigas viram `.bak`).

## 4.1 Registro de uso local

O Hub grava eventos reais de uso em **JSONL local**, um arquivo por dia:
`%APPDATA%\kolnd-hub\logs\usage-AAAA-MM-DD.jsonl` (data local). A lista de
eventos é fechada: `session-start`/`session-end` (com a duração da sessão),
`page-view`, `app-launch`/`app-stop`, `game-launch` e `action`
(exportar/importar configuração).

- **Privacidade:** só ids, nomes exibidos, página e duração. Nunca linha de
  comando, caminho de executável, IP, URL, token ou título de janela. Nada sai
  da máquina — o registro não entra no `diagnostic:export`.
- **Preferências:** chave `usageLog` (`{ enabled, retentionDays }`, retenção
  ∈ `{7, 30, 90}`, padrão 30) no electron-store, migração `1.11.0`. Desligado =
  nenhum evento novo é gravado.
- **Retenção:** a poda roda na troca de dia e apaga somente arquivos
  `usage-YYYY-MM-DD.jsonl`; `kolnd-hub.log*` nunca é tocado. Acima de 2 MB no
  arquivo do dia, o dia para de anexar (um aviso no log).
- **Escrita best-effort** (`src/main/usageLog.ts`): falha de disco nunca lança
  nem derruba o app.
- **IPC** `usage:read|summary|export|clear|page-view` valida tudo; exportar
  JSON/CSV usa o diálogo nativo e limpar apaga só os arquivos do registro.
- **UI:** Configurações → Registro de uso (ver/filtrar/exportar/limpar).

## 5. First-run

Detecção (`firstRun.ts`): a ausência do flag `%APPDATA%\kolnd-hub\first-run-complete.flag`
define "primeira execução" (`isFirstRun()`). O flag é gravado com `writeFileSync(flag, '1')`
por `markFirstRunComplete()` — único uso aceito de escrita direta fora do store.

Com o flag ausente, a janela abre em modo first-run (`createWindow(true)`, query
`?first-run=1`) e o renderer mostra a tela de instalação (`FirstRunInstall.tsx`).
As etapas (`firstRunInstaller.ts`, em ordem, todas canceladas/logadas via eventos
`firstRun:progress` / `firstRun:log` / `firstRun:complete`):

```
check ─► python ─► kloud-games ─► programs ─► finalize
verificar   winget      MSI embutido   Kloud Games     marca o
python/pip  --silent    via UAC        e Absolem       flag e pronto
```

1. **check** — `dependencyChecker.ts` verifica Python e pip (spawnSync `--version`).
2. **python** — `silentInstaller.ts` instala via `winget` (`--silent
--accept-package-agreements`), apenas se faltar.
3. **kloud-games** — o MSI embutido (`resources/programs/kloud-games/KLOUD_GAMES.msi`)
   é instalado com `msiexec /i … /quiet /norestart`, elevado com
   `Start-Process -Verb RunAs`. **Falha aqui não bloqueia o Hub** — o MSI segue
   disponível para instalação manual.
4. **programs** — `programsDeployer.ts` verifica/implanta o Kloud Games e o
   Absolem (build Electron em `resources/programs/Absolem`).
5. **finalize** — grava o flag (`markFirstRunComplete`).

Em execuções seguintes, `isFirstRun()` retorna `false` e o app vai direto para o dashboard.

## 6. Tray e desinstalação

**Tray** (`createTray` em `index.ts`): ícone em `resources/tray-icon.png`, tooltip
"Kolnd Hub", menu **Abrir Kolnd Hub** (show/focus; recria a janela se ela não existir) e
**Sair** (`markQuitting` + `killAll` + `quit`; inerte durante desinstalação). Fechar a
janela pelo X/Alt+F4 **oculta para a bandeja** (sem diálogo, ver §2) — o
`window-all-closed` não encerra o processo.

**Desinstalação** — dois fluxos, ambos em Configurações → "Zona de perigo", ambos exigem
confirmação digitada (`KLOUD_GAMES` / `Kolnd Hub`, case-insensitive):

1. **Kloud Games** — o MSI é per-machine: `msiexec /x {ProductCode} /qn /norestart` via
   PowerShell elevado (`-Verb RunAs`). O Hub encerra o `KLOUD_GAMES.exe` antes (duas
   tentativas); se não conseguir, o MSI não é chamado. Remove programa, serviço
   `KLOUD_GAMESsvc`, regras de firewall, PATH e atalhos. No **mesmo processo elevado**,
   remove a pasta `config\` criada em runtime dentro de `C:\Program Files\KLOUD_GAMES`
   (o MSI não a conhece) e, no cleanup, as pastas por usuário
   `%LOCALAPPDATA%\LizardByte\KLOUD_GAMES` e `%ProgramData%\KLOUD_GAMES`; o laudo
   (`uninstallVerify.ts`) confere `configGone`.
2. **Kolnd Hub** (só no app empacotado, com desinstalador NSIS presente) — sequência em
   `runHubUninstallSteps` (`uninstall/hub.ts`; re-exportado pelo barrel `uninstaller.ts`):
   1. resolve o desinstalador NSIS (se não achar, nada é apagado e o erro aparece na hora);
   2. roda o fluxo do Kloud Games (UAC) — se falhar/UAC negado, pausa:
      "Desinstalar só o Hub?" ou "Cancelar";
   3. dispara o desinstalador NSIS **desanexado** e o Hub se encerra
      (`killAll` + `destroy` + `app.quit`). Se o spawn falhar, nada é apagado e o erro
      aparece com a instrução de desinstalar pelo Windows;
   4. **wipe opcional** (irreversível, só se escolhido), depois do spawn confirmado:
      encerra os programas abertos pelo Hub (o IPC injeta `processManager.killAll`) e
      apaga `%APPDATA%\kolnd-hub` e `%APPDATA%\absolem` item a item, tolerando falhas
      individuais (listadas no final). `%APPDATA%\absolem` é o `userData` do Absolem
      (config, memória SQLite, chave cifrada, logs e Crashpad) — `uninstall/appConfigs.ts`
      é o único dono desses caminhos, com trava de `basename`.

O NSIS está configurado com `deleteAppDataOnUninstall: false`
(`electron-builder.yml`) — o desinstalador do Windows **não** apaga `%APPDATA%\kolnd-hub`
nem `%APPDATA%\absolem` (config, flag de first-run e logs sobrevivem por padrão), mas
**sempre remove o diretório de instalação inteiro** (`%LOCALAPPDATA%\Programs\Kolnd Hub`), incluindo
`resources\programs\Absolem\`. Durante qualquer desinstalação destrutiva, o tray, o X da
janela e o `app:shutdown` ficam travados (`lockMainWindowForUninstall` /
`isAnyUninstallInProgress`).

## 7. Segurança

- **Isolamento**: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`;
  preload expõe só `window.api` tipado (`src/preload/index.d.ts`).
- **CSP** no `index.html`: `default-src 'self'; script-src 'self'; object-src 'none';
base-uri 'none'; form-action 'none'` (estilos/imagens permitem `'unsafe-inline'`/`data:`).
- **Prontidão para streaming**: o alvo manual (IPv4) vive só no estado do modal; o IPC
  devolve apenas o agregado de rede (sem o IP) e o log registra no máximo a contagem de
  itens. UDP 47998–48002 permanece sempre `nao_verificado` — nenhum código tenta conectar
  UDP nem promete porta aberta; o encoder é inferência pelo fabricante, não capacidade medida.
- **Navegação**: `will-navigate` bloqueado (dev: só origem do dev server);
  `window.open` sempre negado, abrindo no navegador só `https:`/`http:`/`mailto:`.
- **`<webview>` do Chat (Go Live + WhatsApp Web)**: `webviewTag: true` **só** na janela principal. O
  handler `will-attach-webview` valida o `src` pela allowlist (`chatGuestKindForUrl`, que usa
  `isChatUrl`/`isWhatsAppUrl`: https no host exato), apaga o `preload` e força
  `nodeIntegration: false`, `contextIsolation: true`,
  `sandbox: true`, `webviewTag: false` e `nodeIntegrationInSubFrames: false` no guest;
  a partição é forçada conforme o kind (`persist:golive` ou `persist:whatsapp`) — o
  renderer nunca escolhe a sessão. O elemento tem `allowpopups` (sem ele o
  Chromium descarta `window.open`/`target="_blank"` antes do handler) e, em cada guest
  (`did-attach-webview`, classificado pela instância de `Session`), o
  `setWindowOpenHandler` **nega toda janela** (`action: 'deny'`)
  e decide o destino com `resolveChatPopup`/`resolveWhatsAppPopup`: popup para o site ou
  hosts de login/OAuth navega o próprio guest (`guest.loadURL`), `http:`/`https:`/`mailto:`
  de outro host abre no navegador padrão via `isAllowedExternalUrl`, e esquema perigoso,
  URL vazia ou `about:blank` é bloqueado com log — nenhum popup é criado no Hub.
  `will-navigate`/`will-redirect` só permitem `golive.nemtudo.me` e os hosts do login
  (`apigolive.nemtudo.me` e `discord.com`), para o OAuth do Discord concluir dentro do
  próprio webview; link simples para outro host também abre no navegador. No guest do
  WhatsApp, `classifyWhatsAppNavigation` permite só `web.whatsapp.com`, manda o resto
  http/https/mailto para o navegador e bloqueia o resto. URLs nos logs do
  Chat passam por `redactChatUrl` (esquema + host + path, sem query/hash, que podem conter
  convite/token). Depois da primeira visita o Chat
  continua montado (escondido) ao trocar de aba, com os guests vivos; o WhatsApp é lazy
  até a primeira ativação e pode ser desmontado no menu sem apagar a partição.
  O main também registra `render-process-gone` (motivo/código), `unresponsive` e
  `responsive` do guest no logger — sem URL, título ou conteúdo da página. Para a tela
  cheia HTML, o main acompanha `enter-html-full-screen`/`leave-html-full-screen` do guest
  e, somente enquanto o fullscreen está ativo, intercepta `before-input-event` com
  `Escape`: previne o keydown, executa `document.exitFullscreen()` (com catch) no guest e
  chama `window.setFullScreen(false)`. Fora do fullscreen, Esc e os demais atalhos não são
  tocados.
  Na sessão da partição, `media`/`display-capture`/`fullscreen`/
  `clipboard-sanitized-write`/`notifications` são concedidos **apenas** à origem exata
  do site (`isChatPermissionAllowed` + `isChatUrl`; o resto é negado e logado). O
  login/OAuth e outros hosts nunca recebem notificações; o usuário ainda pode negar no
  próprio site. Para o WhatsApp, `isWhatsAppPermissionAllowed` concede só
  `media`/`fullscreen`/`clipboard-sanitized-write`/`notifications` na origem exata
  `https://web.whatsapp.com` — sem `display-capture`. O título usado para contar não lidas é lido localmente e só o par
  contagem/indicador sai do main — título e conteúdo de notificação não vão para o
  Hub nem para os logs. O compartilhamento de tela abre um seletor próprio: o main valida a origem,
  lista `screen`/`window` com miniaturas 320×180 (máximo de 50), guarda o `callback`
  pendente com timeout de 30 s e só aceita `chat:respond-display-request` da janela
  principal com `sourceId` da lista capturada no pedido atual. Cancelar/sem resposta chama
  `callback({})`; o áudio `loopback` é opcional (Windows) e cai para vídeo sem áudio se
  falhar. Nomes/títulos de janela nunca vão para o log — só contagem/tipo. Downloads do
  Chat nunca são automáticos: no `will-download`, o main pausa o `DownloadItem`, valida
  `item.getURL()` com `isAllowedExternalUrl` + esquema http/https (`blob:`/`data:`/`file:`
  cancelam), sanitiza o nome com `sanitizeChatDownloadName` (último segmento, sem
  caracteres de controle/proibidos, sem nomes reservados do Windows e limitado a 120
  caracteres) e recusa acima de 200 MB. Só então mostra `dialog.showMessageBox` na janela
  principal (**Salvar…** como padrão, **Cancelar** como escape), abre
  `dialog.showSaveDialog` com o nome sanitizado e, se o usuário confirmar, chama
  `item.setSavePath` **apenas** com o caminho retornado pelo diálogo e `item.resume()`.
  Cancelar, fechar a janela, falha ou o timeout de 2 min cancelam o item, sem gravar.
  Ao concluir, uma mensagem **“Arquivo salvo”** confirma sem abrir o arquivo
  (`shell.openPath` não é usado); erro/interrupção mostram uma mensagem clara. Logs
  carregam só nome sanitizado e tamanho — nunca URL ou caminho completo. No WhatsApp,
  `validateWhatsAppDownload` aceita `blob:` só da origem exata do site e o log não leva
  o nome do arquivo (só tamanho/resultado). A
  limpeza de sessão do Chat (`chat:clear-session`) só é aceita da janela
  principal e chama `clearStorageData()`/`clearCache()` **apenas** em
  `session.fromPartition('persist:golive')`; cookies das demais sessões do Hub
  (inclusive `persist:whatsapp`) ficam intactos. O guest não
  recebe `window.api`. A confirmação de
  Recarregar/Início/Voltar é só UI do renderer: não altera permissões, popups,
  display media, downloads nem as guardas do `<webview>`, e não usa `confirm()`
  do navegador. O menu de contexto (`context-menu` em `did-attach-webview`)
  também só monta ações seguras e executa no main: copiar/colar/selecionar,
  copiar link (`clipboard.writeText`, http/https/mailto válido e ≤ 4 KB) e abrir
  link no navegador apenas quando a classificação é `external` — link do
  site/login nunca sai para o navegador externo. Sugestões de ortografia usam
  `replaceMisspelling` e o dicionário da sessão; nenhuma ação interpreta
  JavaScript, comando ou caminho vindo de `params`. A sessão usa ortografia
  `pt-BR` quando o dicionário já vem com o Electron (sem download em runtime), e
  "Inspecionar elemento" só existe em build não empacotado com log `debug`. O
  E2E cobre o modelo e o wiring (evento → template → ações e idioma da sessão);
  o menu nativo e o sublinhado visual da ortografia são validação manual.
  O contrato de segurança completo, a matriz de testes e o checklist manual do
  Chat estão em [`chat.md`](chat.md).
- **Controle local Hub ↔ Absolem (task v1.4.5/03)**: o Hub abre um named pipe
  `\\.\pipe\kolnd-hub-control-<sessão>` e injeta pipe + token de 32 bytes apenas no
  processo filho do Absolem; o Absolem abre `\\.\pipe\absolem-control-<sessão>` para o
  canal reverso de configurações. Handshake com token em tempo constante, uma conexão
  autenticada por vez, JSON por linha com teto de 64 KB, timeout por ação e rate limit
  das destrutivas. O catálogo é fechado e não inclui Chat, desinstalação, shell nem
  caminho arbitrário (`chat` é recusado no main e no renderer). O token rotaciona no
  launch quando o Absolem não está rodando e nunca vai para o log. `settings.get`
  devolve só a allowlist (tema, voz, permissões, memória, ui, rotinas); a chave Gemini
  é write-only via `safeStorage` e nunca retorna. Sem env, cliente e servidor ficam
  desligados e a ferramenta reporta “indisponível”.
- **Single instance**: segunda instância nunca toca no disco nem no IPC.
- **Crash reporting local** (`crashReporting.ts`, primeiro import do main):
  `crashReporter.start({ uploadToServer: false, submitURL: '', compress: true })` — nada
  sai da máquina; minidumps ficam em **`%APPDATA%\kolnd-hub\Crashpad`**. Exceção não
  capturada no main: loga `[CRASH]` e encerra com código 1; rejeição não tratada: loga e
  continua; `render-process-gone`/`child-process-gone` são logados.
- **Logger** (`logger.ts`): arquivo `%APPDATA%\kolnd-hub\logs\kolnd-hub.log`, rotação por
  tamanho (5 MB, mantém 2 antigos), nível mínimo `info` (debug só com
  `KOLND_HUB_LOG_LEVEL=debug`), **redação** de comandos e segredos em `info+`
  (`command=`/`argv=`/`password=`/`token=`… → `[redigido]`). Falha de disco nunca derruba
  o app. Use `logger.*` no main — não `console.*`.
- **Diagnóstico** (`diagnostic.ts`, IPC `diagnostic:export`): relatório em texto pt-BR
  copiado para a área de transferência — versões, contagens do store, últimas 200 linhas
  de log; **nunca** comandos, cwd, URLs, nomes de jogos nem segredos (tudo passa por
  `redactSecrets`). Nada é enviado a lugar nenhum.
- **Relatório de hardware** (`hardwareReport.ts`, IPC `hardware-report:export`): TXT/JSON
  gravado **só** no caminho devolvido pelo `dialog.showSaveDialog` (`fs/promises.writeFile`);
  aceita apenas `'txt' | 'json'` e nunca um caminho vindo do renderer. Monta uma whitelist
  (specs, GPU/VRAM/driver, RAM, placa-mãe, discos sem serial, benchmark com perfis/GPU,
  último resultado do DISM/SFC, versão/data) e aplica `redactSecrets` + `redactPersonalData`
  no texto final. Sem upload, clipboard, UAC ou consulta PowerShell nova; BIOS e contadores
  SMART indisponíveis são declarados como tal.
- **Processos filhos**: `app:launch` roda por padrão via **shell (cmd.exe)** —
  `shell: true` é o default intencional (preserva aspas/argumentos); `shell: false`
  separa argv e executa sem interpretação. `execFileSync` no main (ex.: as mutações de
  inicialização em `startupManager.ts`) bloqueia o event loop — evite em código novo.
- **Listagem de processos do sistema** (`startupManager.ts`): um único `powershell.exe`
  persistente por sessão (stdin/stdout com prefixo `KOLND-RESULT`, 1 consulta em voo,
  timeout de 15 s com kill/respawn, morre quando o stdin fecha) roda
  `Get-CimInstance Win32_Process` — com anti-cheat ativo o antigo `Get-Process … Path`
  levava ~5 s abrindo handle em cada processo. `listRunningProcesses()` é assíncrona,
  tem cache de 5 s e **nenhum spawn periódico**. `listStartupItems()` é assíncrona
  (2 `execFile` em paralelo) e não segura a tela de loading.
- **Agendador único de processos** (`processWatch.ts`): o main é o dono do ritmo das
  consultas de WMI. O renderer assina `process-watch:start` (`{ id, intervalMs }`,
  4–120 s) e recebe o resultado por `process-watch:update` com o mesmo formato de
  `system:running-processes`; `process-watch:stop` remove o consumidor. Existe **um**
  timer, no menor intervalo ativo, com uma consulta em voo (tick concorrente é
  ignorado) e sem timer quando não há consumidor. O Dashboard assina com 15 s visível /
  60 s na bandeja; Biblioteca com 10 s. Os dois caminhos dividem o cache
  de 5 s, então o custo real é uma consulta por ciclo, não uma por consumidor.
  `stopProcessWatch()` no `will-quit` encerra o timer.
- **Suspensão de tarefas durante o jogo** (`gameSuspension.ts`): consome o **mesmo
  snapshot** do `processWatch` (assinatura `subscribe`/`subscribeErrors` no main,
  **sem segundo timer**) e decide por borda se há jogo da Biblioteca aberto. O
  casamento é a função pura `buildRunningGamesMap` (`games/running.ts`), a mesma
  usada por `runningGamesMap`. Com a preferência ligada, o main registra um
  consumidor próprio de 30 s (janela oculta 60 s → 30 s; visível continua 15 s);
  desligada, não registra e nem calcula o mapa. Durante a suspensão **continuam**
  FPS/PresentMon, HUD, hwmon/sensores e tempo de jogo (flush nas transições);
  pausam a limpeza automática de RAM e a coleta de saúde, e a verificação
  automática de atualização é adiada. O gate único é **`isGameSuspended()`**: o
  amostrador de histórico de saúde (feature 4, ainda não implementado) **deve**
  consultá-lo antes de coletar/notificar e, ao retomar, fazer uma amostra
  imediata. `isAnyUninstallInProgress()` bloqueia a entrada e encerra uma
  suspensão ativa; nenhum passo do fluxo de desinstalação é tocado e nenhum
  trabalho em andamento é abortado.
- **Shell externo**: `shell:openExternal` com allowlist de esquemas; `shell:openPath`
  com caminho validado (≤1024, `resolvePath` para `%VAR%`/relativos).
- **Artefato elevado**: nunca em diretório gravável pelo usuário. O agente de sensores
  (`KolndHubSensorsAgent`) copia para `%ProgramData%\Kolnd Hub\sensors\agent` o helper do
  PawnIO e o script persistente (ACL: Usuários só `RX`, sem herança) e confere o **SHA-256**
  de cada cópia antes de rodar; a elevação vai por `-EncodedCommand` — nada de `.ps1` em
  `%APPDATA%` esperando o UAC.

## 8. Sensores elevados

- **Monitor sem privilégio (`src/main/hwmon/`)**: o polling compartilhado (aba Monitor e HUD)
  faz as consultas caras (CIM dinâmico/estático e NVML) em **um** `powershell.exe` persistente
  por sessão (`collector.ts`), criado na primeira coleta. A `CimSession` é aberta uma vez, o
  assembly C#/`nvml.dll` é carregado uma vez e os jobs `cim-dynamic`, `static` e `nvml` respondem
  por linha (`KOLND-HWM <id> <json>`), com 1 request em voo e timeout de 2 s (8 s nas primeiras
  respostas, que incluem sessão/`Add-Type`). O `nvidia-smi` continua sendo a fonte de
  uso/temperatura/energia da GPU. O corpo CIM é o mesmo nos dois caminhos (`cimScripts.ts`); após
  2 falhas seguidas o main desiste do helper e volta ao processo por tick até o fim da sessão.
  `stopHwCollector()` no `will-quit` fecha o stdin, agenda o kill de segurança (1 s) e não deixa
  órfãos. `nvml.ts` mantém `readNvmlFanDirect` como fallback e `nativeSensors.ts` mantém o caminho
  `runFile` quando o coletor está desativado.
- **Cadência por consumidor e pausa automática**: o polling é um só, com refcount separado por
  tipo (`monitor` via `hwmon:start`/`hwmon:stop`, `hud` via visibilidade da sobreposição). Com a
  aba Monitor montada vale o intervalo escolhido (100–2000 ms); com só o HUD ativo o timer usa
  `max(intervalo, HUD_PUSH_MIN_INTERVAL_MS = 1000)` e o push `hud:update` é limitado a 1 Hz
  (`src/shared/hwmon.ts`). `hwmon:update` só é enviado à janela principal quando há consumidor
  `monitor`. O timer para — sem zerar o refcount — quando a janela está na bandeja sem HUD, a tela
  bloqueia (`lock-screen`) ou o PC suspende (`suspend`), e volta em `show`/`unlock-screen`/`resume`
  com uma coleta imediata antes do reagendamento. `hwmon:snapshot` (leitura avulsa) continua
  funcionando independentemente da suspensão.
- **Agente único**: a tarefa `KolndHubSensorsAgent` (logon, `HIGHEST`) roda um PowerShell
  persistente que abre o PawnIO uma vez e publica `%ProgramData%\Kolnd Hub\sensors\latest.json`
  a 1 Hz. O main só lê o arquivo (sem privilégio); amostra com mais de 3 s é stale. O script
  e a DLL vivem em `...\sensors\agent` com ACL explícita e só são copiados após o SHA-256.
  Os watts do RAPL usam o `timestamp` da amostra (não o instante da leitura): como o sink
  grava a 1 Hz e o monitor lê a 2 Hz, a mesma amostra lida duas vezes devolve a média
  vigente e não desloca a referência do delta seguinte.
- **Vcore**: os SMN do SVI2 entram no mesmo lote (`0x59800`, `0x5A008`, `0x5A00C`,
  `0x5A010`). `cpuVoltage.ts` escolhe o plano 0 pelo modelo (`+0xC` legado, `+0x10` em
  Zen 2–5) e decodifica `1,550 − 0,00625 × VID`; no Intel usa `IA32_PERF_STATUS`. Leitura
  fora de 0,3–1,8 V vira `null` (nunca estimativa). O HUD publica em `hud-cpu-voltage` e o
  Monitor em `hw-cpu-voltage`.
- **FPS do app em foco (PresentMon embarcado)**: a faixa de FPS do HUD usa o
  PresentMon 2.6.0 x64 (MIT), embutido em `resources/fps` e estagiado em
  `%ProgramData%\Kolnd Hub\capture` (ACL antes da cópia + SHA-256 do destino). A
  tarefa `KolndHubFpsCapture` (logon, `HIGHEST`) roda um supervisor PowerShell +
  tap C# **sem ETW próprio**: lê o stdout do PresentMon
  (`--v1_metrics --output_stdout`, sessão `KolndHubFpsCapture`) e grava
  `latest.json` atômico a 1 Hz. O main escreve `%APPDATA%\kolnd-hub\fps\heartbeat`
  a cada 2 s; sem heartbeat a tarefa fica idle e, ao matar o PresentMon, o tap
  para a sessão com `logman stop` — processo e sessão saem em ~5 s. O alvo é só o
  app em primeiro plano (`self-focus` para o Hub, `foreground-ignored` para
  Explorer/shell); sink com mais de 3 s vira `unavailable` e nunca repete o
  último número. Antes de capturar, o script para a sessão legada
  `KolndHubFps` — órfã, ela causou 381 mil eventos ETW perdidos na T0.
- **Limpeza legada × captura nova**: a limpeza do agente de sensores continua
  restrita a `%ProgramData%\Kolnd Hub\fps` (tarefa `KolndHubFpsAgent`,
  `KolndFpsEtw.exe` e diretório antigo). `...\capture` é o diretório NOVO da
  captura e não é tratado como sobra; um teste de regressão trava isso.

## 9. Mapa de arquivos

| Assunto                                 | Arquivo                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bootstrap / janela / tray / IPC inline  | `kolnd-hub/src/main/index.ts`                                                                                                                                                                                                                                                                                                      |
| Crash reporting                         | `kolnd-hub/src/main/crashReporting.ts`                                                                                                                                                                                                                                                                                             |
| Store + migrações                       | `kolnd-hub/src/main/store.ts`                                                                                                                                                                                                                                                                                                      |
| Logger                                  | `kolnd-hub/src/main/logger.ts`                                                                                                                                                                                                                                                                                                     |
| First-run (flag/fluxo)                  | `kolnd-hub/src/main/firstRun.ts`, `firstRunInstaller.ts`                                                                                                                                                                                                                                                                           |
| Dependências (python/pip)               | `kolnd-hub/src/main/dependencyChecker.ts`                                                                                                                                                                                                                                                                                          |
| Instalação silenciosa                   | `kolnd-hub/src/main/silentInstaller.ts`                                                                                                                                                                                                                                                                                            |
| Implantação de programas                | `kolnd-hub/src/main/programsDeployer.ts`                                                                                                                                                                                                                                                                                           |
| Gerenciamento de processos              | `kolnd-hub/src/main/processManager.ts`, `processKiller.ts`, `commandLine.ts`                                                                                                                                                                                                                                                       |
| Jogos / Steam, Epic e Minecraft         | `kolnd-hub/src/main/games.ts`, `steamScanner.ts`, `epicScanner.ts`, `minecraftScanner.ts`, `gameImport.ts`                                                                                                                                                                                                                         |
| Kloud Games (estado + abertura elevada) | `kolnd-hub/src/main/kloudGames.ts`                                                                                                                                                                                                                                                                                                 |
| Startup do PC                           | `kolnd-hub/src/main/startupManager.ts`                                                                                                                                                                                                                                                                                             |
| Desinstalação                           | `kolnd-hub/src/main/uninstaller.ts` (barrel), `uninstall/shared.ts`, `uninstall/kloud.ts`, `uninstall/hub.ts`, `uninstall/appConfigs.ts`, `uninstallDetection.ts`, `uninstallVerify.ts`                                                                                                                                            |
| Diagnóstico                             | `kolnd-hub/src/main/diagnostic.ts`                                                                                                                                                                                                                                                                                                 |
| Vídeo e energia (tela + desligamento)   | `kolnd-hub/src/main/displaySettings.ts`, `powerSchedule.ts`, `src/shared/display.ts`, `src/shared/power.ts`                                                                                                                                                                                                                        |
| Sensores avançados (PawnIO + agente)    | `kolnd-hub/src/main/hwmon/` (`agent.ts`, `driver.ts`, `cpuVoltage.ts`, `cpuPower.ts`)                                                                                                                                                                                                                                              |
| FPS do app em foco (PresentMon)         | `kolnd-hub/src/main/fps/` (`engine.ts`, `agent.ts`, `paths.ts`, `reader.ts`, `target.ts`, `aggregate.ts`, `index.ts`), `src/shared/fps.ts`, `resources/fps/`                                                                                                                                                                       |
| Monitor sem privilégio (CIM/NVML)       | `kolnd-hub/src/main/hwmon/` (`collector.ts`, `cimScripts.ts`, `nativeSensors.ts`, `nvml.ts`, `index.ts`)                                                                                                                                                                                                                           |
| Preload (`window.api`)                  | `kolnd-hub/src/preload/index.ts` (+ `index.d.ts`)                                                                                                                                                                                                                                                                                  |
| Chat (Go Live embutido)                 | `kolnd-hub/src/main/chat.ts`, `kolnd-hub/src/shared/chat.ts`, `kolnd-hub/src/renderer/src/components/Chat.tsx`                                                                                                                                                                                                                     |
| Big Picture (tela cheia + carrossel)    | `kolnd-hub/src/shared/bigPicture.ts`, `kolnd-hub/src/main/bigPicture.ts`, `kolnd-hub/src/renderer/src/components/bigPicture/`, `.../hooks/useGamepad.ts`, `useGamepadButtonCapture.ts`, `useBigPictureLibrary.ts`, `.../lib/gamepad/`, `lib/bigPicture.ts`, `lib/bigPictureControls.ts`, `lib/bigPictureSettings.ts`, `lib/sfx.ts` |
| Legado de migração (Big Picture)        | `kolnd-hub/src/main/legacyGamepadConfig.ts` (usado só pelas migrações 1.4.0/1.14.0)                                                                                                                                                                                                                                                |
| Fallback de config                      | `kolnd-hub/src/renderer/src/lib/hubConfig.ts`                                                                                                                                                                                                                                                                                      |
| Build                                   | `kolnd-hub/electron.vite.config.ts`, `electron-builder.yml`                                                                                                                                                                                                                                                                        |
| Testes                                  | `kolnd-hub/vitest.config.ts` (co-localizados, `src/**/*.test.ts(x)`)                                                                                                                                                                                                                                                               |

Documentos relacionados: [`kolnd-hub/README.md`](../kolnd-hub/README.md) (comandos,
qualidade/CI, primeira execução, desinstalação), [`kolnd-hub/AGENTS.md`](../kolnd-hub/AGENTS.md)
(regras para agentes), [`RELEASE.md`](RELEASE.md) (release) e `../kloud-games/AGENTS.md`
(outro componente do monorepo).
