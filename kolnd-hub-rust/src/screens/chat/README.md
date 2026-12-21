# Tela Chat / WebView2 (Task 17) + Mídia (Task 18) + Não lidas (Task 19) + Erros/Recarga (Task 20) + Acessibilidade (Task 21) + Toggles de serviço (Go Live/WhatsApp)

Tela do novo Hub em vanilla ESM sem dependências (mesma decisão das Tasks
08–16), consumindo os tokens do tema. O backend Rust fica em
`src-tauri/src/chat/` (`origin.rs`, `webview.rs`, `media.rs`, `sources.rs`,
`unread.rs`, `prefs.rs`, `adblock.rs`, `errors.rs`, `load.rs`) e
`src-tauri/src/ipc/{chat,chat_media,chat_prefs,chat_errors}.rs`.

## Arquivos

| Arquivo                      | Conteúdo                                                       |
| ---------------------------- | -------------------------------------------------------------- |
| `chatScreen.mjs`             | Helpers puros + `createChatScreen` (controlador da tela)       |
| `chatScreen.css`             | Estilos com tokens da Task 08                                  |
| `chatScreen.test.mjs`        | Testes de lógica pura (`node --test`, sem DOM)                 |
| `chatScreen-preview.html`    | Smoke manual com `invoke` mockado (sem Tauri/WebView2 real)    |
| `chatMedia.mjs`              | Controles de mídia + integração do seletor de fontes           |
| `chatMedia.css`              | Estilos dos controles de mídia                                 |
| `chatMedia.test.mjs`         | Testes de lógica pura da mídia (`node --test`)                 |
| `chatMedia-preview.html`     | Smoke manual dos controles/seletor com `invoke` mockado        |
| `shareSourceModal.mjs`       | Modal seletor de fontes (Telas × Janelas) reutilizando Modal   |
| `shareSourceModal.css`       | Estilos do seletor de fontes                                   |
| `shareSourceModal.test.mjs`  | Testes de lógica pura do seletor (`node --test`)               |
| `chatNotifications.mjs`      | Não lidas, badge, som local e `lastPath` (Task 19)             |
| `chatNotifications.test.mjs` | Testes de lógica pura de não lidas/badge/som/`lastPath`        |
| `chatErrors.mjs`             | Erro de carga, painel de erro, ações e faixa offline (Task 20) |
| `chatErrors.test.mjs`        | Testes de lógica pura de erro/ações/offline (Task 20)          |
| `chatAccessibility.test.mjs` | Testes de lógica pura de acessibilidade do Chat (Task 21)      |
| `ACCESSIBILITY.md`           | Auditoria, roteiro NVDA/teclado e limitações (Task 21)         |
| `README.md`                  | Este documento                                                 |

Dependência de estilo: `../../styles/index.css` antes de `chatScreen.css`.

## Uso

```js
import { createChatScreen } from './screens/chat/chatScreen.mjs'

const chat = createChatScreen({
  doc: document,
  win: window,
  container: document.getElementById('chat-root'),
  // invoke é opcional: sem ele, tenta `window.__TAURI__.core.invoke` ou
  // `window.__TAURI_INTERNALS__.invoke` (Tauri 2)
  invoke: (command, args) => window.__TAURI__.core.invoke(command, args),
  initialTab: 'golive', // 'golive' | 'whatsapp' | 'persist:golive' | 'persist:whatsapp'
  onError: (message) => {}
})

await chat.start() // monta abas/painéis e cria o WebView da aba inicial
await chat.activateTab('whatsapp') // esconde o Go Live (sem destruir) e mostra o WhatsApp
await chat.syncBounds() // reaplica a geometria da aba ativa (resize/scroll)
await chat.setServiceEnabled('whatsapp', false) // desliga o serviço (não cria WebView)
await chat.isServiceEnabled('golive') // true/false
await chat.isInspectAllowed() // política de debug do backend
await chat.openDevtools('golive') // só funciona em build debug com log=debug
chat.getActiveTab() // { id, partition, label, origin, webviewLabel }
chat.getServices() // { golive: true, whatsapp: true }
chat.getState() // { activeTabId, created, services, lastBounds, status, destroyed }
chat.getElement() // <section class="kolnd-chat-screen">
chat.destroy() // esconde os guests e remove listeners/DOM (sessão persiste)
```

