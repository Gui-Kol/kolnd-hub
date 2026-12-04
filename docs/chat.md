# Chat (Go Live)

Este é o documento central da página **Chat** do Kolnd Hub: o
[Go Live](https://golive.nemtudo.me/groups) embutido em um `<webview>`. Ele
descreve o contrato atual (tasks 01–13 da frente *chat-golive-melhorias*), as
invariantes de segurança e o que é — e o que **não é** — coberto por teste
automatizado.

- Código principal: `kolnd-hub/src/main/chat.ts` (guardas, sessão, downloads,
  compartilhamento de tela), `kolnd-hub/src/main/ipc/chat.ts` (IPC da sessão),
  `kolnd-hub/src/shared/chat.ts` (políticas puras), `kolnd-hub/src/renderer/src/components/Chat.tsx`
  e os componentes `Chat*Modal`/`ChatOptionsMenu`.
- E2E: `kolnd-hub/tests/e2e/chat.spec.ts` (16 testes).
- Histórico da frente: pasta local `gerente/tasks/chat-golive-melhorias/`
  (arquivos de trabalho do gerente, ignorados pelo Git).

## Resumo

- O site roda em um **guest isolado**: partição fixa `persist:golive`, sem
  preload do Hub, `sandbox: true`, `contextIsolation: true`,
  `nodeIntegration: false`, `webviewTag: false` e nenhum popup.
- Só a origem exata `https://golive.nemtudo.me` recebe permissões. Login/OAuth
  (`apigolive.nemtudo.me` e `discord.com`) navegam dentro do guest, mas não
  ganham permissão de mídia, tela, tela cheia, clipboard ou notificações.
- A página continua **montada** ao trocar de aba; o guest não é destruído e a
  chamada continua com a janela oculta/minimizada (`backgroundThrottling:
  false`).
- **Nada é baixado, capturado ou aberto sem ação explícita** do usuário.
- **Nenhum log do Chat carrega query/hash, título de página, nome de janela ou
  caminho completo**; URLs passam por `redactChatUrl`.

## Arquitetura do guest

### Ciclo de vida

1. `App.tsx` marca que o Chat já foi aberto (`chatStarted`) e mantém
   `<Chat active={currentPage === 'chat'} />` montado. A página fica fora das
   transições animadas (`AnimatePresence`), porque `transform`/`filter` em um
   ancestral quebram a composição do `<webview>`.
2. Na primeira visita, `Chat.tsx` lê `chat:get-preferences` **antes** de criar o
   guest, revalida o caminho com `normalizeChatLastPath` e usa
   `https://golive.nemtudo.me<lastPath>` como `src`. Qualquer valor inválido cai
   em `CHAT_URL` (`/groups`).
3. O `<webview>` é criado imperativamente (não via JSX) para que `partition` e
   `src` estejam definidos antes de anexar ao DOM.
4. Ao trocar de aba, o root recebe opacidade ~0, `pointer-events: none`,
   `inert` e `aria-hidden`; **nunca** `visibility: hidden`/`display: none`. O
   guest mantém o tamanho real e o scroll.
5. Ao voltar, o foco vai ao `<h1>` do Chat, nunca ao site.

### Invariantes de segurança

| Item | Valor fixo |
| --- | --- |
| Partição | `persist:golive` (definida em `will-attach-webview`; o `<webview>` não escolhe) |
| Preload | removido (`delete webPreferences.preload`) |
| Sandbox | `true` |
| Isolamento de contexto | `true` |
| Node no guest | `nodeIntegration: false`, `nodeIntegrationInSubFrames: false` |
| Webviews aninhados | `webviewTag: false` |
| Conteúdo inseguro | `allowRunningInsecureContent: false` |
| Popups/janelas | `setWindowOpenHandler` sempre devolve `{ action: 'deny' }` |
| `window.api` no guest | não existe (outro WebContents, sem preload do Hub) |
| `src` inicial | https no host exato `golive.nemtudo.me` (`isChatUrl`) |

O E2E confere essas flags em `getLastWebPreferences()` e garante que nenhuma
janela nova aparece em `webContents.getAllWebContents()`.

### Arquivos e IPC

| Arquivo | Papel |
| --- | --- |
| `src/shared/chat.ts` | Constantes, allowlists e políticas puras (permissão, popup, sala, não lidas, erro, download, tela, redação) |
| `src/main/chat.ts` | `configureChatSession`, `installChatGuards`, display media, downloads, menu de contexto, tela cheia, última sala e não lidas |
| `src/main/ipc/chat.ts` | `chat:respond-display-request`, `chat:get-preferences`, `chat:clear-session` (só a janela principal) |
| `src/preload/index.ts` | `onChatDisplayRequest`, `respondChatDisplayRequest`, `onChatUnread`, `getChatPreferences`, `clearChatSession` |
| `src/renderer/src/components/Chat.tsx` | Guest, cabeçalho, estados de carga/erro/offline/crash, confirmação de saída |
| `ChatOptionsMenu.tsx` | **Abrir no navegador** e **Limpar sessão do Chat** |
| `ChatExitConfirmModal.tsx` | Confirmação de Recarregar/Início/Voltar/Avançar |
| `ChatScreenShareModal.tsx` | Seletor de telas/janelas e áudio do sistema |
| `ChatClearSessionModal.tsx` | Confirmação destrutiva da limpeza de sessão |

## Permissões e allowlist

A política é `isChatPermissionAllowed(permission, origin)`:

- **Permissões aceitas**: `media`, `display-capture`, `fullscreen`,
  `clipboard-sanitized-write`, `notifications`.
- **Origem exigida**: https no host **exato** `golive.nemtudo.me`, sem
  subdomínio, host parecido ou porta alternativa.
- **Negado sempre**: login/OAuth (`apigolive.nemtudo.me`), Discord, qualquer
  outro host, `http:`, `javascript:`, `data:`, `file:`, origem ausente.
- O usuário ainda pode negar notificações, microfone ou câmera no próprio site.
- Permissão negada é registrada no log com `redactChatUrl(origem)` (nunca a
  origem crua com query).

Hosts de **navegação** (`isChatNavigationUrl`/`classifyChatNavigation`):

| Host | Navegação no guest | Permissões |
| --- | --- | --- |
| `golive.nemtudo.me` | sim | sim |
| `apigolive.nemtudo.me` (login/OAuth) | sim | não |
| `discord.com` (login/OAuth) | sim | não |
| Outro host http/https/mailto | não; abre no navegador padrão | não |
| `javascript:`, `data:`, `file:`, vazio, `about:blank` | não; bloqueado | não |

## Login e OAuth

O fluxo “Continuar com Discord” começa em `apigolive.nemtudo.me`, passa pelo
`discord.com` e volta para o callback da API e para `golive.nemtudo.me` dentro
do próprio guest — cookie e sessão ficam na partição `persist:golive`, não no
navegador externo. `will-navigate`/`will-redirect` só liberam os três hosts da
allowlist; o resto é tratado como link externo ou bloqueado.

Se o login quebrar, use **Mais opções → Limpar sessão do Chat** e tente de
novo. O Hub não guarda credenciais do Go Live/Discord; apenas os cookies do
próprio site na partição.

## Links e popups

`resolveChatPopup(url)` decide todo `window.open`/`target="_blank"`:

| Destino | Decisão | Efeito |
| --- | --- | --- |
| Site e hosts de login (https) | `guest` | o **próprio** guest navega (`guest.loadURL`) |
| http/https/mailto de outro host | `external` | abre no navegador padrão via `shell.openExternal` |
| Esquema perigoso, vazio, `about:blank`, inválido | `block` | nada abre; log redigido |

Nenhuma janela do Hub é criada em nenhum caminho. O elemento tem
`allowpopups` apenas para o Chromium entregar o evento ao handler — o handler
nega a janela. Link simples (`<a href>` sem `_blank`) para outro host também
abre no navegador, via `will-navigate`.

## Segundo plano

- Com a aba inativa, o guest continua **visível para o site**: opacidade ~0,
  `pointer-events: none` e `inert`. O site continua recebendo Page Visibility
  `visible`, timers, áudio e vídeo; o scroll é preservado.
- Com a **janela oculta na bandeja ou minimizada**, o Chromium reporta
  `document.visibilityState === 'hidden'` ao guest, mas
  `backgroundThrottling: false` mantém timers e mídia ativos. O E2E mede um
  timer de 100 ms avançando nesses estados.
- O site pode interpretar `hidden` como “usuário ausente” em alguma heurística
  própria; isso é limitação do Chromium/Electron, documentada abaixo.
- O guest é recriado apenas em **Reiniciar Chat** (crash), **Limpar sessão** ou
  troca explícita de fonte; trocar de aba nunca o recria.

## Falhas, offline e crash

`describeChatLoadError(code, description, isMainFrame)` traduz o
`did-fail-load` em uma tela acionável em pt-BR:

| Tipo | Exemplos | Repetível |
| --- | --- | --- |
| `offline` | `ERR_INTERNET_DISCONNECTED` | sim |
| `dns` | `ERR_NAME_NOT_RESOLVED` | sim |
| `timeout` | `ERR_CONNECTION_TIMED_OUT`, `ERR_TIMED_OUT` | sim |
| `refused` | `ERR_CONNECTION_REFUSED` | sim |
| `cert` | `ERR_CERT_*` | não |
| `blocked` | `ERR_BLOCKED_BY_CLIENT` | não |
| `aborted` | `ERR_ABORTED` / subframe | não |
| `unknown` | demais códigos | sim |

- Timeout de **45 s** por navegação e no máximo **2 recargas automáticas**
  (intervalo de 1,5 s) em falhas repetíveis; o contador zera ao carregar, sem
  loop.
- Falha de subframe não cobre o Chat.
- Uma faixa `role="status"` avisa quando o Hub fica offline sem cobrir a
  página; ao voltar a rede, uma navegação presa é retomada **uma vez**.
- Crash/travamento do guest mostra **Reiniciar Chat** (recria o `<webview>` na
  mesma partição) e **Abrir no navegador**. O main registra só o motivo/código
  (`render-process-gone`), nunca URL/título/conteúdo.

## Tela cheia

- `enter-html-full-screen`/`leave-html-full-screen` fazem o root do Chat virar
  `fixed inset-0`; o cabeçalho do Hub e o `fullBleed` somem e o guest ocupa
  100% da viewport.
- A saída funciona por **Esc** (o main intercepta `before-input-event` somente
  enquanto o fullscreen está ativo, chama `document.exitFullscreen()` no guest
  e `window.setFullScreen(false)`), pelo controle nativo do próprio site ou por
  `document.exitFullscreen()`.
- O estado é só de sessão (não vai para o store) e o `<webview>` não é
  recriado ao entrar/sair.
- **Limitação do Electron 28**: a superfície do `<webview>` em fullscreen é
  desenhada acima do HTML do Hub, então não existe botão flutuante do Hub sobre
  o vídeo. O botão visível de saída é o do site; Esc continua valendo.

## Compartilhamento de tela

1. O site chama `getDisplayMedia`; o main valida a origem com
   `isChatPermissionAllowed('display-capture', origem)`.
2. O main lista `screen` + `window` com `desktopCapturer` (miniaturas 320×180,
   ícones de janela, até 50 fontes) e normaliza os dados
   (`normalizeChatDisplaySources`). Nome de janela, caminho e URL externa não
   atravessam o IPC.
3. O renderer abre `ChatScreenShareModal` com as seções **Telas** e **Janelas**,
   seleção única e foco inicial na primeira tela.
4. O renderer devolve **apenas** `{ requestId, sourceId, audio }`; o main
   revalida contra a lista do pedido atual (`validateChatDisplayResponse`) e
   ignora qualquer id fora dela.
5. **Cancelar**/Esc responde `sourceId: null` e chama `callback({})`; nada é
   capturado. Um pedido sem resposta expira em **30 s**.
6. O áudio do sistema (loopback) é opcional, vem ligado por padrão **só no
   Windows** e, se falhar, a captura continua sem áudio.
7. O log registra só a contagem por tipo (“N tela(s) e M janela(s)”), nunca
   nomes/títulos.

## Downloads

Nada é salvo automaticamente. No `will-download`:

1. O item é **pausado** antes de qualquer diálogo.
2. `validateChatDownload` recusa:
   - URL que não seja http/https (`blob:`, `data:`, `file:` cancelam);
   - nome vazio/inválido ou reservado do Windows (`CON`, `COM1`, `LPT1`…);
   - tamanho acima de **200 MB** (desconhecido `-1` é aceito).
3. `sanitizeChatDownloadName` usa só o último segmento (sem `../` nem
   `C:\`), remove caracteres de controle e `<>:"|?*`, tira espaços/pontos do
   fim e limita a 120 caracteres preservando a extensão.
4. O main mostra **“O Chat quer salvar este arquivo. Confiar?”**; **Cancelar**
   encerra sem gravar.
5. Só depois do “Salvar…” o `dialog.showSaveDialog` escolhe o caminho e o item
   recebe `setSavePath` + `resume()`. O Hub nunca usa a pasta Downloads
   automaticamente e nunca abre o arquivo.
6. Cancelar, fechar a janela, erro ou timeout de **2 min** cancelam o item.
7. O log carrega só o nome sanitizado e o tamanho — nunca URL ou caminho
   completo.

## Notificações e não lidas

- `notifications` é concedida **só** à origem exata do site. O Hub não replica
  a notificação, não toca som próprio e não intercepta o clique: quem exibe e
  trata é o Chromium/Windows. Se o Windows não trouxer a janela para frente, use
  a barra de tarefas ou Alt+Tab.
- O badge de não lidas vem do **título** do site (`page-title-updated`):
  `(N) …`, `[N] …`, `•`/`*` no início, “N mensagens” ou “nova mensagem”.
  `parseChatUnread` limita a 99; a UI mostra `9+` acima de 9 e um ponto quando
  não há número.
- O title completo (que pode conter nome de grupo/canal) **nunca** atravessa o
  IPC nem vai para o log: só `{ count, hasUnread }`.
- Abrir o Chat limpa o indicador; com o Chat ativo ele não aparece. O estado é
  só de sessão (não vai para o store) e um título comum como
  `Grupos | Go Live` não conta como não lida.

## Confirmação de saída

`shouldConfirmChatExit({ pathname, mediaActive, dismissed })` decide se
**Recarregar**, **Início**, **Voltar** ou **Avançar** pedem confirmação:

- confirma se o caminho é de sala (`isChatRoomPath`): `/rooms/<id>`,
  `/room/<id>`, `/watch/<id>`, `/stream/<id>` ou `/cam/<id>` — nunca
  `/rooms`, `/groups` ou `/groups/rooms`;
- confirma se `view.isCurrentlyAudible()` indica áudio ativo, mesmo fora de
  sala;
- **“Não perguntar nesta sessão”** desliga a confirmação até fechar o Hub
  (memória do componente, não vai para o store).

O diálogo tem **Cancelar** como foco inicial, fecha com Esc, devolve o foco ao
botão de origem e não altera URL/estado ao cancelar. A heurística não bloqueia
a navegação do próprio site e pode falhar em uma sala muda/silenciosa
(`isCurrentlyAudible` falso); por isso o caminho é o sinal primário.

## Última sala e limpar sessão

- **Última sala**: o main grava `chatPrefs.lastPath` no electron-store com
  **somente o pathname** (sem query/hash), no máximo 300 caracteres, e ignora
  `/oauth*`, `/auth*`, `/callback`, `/login`, `/logout` e `/invite*`. O caminho
  pode identificar uma sala privada, mas fica só na máquina do usuário.
- **Início** continua indo para `/groups`; um valor inválido/ausente cai em
  `CHAT_URL`.
- **Limpar sessão do Chat** (Mais opções) pede confirmação, chama
  `chat:clear-session` (aceito só da janela principal), limpa
  `session.fromPartition('persist:golive')` com `clearStorageData()` +
  `clearCache()`, zera `chatPrefs.lastPath` e recria o guest em `/groups`.
  Nenhuma outra partição/sessão do Hub é tocada. Durante a limpeza a UI mostra
  **Limpando…** e não aceita duplo clique. O contador do bloqueador de
  anúncios é só em memória e zera junto com a limpeza.

## Controles do cabeçalho

| Controle | Comportamento |
| --- | --- |
| Voltar/Avançar | espelham `canGoBack`/`canGoForward` e `goBack`/`goForward`, sincronizados também em navegação SPA |
| Recarregar | recarrega o guest (com confirmação em sala) |
| Início | vai para `CHAT_URL` `/groups` (com confirmação em sala) |
| Zoom | 50% a 200% em passos de 10%; o próprio percentual reseta para 100%; só sessão |
| Mudo | `setAudioMuted`/`isAudioMuted` silencia **todo o áudio do guest** — não é o microfone do site |
| Copiar link | lê a URL atual do guest, valida e copia pelo main (`clipboard:write`, até 8 KB); log só com o tamanho |
| Título | título do site sem `\| Go Live`, até 80 caracteres, fallback **Grupos e salas do Go Live** |
| Mais opções | **Bloqueador de anúncios** (só no Chat: lista curada + allowlist de login/Discord/OAuth), **Abrir no navegador** (URL fixa `/groups`) e **Limpar sessão do Chat** |

Em larguras estreitas os textos somem e o `aria-label` permanece; em 1280 px
mostram texto. O cabeçalho não quebra linha nem cria overflow horizontal
(testado em 900 e 1280 px).

## Menu de contexto e ortografia

Clique direito no guest monta no main, a partir de `buildChatContextMenuModel`:

- sugestões de ortografia (até 4) e **Adicionar ao dicionário**;
- **Copiar**, **Colar** (só editável) e **Selecionar tudo** conforme o contexto;
- **Copiar link** (http/https/mailto válido e até 4 KB);
- **Abrir link no navegador** somente para link externo; link do site/login
  nunca sai para o navegador;
- **Inspecionar elemento** só em build não empacotado com
  `KOLND_HUB_LOG_LEVEL=debug`.

Nenhuma ação interpreta JavaScript, comando ou caminho vindo de `params`.
Ortografia em **pt-BR** é aplicada quando o dicionário já vem com o Electron;
se não estiver disponível, o padrão é mantido e o main loga um aviso (nada é
baixado em runtime).

## Acessibilidade e atalhos

- O `<webview>` tem nome acessível **Chat do Go Live** (`title` + `aria-label`,
  sem `role="application"`); o `<h1>` nomeia a região do guest.
- Estados usam regiões vivas: carregamento `role="status"`/`aria-live="polite"`,
  erro `role="alert"` com foco na ação de recuperação, offline/travamento
  `role="status"` e uma região curta para “Link copiado”, zoom e mudo.
- Com a aba inativa, `inert` + `aria-hidden` mantêm o guest fora do Tab; ao
  voltar, o foco vai ao cabeçalho.
- Controles com `aria-label`/`title`, mudo com `aria-pressed`, zoom anunciando o
  valor atual, **Mais opções** com `aria-haspopup`/`aria-expanded` e badge com
  “Chat, N não lidas” no botão (ponto/número decorativo com `aria-hidden`).
- Modais reutilizam `Modal`/`useFocusTrap`: título/descrição vinculados, foco
  inicial em Cancelar (na tela compartilhada, na primeira fonte), Esc fecha e
  devolve o foco, checkbox com label e radiogroup navegável por
  setas/Home/End + Enter/Espaço.
- Ordem de Tab do cabeçalho: Voltar → Avançar → Recarregar → Início → zoom →
  mudo → link → opções.
- Atalhos do Hub: **Esc** fecha menus/modais e sai da tela cheia; o restante
  (atalhos de voz, push-to-talk etc.) é do próprio Go Live e continua valendo
  enquanto o guest tem foco.

## Privacidade e logs

`redactChatUrl(raw)` devolve **esquema (http/https) + host + caminho**, sem
query/hash, sem usuário/senha e com limite de ~200 caracteres; entrada inválida
vira `<url inválida>`. Exemplo:
`https://golive.nemtudo.me/sala?token=abc#x` → `https://golive.nemtudo.me/sala`.

Nunca vão para o log:

- query/hash de convite, OAuth (`state`) ou sala;
- título de página, nome de grupo/canal ou conteúdo de notificação;
- nome/título de janela no seletor de tela;
- caminho completo de download ou caminho da última sala.

Podem ir para o log: permissão negada com origem redigida, contagem de
telas/janelas, nome sanitizado + tamanho do download, motivo/código de crash e
o resultado da limpeza de sessão. O `openExternal` bloqueado no IPC do shell
registra só o esquema recusado, nunca a URL.

## Matriz de testes

### E2E (`kolnd-hub/tests/e2e/chat.spec.ts`)

Todos rodam no Electron real, com `userData` isolado, rede real e `finally`
fechando o app. O site de terceiros pode mudar; a matriz cobre o **contrato do
Hub**, não a interface do Go Live.

| Comportamento | Teste E2E | O que prova |
| --- | --- | --- |
| Persistência entre abas | `troca de aba preserva o guest` | mesmo WebContents, scroll, `inert`/opacidade, tamanho real, flags de segurança |
| Links externos | `links externos abrem no navegador, sem popup no Hub` | `window.open`, `target=_blank` e link simples → `shell.openExternal`, zero janelas |
| Popup interno/OAuth | `interno/OAuth navegam o guest...` | site/OAuth navegam o guest; externo abre fora; `javascript:`/`data:` bloqueiam sem janela |
| Segundo plano | `guest inativo continua visível...` | Page Visibility, timer, scroll, sem bleed de clique/Tab, janela oculta/minimizada |
| Offline | `offline avisa, falha sem loop e recupera...` | emulação de rede, `role="status"`, tela de erro, sem retry automático em loop, recuperação |
| Crash | `crash do guest mostra erro e Reiniciar Chat...` | `forcefullyCrashRenderer`, nova instância do guest, mesma partição |
| Tela cheia | `tela cheia HTML ocupa a janela...` | entrar/sair por `exitFullscreen` e Esc, layout restaurado, sem recriar guest |
| Confirmação de saída | `ações destrutivas confirmam sala...` | Recarregar/Início/Voltar/Avançar, cancelar sem efeito, “não perguntar” |
| Seletor de tela | `seletor de tela lista fontes, cancela e compartilha...` | fontes reais, cancelamento, escolha e captura iniciada |
| Menu de contexto | `menu de contexto monta itens seguros...` | modelo, wiring, copiar/abrir link e idioma pt-BR |
| Não lidas | `não lidas do título mostram o badge...` | aparece, limpa ao abrir, volta a zero |
| Download | `download só salva após confirmação...` | confirmação, caminho escolhido, cancelar sem gravar |
| Avançar/Voltar | `avançar e voltar acompanham o histórico...` | `pushState` da SPA, estados habilitado/desabilitado |
| Controles | `zoom, mudo e link do cabeçalho...` | zoom/mudo/copiar link/título, ordem de Tab, 900/1280 px, log sem query |
| Última sala | `reabre na última sala (sem query/hash)...` | `config.json` só com pathname, relançamento restaura o `src` |
| Limpar sessão | `limpar sessão apaga só a partição do Chat...` | cookies/storage do Chat apagados, os do Hub intactos, último caminho zerado, guest recriado |

Rodar:

```powershell
cd kolnd-hub
npm run test:e2e -- chat.spec.ts
```

### O que o E2E NÃO prova (validação manual)

Áudio real de microfone/caixa, vídeo, conteúdo capturado na tela, prompt de
permissão do Windows, diálogos nativos de salvar/confirmação, notificação
nativa e clique nela, comportamento em DPI/monitores diferentes e o menu
nativo/sublinhado visual da ortografia. Isso exige o checklist abaixo em uma
máquina real.

## Checklist manual

- [ ] Login pelo Discord dentro do Chat, incluindo o retorno ao site.
- [ ] Entrar em uma sala de voz; trocar de aba do Hub; minimizar para a
      bandeja; confirmar áudio contínuo e que o usuário não aparece como
      ausente.
- [ ] Compartilhar a tela primária, um monitor secundário e uma janela; com e
      sem áudio do sistema; cancelar o seletor.
- [ ] Tela cheia de um vídeo/chamada; sair com Esc e com o controle do site.
- [ ] Copiar/colar texto no chat, copiar link da sala e abrir link externo.
- [ ] Receber uma notificação com o Chat em segundo plano e clicar nela.
- [ ] Download de um arquivo compartilhado: confirmar, salvar e cancelar.
- [ ] Forçar offline (desligar a rede) e voltar; matar o renderer do guest pelo
      Gerenciador de Tarefas e usar **Reiniciar Chat**.
- [ ] Reiniciar o Hub e confirmar o retorno à última sala.
- [ ] **Mais opções → Limpar sessão do Chat**, confirmar que o login cai e que
      as outras páginas do Hub continuam com a sessão normal.
- [ ] Testar em DPI 100% e 150%, com dois monitores se possível.
- [ ] Com leitor de tela (NVDA/Narrator): nome “Chat do Go Live”, anúncios de
      carregando/erro/offline, “Link copiado”, zoom e “Áudio
      silenciado/ativado”, além de “Chat, N não lidas” na topbar.

## Limitações conhecidas

- **Site de terceiros**: o Go Live pode mudar rotas, nomes de título ou usar
  anti-bot (Cloudflare Turnstile/GTM). Se o login falhar, o problema pode estar
  no site ou no user agent `Electron/28.x`; não é bug comprovado do Hub e só
  deve ser investigado com sintoma real. A heurística de sala
  (`/rooms`, `/room`, `/watch`, `/stream`, `/cam`) pode deixar de confirmar a
  saída se as rotas mudarem — nunca bloqueia a navegação do site.
- **Tela cheia**: não há botão flutuante do Hub no Electron 28 (a superfície do
  `<webview>` cobre o HTML do embedder). Saída pelo Esc ou controle do site.
- **Áudio de tela**: o loopback (`audio: 'loopback'`) só existe no Windows no
  Electron 28; em outra plataforma o checkbox não aparece.
- **Page Visibility**: com a janela oculta/minimizada o guest vê `hidden`,
  embora timers/mídia continuem ativos. Algum recurso do site pode usar isso
  para indicar ausência; não há como forçar `visible` nesse estado.
- **Notificação nativa**: o Hub não intercepta o clique; o Windows pode não
  trazer a janela para frente.
- **Confirmação de saída**: `isCurrentlyAudible()` pode ser falso com o usuário
  mudo; o caminho de sala é o sinal primário e uma sala silenciosa fora das
  rotas conhecidas pode não ser detectada.
- **Downloads**: limite de 200 MB, sem retomada, sem download automático e sem
  abrir o arquivo ao concluir.
- **E2E**: depende de rede e do site real; falhas externas devem ser separadas
  de regressão do Hub, sem mascarar com retry.
- **Última sala**: o pathname pode identificar uma sala privada no
  `config.json` local (por isso nunca inclui query/hash e fica só na máquina).
- **Notificações/áudio/tela** não são provados pelo E2E; ver checklist manual.
