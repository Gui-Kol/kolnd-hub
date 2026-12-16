# Tela Chat / WebView2 (Task 17) + Mídia do Chat (Task 18)

Tela do novo Hub em vanilla ESM sem dependências (mesma decisão das Tasks
08–16), consumindo os tokens do tema. O backend Rust fica em
`src-tauri/src/chat/` (`origin.rs`, `webview.rs`) e `src-tauri/src/ipc/chat.rs`.

## Arquivos

| Arquivo                     | Conteúdo                                                     |
| --------------------------- | ------------------------------------------------------------ |
| `chatScreen.mjs`            | Helpers puros + `createChatScreen` (controlador da tela)     |
| `chatScreen.css`            | Estilos com tokens da Task 08                                |
| `chatScreen.test.mjs`       | Testes de lógica pura (`node --test`, sem DOM)               |
| `chatScreen-preview.html`   | Smoke manual com `invoke` mockado (sem Tauri/WebView2 real)  |
| `chatMedia.mjs`             | Controles de mídia + integração do seletor de fontes         |
| `chatMedia.css`             | Estilos dos controles de mídia                               |
| `chatMedia.test.mjs`        | Testes de lógica pura da mídia (`node --test`)               |
| `chatMedia-preview.html`    | Smoke manual dos controles/seletor com `invoke` mockado      |
| `shareSourceModal.mjs`      | Modal seletor de fontes (Telas × Janelas) reutilizando Modal |
| `shareSourceModal.css`      | Estilos do seletor de fontes                                 |
| `shareSourceModal.test.mjs` | Testes de lógica pura do seletor (`node --test`)             |
| `README.md`                 | Este documento                                               |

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
await chat.isInspectAllowed() // política de debug do backend
await chat.openDevtools('golive') // só funciona em build debug com log=debug
chat.getActiveTab() // { id, partition, label, origin, webviewLabel }
chat.getState() // { activeTabId, created, lastBounds, status, destroyed }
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

Todos devolvem o envelope `{ success, data?, error? }`; o renderer valida o
formato com `unwrapIpcResponse`.

| Comando                          | Uso na tela                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------- |
| `chat_webview_ensure(partition)` | Cria/reaproveita o WebView isolado da partição (`{ partition, origin }`)      |
| `chat_webview_set_bounds(args)`  | Objeto estrito `{ partition, x, y, width, height, visible }` (pixels lógicos) |
| `chat_webview_set_visible(args)` | Objeto estrito `{ partition, visible }`; oculta/mostra sem destruir a sessão  |
| `chat_inspect_allowed()`         | `boolean`: se inspeção é permitida neste build                                |
| `chat_open_devtools(partition)`  | Abre o inspetor do guest (só build não empacotado + log debug)                |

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