## Sessões isoladas e allowlist

- Partições: `persist:golive` (Go Live) e `persist:whatsapp` (WhatsApp Web).
  Cada uma vira um WebView2 filho da janela principal em
  `%LOCALAPPDATA%\com.kolnd.hub\webview2\<golive|whatsapp>` (`data_directory`
  próprio). Cookies, localStorage, IndexedDB e cache não se misturam; o
  renderer nunca escolhe pasta de sessão nem URL.
- Origem permitida DENTRO do guest: somente `https://golive.nemtudo.me` para a
  partição `persist:golive` e `https://web.whatsapp.com` para
  `persist:whatsapp` (host exato, sem subdomínio, sem porta alternativa, sem
  credenciais). Nenhum host de login/OAuth é permitido dentro do WebView.
- Popups (`window.open`/`target="_blank"`): o equivalente ao
  `setWindowOpenHandler` retorna `Deny` sempre — nenhuma janela nova é criada.
  Popup da própria origem navega o guest; link `https`/`http`/`mailto` externo
  abre no navegador do sistema via `ShellExecuteW`; o resto é bloqueado.
- Navegação externa (equivalente ao `will-navigate`/`will-redirect`): só a
  origem exata da partição continua no guest; URL `https`/`http`/`mailto`
  externa é cancelada no WebView e aberta no navegador do sistema; esquemas
  perigosos (`javascript:`, `data:`, `file:`, etc.) são bloqueados sem abrir.
  Logs usam `redact_chat_url` (sem query/hash/credenciais).
- Trocar de aba só chama `chat_webview_set_visible(false)` na aba anterior e
  `chat_webview_set_bounds(..., visible: true)` na nova: o WebView permanece
  montado e a sessão persistente continua viva.
- Inspeção/devtools: `is_inspect_allowed` exige build não empacotado
  (`cfg!(debug_assertions)`) e `KOLND_HUB_LOG_LEVEL=debug` (trim,
  case-insensitive). O WebView é criado com `.devtools(false)` fora dessa
  condição e `chat_open_devtools` recusa com `NotAllowed`; em build release
  `open_devtools` nem é compilado (gate por `debug_assertions`).

## Contrato com o backend (comandos Tauri)

Todos os comandos que tocam no WebView2 (`ensure`, `set_bounds`, `set_visible`,
`open_devtools`, `load_retry`, `restart`, `go_home`, `clear_session`) são
`async fn` e executam o trabalho em `tauri::async_runtime::spawn_blocking`
(`run_chat_task`). Comandos síncronos do Tauri rodam na thread do handler IPC
(thread principal/WebView2); `Window::add_child`/operações do WebView despacham
para o event loop e esperam — chamados ali travavam o loop e congelavam todo o
IPC do app (deadlock que deixava Meu PC/Configurações em "Carregando"). Os
efeitos originados de callbacks do WebView2 (`on_page_load`, título, permissão,
popup) são enfileirados para a thread serial `kolnd-chat-effects`
(`chat/effects.rs`) pelo mesmo motivo. Os contratos `IpcResponse`, validações
da Task 04 e `IpcFlowState` foram preservados.

Todos devolvem o envelope `{ success, data?, error? }`; o renderer valida o
formato com `unwrapIpcResponse`.

| Comando                           | Uso na tela                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `chat_webview_ensure(partition)`  | Cria/reaproveita o WebView isolado da partição (`{ partition, origin }`)                                                                   |
| `chat_webview_set_bounds(args)`   | Objeto estrito `{ partition, x, y, width, height, visible, zoom? }` (pixels lógicos; `zoom` 0.5–2.0 opcional aplica `Webview::set_zoom`)   |
| `chat_webview_set_visible(args)`  | Objeto estrito `{ partition, visible }`; oculta/mostra sem destruir a sessão                                                               |
| `chat_inspect_allowed()`          | `boolean`: se inspeção é permitida neste build                                                                                             |
| `chat_open_devtools(partition)`   | Abre o inspetor do guest (só build não empacotado + log debug)                                                                             |
| `chat_prefs_get()`                | `{ lastPath }` já normalizado (só pathname, ≤ 300, sem query/hash)                                                                         |
| `chat_unread_get()`               | Snapshot `{ golive, whatsapp }` de `{ count, hasUnread }` (só sessão)                                                                      |
| `chat_error_state_get(partition)` | Snapshot `{ partition, state, retries, error? }` da carga/erro (Task 20)                                                                   |
| `chat_load_retry(partition)`      | "Tentar novamente": recarrega o guest e reinicia timeout/contador                                                                          |
| `chat_restart(partition)`         | "Reiniciar Chat": recria o WebView na mesma partição/sessão                                                                                |
| `chat_open_in_browser(partition)` | "Abrir no navegador": abre a URL fixa (sem query) no navegador padrão                                                                      |
| `chat_go_home(partition)`         | "Início": navega o guest ativo para `/groups` (Go Live) ou `web.whatsapp.com` (WhatsApp) sem recriar a sessão                              |
| `chat_clear_session(partition)`   | "Limpar sessão do Chat": apaga cookies/cache/dados locais SOMENTE da partição (`data_directory` exclusivo) e volta ao login/página inicial |
| `chat_set_whatsapp_prefs(args)`   | Espelha o toggle do WhatsApp no `chat/prefs.json` (`{ enabled: boolean }`, patch parcial estrito; best-effort)                             |

## Toggles de serviço (Go Live e WhatsApp)

A barra de ferramentas do Chat ganhou dois interruptores (`role="switch"`,
`aria-checked`, `aria-label` e `title` em pt-BR) — **Go Live** e **WhatsApp** —
para o usuário desligar um serviço e evitar consumo desnecessário de RAM/rede.
Ambos vêm **ligados por padrão** (compatível com o comportamento anterior).

- **Desligado**: `chatScreen.mjs` não chama `chat_webview_ensure` para aquela
  partição (o WebView não é criado), a aba correspondente fica desabilitada
  (`disabled`, `aria-disabled="true"`, `tabIndex=-1`, fora da navegação por
  setas/Home/End) e o painel fica inerte/oculto; se o serviço era o ativo, o
  Chat troca para o outro serviço ligado ou fica sem aba ativa ("Nenhum serviço
  ativo"). Um guest já existente é ocultado via `chat_webview_set_visible(false)`
  e removido do controle da tela; não há comando IPC de fechamento no backend
  atual (fora do escopo desta mudança), então o processo WebView2 já criado só
  é descartado ao encerrar o app. Não lidas/eventos daquele serviço são
  ignorados e o badge é zerado.
- **Ligado**: volta ao fluxo normal; o WebView é criado sob demanda ao ativar a
  aba e os erros da partição são ressincronizados.
- **Persistência**: preferência local no `localStorage` do renderer, chaves
  `kolnd.chat.golive.enabled` e `kolnd.chat.whatsapp.enabled` (`'true'`/
  `'false'`; só `false`/`0`/`off` explícito desliga, ausência/inválido usa o
  padrão ligado; acesso bloqueado cai em memória). O toggle do WhatsApp também
  é espelhado no backend via `chat_set_whatsapp_prefs({ enabled })`
  (best-effort: falha de IPC não desfaz o toggle local).
- Acessibilidade: os interruptores usam `.kolnd-chat-tool` (foco visível
  herdado), estado visual com tokens existentes (`--accent-border`,
  `--accent-muted`, `--accent`), anúncio em `[data-chat-live]` e
  `aria-label` "Desativar/Ativar o Chat do Go Live/WhatsApp Web".
- API/helpers puros: `parseChatServicePreference`, `loadChatServicePrefs`,
  `saveChatServicePref`, `resolveServiceToggleControl`,
  `resolveEnabledTabNavigation`, `CHAT_SERVICE_PREF_KEYS` e métodos
  `setServiceEnabled`/`isServiceEnabled`/`getServices` (+ `getState().services`).
  `chatNotifications.mjs` ganhou `setServiceEnabled`/`isServiceEnabled` no
  controlador de não lidas para ignorar eventos de serviços desligados.

## Geometria do WebView

O placeholder `.kolnd-chat-host` de cada painel é medido com
`getBoundingClientRect()`; `computeWebviewBounds` recorta o retângulo pela
viewport e arredonda, e `buildBoundsPayload` monta o objeto estrito do IPC
(mesmos limites `100000` do backend). A tela ressincroniza em `resize`, no
`ResizeObserver` do contêiner e no `visualViewport`. O `WebView2` nativo é
desenhado por cima do placeholder; o DOM permanece nos dois painéis (o inativo
fica `hidden`).

## Mídia do Chat (Task 18)

Backend: `src-tauri/src/chat/media.rs` (permissões, normalização de fontes,
pedidos pendentes com timeout de 30 s, loopback), `src-tauri/src/chat/sources.rs`
(enumeração Win32/GDI de telas/janelas com miniaturas estáticas 320×180 e
ícones em PNG data URL) e `src-tauri/src/ipc/chat_media.rs`. O
`WebviewBuilder::on_permission_request` dos guests consulta a política: só a
origem exata da partição; microfone/câmera seguem a decisão do usuário
(`allowed`/`blocked`/`prompt`); notificações são concedidas na origem exata;
compartilhamento de tela só no Go Live e só depois de uma resposta explícita
com `sourceId`; todo o resto é negado. Em `prompt`, o WebView2 pergunta ao
usuário e o Hub emite `chat:media-permission-request` para a janela principal.

O renderer (`chatMedia.mjs`) monta controles de Microfone/Câmera (estado +
alternância permitido/bloqueado via IPC), indicador de disponibilidade do áudio
do sistema (loopback só no Windows) e botão **Compartilhar tela**. O botão abre
`shareSourceModal.mjs`, que reutiliza o Modal/focus trap da Task 11:

- separa **Telas** e **Janelas**, com miniatura/ícone (só `data:image/…`);
- pré-seleciona a primeira tela (foco inicial nela; sem telas, a primeira
  janela); navegação por setas/Home/End no grupo de rádio;
- checkbox **Compartilhar áudio do sistema** só quando `audioAvailable` é
  `true` (Windows);
- **Cancelar**/Esc/backdrop/X responde `sourceId: null`; **Compartilhar**
  devolve apenas o id escolhido (e `audio` só com loopback disponível);
- nada é capturado no renderer nem antes da resposta explícita; a listagem
  gera apenas miniaturas estáticas e um pedido pendente no backend.

| Comando                            | Uso                                                                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `chat_media_status()`              | `{ microphone, camera, loopbackAvailable, maxSources, thumbnailWidth, thumbnailHeight, requestTimeoutMs }` |
| `chat_media_permission_get()`      | `{ microphone, camera, loopbackAvailable }`                                                                |
| `chat_media_permission_set(args)`  | `{ kind: 'microphone'\|'camera', state: 'allowed'\|'blocked'\|'prompt' }`                                  |
| `chat_media_list_sources()`        | Lista fontes normalizadas (até 50) e abre pedido pendente (30 s)                                           |
| `chat_media_respond_display(args)` | `{ requestId, sourceId: string\|null, audio }` → `{ requestId, sourceId, audio, cancelled }`               |

Smoke manual: abrir `chatMedia-preview.html` em navegador/servidor local,
alternar microfone/câmera, clicar **Compartilhar tela**, escolher tela/janela e
confirmar (log registra `sourceId` escolhido) e repetir cancelando com Esc
(log registra `sourceId: null`). Para o backend real, o smoke manual no app
depende do shell que monta `createChatMediaController`.

## Não lidas, badge, som e último caminho (Task 19)

Backend: `src-tauri/src/chat/unread.rs` (equivalente ao `parseChatUnread`:
`(N) …`, `[N] …`, `•`/`*`/bullets, `N mensagens`, “nova mensagem”; máximo 99;
estado só de sessão em `ChatUnreadState`), `chat/prefs.rs`
(`normalize_chat_last_path` espelhando `normalizeChatLastPath`: só pathname do
host exato `golive.nemtudo.me`, sem query/hash/credenciais/porta alternativa,
≤ 300 caracteres, nunca `login`/`oauth`/`auth`/`callback`/`logout`/`invite`) e
`ipc/chat_prefs.rs` (`chat_prefs_get`/`chat_unread_get`).

- O título do site NUNCA sai do backend: `on_document_title_changed` do guest
  chama `handle_chat_title`, que publica só `{ count, hasUnread }` nos eventos
  `chat:unread` (Go Live) e `chat:whatsapp-unread` (WhatsApp) e somente quando
  o valor muda. O título não vai para evento, IPC nem log.
- O `lastPath` é capturado na navegação/página do Go Live (host exato), ignorando
  login/OAuth/convite sem apagar um valor válido, e persistido em arquivo de
  sessão próprio `%APPDATA%\kolnd-hub\chat-session.json` — FORA do
  `ConfigStore`/`config.json` (estado de sessão). Ao criar o guest Go Live,
  `src` = `https://golive.nemtudo.me<lastPath>` ou `CHAT_URL` (`/groups`,
  Início); o renderer nunca informa URL. `ChatPrefsState::clear()` zera a sessão.
- Frontend (`chatNotifications.mjs`):
  - `parseChatUnread`, `normalizeChatLastPath`, `goliveStartUrl` e `isChatUrl`
    espelham o Electron para revalidar o que chega/parte (defesa em
    profundidade).
  - Badge (`createChatUnreadBadge`/`formatChatUnreadBadge`): ponto `•` sem
    contagem, número até 9 e `9+` acima de 9; `shouldShowChatUnreadBadge` ignora
    enquanto a página Chat está ativa; `setPageActive(true)` zera o contador
    (equivalente a navegar para o Chat). `getChatTabBadge()` devolve o badge do
    item Chat do shell (Go Live, oculto com a página ativa).
  - As abas internas Go Live/WhatsApp ganham badge próprio no `chatScreen.mjs`
    (`getUnreadState()` expõe o estado por partição).
  - Som local `src/assets/sounds/chat-notification.wav` (WAV curto de duas
    notas, sem rede/telemetria): `createChatNotificationSound` toca quando a não
    lida aumenta, nunca quando a página está ativa naquela aba; falha de áudio é
    silenciosa. `primeNotificationSound()` pode ser chamado num gesto do
    usuário para liberar autoplay.
- Smoke manual: abrir `chatScreen-preview.html`, clicar em **Simular Go Live
  (3)** (badge `3` + som), **Simular Go Live (•)** (ponto), **Simular WhatsApp
  (12)** (badge `9+` na aba WhatsApp), **Zerar eventos**; o log mostra
  `chat_prefs_get` retornando `/rooms/42` e os eventos simulados.

## Erros de carga, recarga controlada, tela de erro e offline (Task 20)

Backend: `src-tauri/src/chat/adblock.rs` (lista estática curada, allowlist,
matcher por sufixo e script local de inicialização), `chat/errors.rs`
(classificação `offline`/`dns`/`timeout`/`refused`/`cert`/`blocked`/`unknown`/
`aborted`, mensagens pt-BR e payloads `ChatErrorPayload`), `chat/load.rs`
(máquina de estados `ChatLoadMachine` + `ChatLoadState`) e
`src-tauri/src/ipc/chat_errors.rs` (4 comandos registrados em `main.rs`).

- **Bloqueador de anúncios da sessão**: lista local estática curada (mesma do
  Electron), sem download remoto e sem telemetria; allowlist tem precedência
  (site, login/Discord, captcha); `mainFrame`/`webSocket`/IP literal nunca são
  bloqueados; vale somente para a partição `persist:golive`. Como o wry 0.58
  não expõe `webRequest.onBeforeRequest`, a decisão canônica fica em Rust
  (`should_block_chat_request`, testada) e um script de inicialização local
  gerado da MESMA lista cancela `fetch`/XHR/`sendBeacon` e neutraliza
  elementos de anúncio inseridos no guest do Go Live.
- **Classificação de erro**: `describe_chat_load_error(code, description,
is_main_frame, site)` traduz falhas em mensagens pt-BR distintas, com
  `retryable` (offline/DNS/timeout/recusa/desconhecida = sim; certificado/
  bloqueio/abortada = não). Falha de subframe não cobre o Chat.
- **Recarga controlada**: cada navegação (`on_page_load Started`) inicia
  timeout de **45 s**; falhas repetíveis ganham no máximo **2 recargas
  automáticas** com intervalo de **1,5 s**; o contador só zera quando a
  página termina de carregar. Timeout gera classificação `timeout`. Página
  concluída fora da origem exata (ex.: página de erro do WebView2) vira falha
  `unknown` repetível. O wry/Tauri 2.13 não expõe `did-fail-load` por código
  nem `render-process-gone`; o suporte a crash (`ChatLoadMachine::on_crash`) e
  a classificação por código ficam prontos e testados para quando o evento
  estiver disponível.
- **Tela de erro**: o backend oculta o guest e emite `chat:load-error`
  (`{ partition, kind, reason, title, message, retryable, retries }`) +
  `chat:load-state`. O painel (`createChatErrorPanel`, reusando
  `createErrorState`/`createButton`) mostra título/mensagem e ações:
  **Tentar novamente** (carga), **Reiniciar Chat** (recria o WebView na mesma
  partição/sessão preservando geometria/visibilidade) e **Abrir no
  navegador** (URL fixa e sem query: `https://golive.nemtudo.me/groups` ou
  `https://web.whatsapp.com/`, aberta pelo backend via `ShellExecuteW`).
  Crash mostra apenas **Reiniciar Chat** e **Abrir no navegador**.
- **Offline/online**: eventos da janela só atualizam a faixa
  `role="status"` (`.kolnd-chat-offline`); uma página já carregada NUNCA é
  recarregada por evento tardio. A única recuperação é para um carregamento
  preso offline (`shouldRecoverOnOnline`: transição offline→online, estado
  `loading`/`retrying`, uma vez por transição) via `chat_load_retry`.
- **Inspeção só em debug**: mantida da Task 17 (`chat_inspect_allowed`/
  `chat_open_devtools`, `debug_assertions` + `KOLND_HUB_LOG_LEVEL=debug`).

Smoke manual (preview): abrir `chatScreen-preview.html`, clicar **Simular
erro de carga** (painel com Tentar novamente/Reiniciar Chat/Abrir no
navegador), **Simular crash** (painel sem Tentar novamente), **Simular
offline**/**Simular online** (faixa de status; sem recarregar página já
carregada). No app real, os comandos `chat_load_retry`, `chat_restart` e
`chat_open_in_browser` são registrados no `main.rs`.

## Acessibilidade (Task 21)

Detalhes, auditoria manual e roteiro NVDA em [`ACCESSIBILITY.md`](./ACCESSIBILITY.md).

- Cabeçalho com `<h1>` "Chat" (`tabindex="-1"`, foco programático) e subtítulo
  com o guest ativo; hosts com `role="region"` + `title`/`aria-label` "Chat do
  Go Live"/"Chat do WhatsApp Web" (sem `role="application"`).
- Toolbar "Controles do Chat": **Recarregar** e **Início** (grupo
  "Navegação do Chat", `aria-label`/`title` próprios; Recarregar usa
  `chat_load_retry` ou `chat_restart` após crash; Início usa `chat_go_home` ou
  `chat_restart` após crash), **Mudo** (`aria-pressed`, alterna o som local e
  anuncia na região viva), **Toggles de serviço Go Live/WhatsApp**
  (`role="switch"`, `aria-checked`, `aria-label`, foco visível; desligado
  desabilita a aba e não cria WebView), **Zoom** (50%–200%, passo 10%; valor atual no
  `aria-label`/`title` do botão central; aplicado no WebView2 via `zoom`
  opcional de `chat_webview_set_bounds`), **Mais opções** (`aria-haspopup="menu"`
  - `aria-expanded`, setas/Home/End/Enter/Espaço/Esc, foco devolvido ao gatilho;
    itens Recarregar/Reiniciar Chat/Abrir no navegador/Limpar sessão do Chat).
- Regiões vivas: carregamento/recarga `role="status"`/`aria-live="polite"`
  (`[data-chat-loading]`), erro `role="alert"` com foco na ação de recuperação
  (`ErrorState`), offline/online `role="status"` e anúncios curtos em
  `[data-chat-live]`.
- Painéis dos guests sempre montados com tamanho real; inativo recebe
  `inert` + `aria-hidden` + `pointer-events: none` + `opacity: 0.001` (nunca
  `display: none`/`visibility: hidden`). Ao voltar à página, foco vai ao `<h1>`;
  ao trocar de aba, foco volta à aba selecionada (nunca ao site).
- Abas: `role="tablist"`/`tab`, `aria-selected`, `aria-controls`, setas/Home/End
  e rótulo de não lidas "Go Live, N não lidas"/"WhatsApp, N não lidas" (badge
  decorativo com `aria-hidden`).
- `setPageActive(false)` aplica `inert`/`aria-hidden` na raiz da tela (sem
  esconder por CSS de layout); `getState()` expõe `zoom`, `soundEnabled`,
  `muted`, `screenActive`, `menuOpen`, `clearingSession`, `clearSessionOpen` e
  `loadingMessage`.

## Correção do deadlock do IPC e navegação/limpeza de sessão (2026-12-17)

- **Deadlock eliminado**: comandos do Chat que tocam no WebView2 viraram
  `async fn` com `run_chat_task` (`spawn_blocking`); efeitos de callbacks do
  WebView2 vão para a thread serial `kolnd-chat-effects` (`chat/effects.rs`).
  O IPC (`config_flow_status`, Meu PC, Configurações) continua respondendo
  depois de abrir o Chat.
- **Recarregar** (botão na toolbar e item do menu): `chat_load_retry` na
  partição ativa; se o erro atual for `crash`, chama `chat_restart`.
- **Início** (botão na toolbar): `chat_go_home` leva o guest ativo a
  `https://golive.nemtudo.me/groups` ou `https://web.whatsapp.com/`, zerando
  timeout/contador de recargas; se o erro atual for `crash`, chama
  `chat_restart`.
- **Limpar sessão do Chat** (item destrutivo do menu): abre modal de
  confirmação (Modal da Task 11, `destructive: true`, foco inicial em
  Cancelar, textos específicos do serviço da aba ativa); confirmar chama
  `chat_clear_session(partition)`, que apaga cookies/cache/dados locais
  SOMENTE daquela partição (`data_directory` exclusivo), zera o `lastPath` do
  Go Live, zera as não lidas e volta à página inicial/login. Erros aparecem
  dentro do modal, que permanece aberto; durante a operação os botões ficam
  desabilitados ("Limpando…").
- **Troca de aba/remoção robusta**: ao ativar uma aba, TODAS as outras
  partições são escondidas via `chat_webview_set_visible(false)` (mesmo as que
  esta instância da tela ainda não criou), e `destroy()` esconde as duas
  partições — evita guest nativo órfão visível após recarregar a página
  principal. Coberto por `chatControls.test.mjs` (10 testes com fake DOM).
- **Itens do Electron deixados de fora** (dependem de APIs não expostas pelo
  wry/Tauri 2.13): **Voltar/Avançar** (histórico do guest não é exposto),
  **Copiar link da sala** (URL atual do guest não chega ao renderer),
  **sair da sala com confirmação** (sem evento de caminho/áudio do guest) e
  **toggle/contador do bloqueador de anúncios** no menu (adblock já é aplicado
  na sessão Go Live; sem toggle/contador IPC). O toggle do WhatsApp agora fica
  na barra de ferramentas (persistência local + espelho via
  `chat_set_whatsapp_prefs`). Os controles de mídia da Task 18
  (`chatMedia.mjs`) seguem prontos/testados, mas ainda não são montados pela
  tela; microfone/câmera usam o prompt padrão do WebView2 (`prompt`).
