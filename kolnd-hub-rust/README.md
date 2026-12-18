# Kolnd Hub — Rust/Tauri 2

Novo aplicativo do Kolnd Hub para Windows, com backend em Rust e janela WebView2
(Tauri 2). O frontend atual é **vanilla ESM sem dependências** (`.mjs` + CSS puro
com tokens), em `src/`; o entrypoint empacotado (`frontendDist`) fica em `dist/`,
com `dist/src/` mantido como cópia sincronizada de `src/`.

## Estrutura do frontend

| Caminho                        | Conteúdo                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------- |
| `dist/index.html`              | Entrypoint do frontend (carrega CSS de `./src/...`, shell e `./app.mjs`)                       |
| `dist/app.mjs`                 | Shell: titlebar, topbar, mega menu, busca global, ajuda, banner e telas                        |
| `dist/app.css`                 | Layout do shell (altura total, área principal rolável, mega menu)                              |
| `dist/src/`                    | Cópia sincronizada de `src/` embutida no build de produção (`frontendDist`)                    |
| `src/styles/`                  | Tema base (Inter offline, tokens, reset, foco, reduced motion)                                 |
| `src/components/`              | Componentes base (Button, Modal, Toast, SearchInput, ErrorState, ActionHelp)                   |
| `src/navigation/`              | Topbar, mega menu, busca global e helpers de navegação                                         |
| `src/screens/`                 | Telas Biblioteca, Chat, Meu PC (`inicializacao`), IA, Organizador, Configurações e Big Picture |
| `src/screens/*/*-preview.html` | Smokes manuais isolados de cada tela/componente                                                |

O shell carrega os módulos de `src/` via ES modules nativos, sem bundler e sem
npm/Node.js no fluxo de desenvolvimento.

## Rodar o app completo em desenvolvimento (Tauri + servidor dev)

O `tauri.conf.json` usa `devUrl: "http://localhost:1420"` e `frontendDist: "dist"`.
Em desenvolvimento, o Tauri carrega a janela a partir dessa URL; portanto suba
primeiro o servidor estático que expõe `dist/` e `src/`:

### 1. Terminal 1 — servidor de desenvolvimento do frontend

Na pasta `kolnd-hub-rust/`:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\serve-dev.ps1
```

O script (PowerShell 5.1/7, sem dependências) escuta apenas em `localhost` na
porta `1420` (ajustável com `-Port`), serve `dist/` na raiz e `src/` em `/src/`,
e responde ES modules com `Content-Type: text/javascript; charset=utf-8`.
Mantenha esse terminal aberto enquanto testa o app.

### 2. Terminal 2 — aplicativo Tauri em modo de desenvolvimento

Em outro terminal, também em `kolnd-hub-rust/`:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-dev.ps1
```

O script sobe o servidor dev em segundo plano (reutilizando um já ativo), prepara
a toolchain Rust GNU/MSYS2 e o staging do Absolem e executa
`cargo run --package kolnd-hub --locked`; a janela do Tauri abre carregando
`http://localhost:1420/` (UI real do frontend) e o servidor é encerrado ao sair.
Se preferir rodar separadamente com o ambiente já configurado:

```powershell
cargo run --package kolnd-hub --locked
```

### 3. Testar apenas a UI no navegador (opcional)

Com o servidor do passo 1 rodando, abra `http://localhost:1420/`. Sem o runtime
do Tauri, os comandos IPC não existem e as telas mostram seus estados de erro/
indisponível, mas a navegação, o tema, o mega menu, a busca (`/`) e a ajuda
contextual funcionam para inspeção visual.

## Mapeamento de URLs do `serve-dev.ps1`

| URL requisitada   | Arquivo servido                                  |
| ----------------- | ------------------------------------------------ |
| `/`               | `dist/index.html`                                |
| `/<arquivo>`      | `dist/<arquivo>` (ex.: `/app.mjs`)               |
| `/dist/<arquivo>` | `dist/<arquivo>`                                 |
| `/src/<arquivo>`  | `src/<arquivo>` (módulos ESM, CSS, fontes, sons) |

Arquivos inexistentes retornam `404`; métodos diferentes de `GET`/`HEAD`
retornam `405`; travessia de diretório (`..`, `\`, `:`) é bloqueada.

## Comportamento atual e limitações conhecidas

- Telas **Biblioteca**, **Chat**, **Meu PC**, **IA**, **Organizador** e **Configurações** são
  criadas sob demanda na primeira navegação e mantidas montadas (o Chat desativa
  `setPageActive(false)` e oculta o WebView nativo ao sair). Falhas síncronas de
  criação ou rejeições de `start()` não são silenciadas: o host da página recebe
  um `ErrorState` (`role="alert"`) com "Tentar novamente"
  (`src/navigation/shellErrors.mjs`). Meu PC e Configurações exibem placeholder
  acessível (`role="status"`/`aria-busy`) enquanto o IPC carrega cada aba e
  `ErrorState` com retry quando a carga falha.
- O frontend usa `src/test/fakeDom.mjs` (fake DOM próprio, sem jsdom) nos testes
  de fluxo das telas; a suíte roda com `node --test kolnd-hub-rust/src` e a
  cobertura com `node --test --experimental-test-coverage kolnd-hub-rust/src`.
- A entrada **Ferramentas** do mega menu (`dashboard`) ainda não tem tela
  própria no frontend web; exibe um aviso dentro do shell. O **Organizador**
  (Kanban) tem página própria (`#page-organizador`, botão na topbar, item no
  mega menu, busca e controle local `page.open: 'organizador'`): 17 canais IPC
  `organizador_*` (`src-tauri/src/organizador/`), evento
  `organizador:changed`, persistência em `%APPDATA%\kolnd-hub\organizador.json`
  (fora do `ConfigStore`) e frontend em `src/screens/organizer/`.
- A sub-aba **Absolem** usa o backend Rust (`app_launch`, `app_stop`,
  `app_status`, evento `app:status`): o executável é resolvido em
  `programs/Absolem/Absolem.exe` a partir dos recursos/instalação do Hub (ou
  staging de desenvolvimento), sem aceitar caminho arbitrário do renderer. O
  Absolem empacotado pede elevação (`requireAdministrator`): o backend aciona o
  UAC via `ShellExecuteEx runas` e cancelamento vira erro amigável. Pendências
  de paridade: servidor local de controle (pipe/token) e detecção de instância
  aberta fora do Hub.
- A sub-aba **OpenCode** usa o terminal integrado (PowerShell em ConPTY/Job
  Object) com comandos `kolnd_ia_*` assíncronos (`spawn_blocking`), eventos
  `kolnd-ia:data/status/exit/log`, digitação, colagem, redimensionamento e
  logs em tempo real; o processo não é encerrado por timeout e é finalizado no
  `Parar`/shutdown do Hub. A grade de caracteres usa a caixa de conteúdo real
  da fonte monoespaçada (15 px em Consolas 13 px) com BCE e cursor desenhado,
  sem faixas/artefatos na TUI. **API do OpenCode e código de início**: campos
  persistidos em `prefs.json` (`opencodeApi`/`startupCommand`), validados no
  backend (`kolnd_ia_set_startup`, Task 04) e aplicados no `start`
  (`OPENCODE_CONFIG_CONTENT` no ambiente do processo; com API definida a
  OpenCode roda com `--standalone` para usar a configuração na sessão, e o
  código é digitado no PowerShell antes dela); o botão **Reiniciar** no
  cabeçalho faz stop + start aplicando as preferências atuais. **Tela cheia** do terminal: botão "Tela cheia"/
  "Sair da tela cheia", F11 alterna e Esc sai; overlay cobre o shell (que fica
  `inert`/`aria-hidden`), o PTY recebe `resize` ao entrar/sair e o comando
  `kolnd_ia_fullscreen_set` coloca a janela em tela cheia real guardando e
  restaurando snapshot (posição/tamanho/maximizado) — sem sobrepor o Big
  Picture. **Pasta de trabalho** configurável: botão "Escolher local" abre o
  seletor nativo (`IFileOpenDialog`/`FOS_PICKFOLDERS` via FFI COM em
  `spawn_blocking`), o backend valida (absoluto, existente, diretório),
  persiste em `%APPDATA%\kolnd-hub\kolnd-ia\prefs.json` e inicia o PTY com
  `lpCurrentDirectory` igual à pasta (fallback para `%USERPROFILE%` com aviso
  amigável se sumir); "Restaurar padrão" limpa a preferência e trocar com o
  terminal rodando oferece "Reiniciar agora" sem matar o processo em silêncio.
  Comandos: `kolnd_ia_cwd_get`, `kolnd_ia_pick_cwd`, `kolnd_ia_cwd_reset`,
  `kolnd_ia_fullscreen_set`.
  **API/código e reinício**: a sub-aba tem os campos "API do OpenCode"
  (referência `provedor/modelo` ou objeto JSON de configuração, limite 2000
  caracteres) e "Código executado ao iniciar" (linha única no PowerShell,
  limite 1000), persistidos em `%APPDATA%\kolnd-hub\kolnd-ia\prefs.json`
  (`opencodeApi`/`startupCommand`) via `kolnd_ia_startup_get` e
  `kolnd_ia_set_startup({ args: { api, startup } })` — validação Task 04,
  `spawn_blocking`, `IpcFlowState` e respostas pt-BR. No `start`, o backend
  passa `OPENCODE_CONFIG_CONTENT` no bloco de ambiente do `CreateProcessW`
  (nunca na linha de comando), executa o código de início no PTY e, quando há
  API configurada, inicia `opencode --standalone` (servidor privado da sessão
  para aplicar a configuração); sem API usa `opencode` normal. O botão
  **Reiniciar** fica visível no cabeçalho e faz stop + start aplicando
  pasta/API/código atuais; alterações com o terminal rodando mostram
  "Reiniciar agora" sem derrubar o processo em silêncio.
- A janela usa titlebar custom de 40 px (`src/components/titlebar.mjs`), pois
  abre sem decorações nativas (`decorations: false`): marca, região arrastável e
  controles Minimizar, Maximizar/Restaurar e Fechar via comandos Tauri
  (`window_minimize`, `window_toggle_maximize`, `window_start_dragging`,
  `window_close`). Fechar passa pelo `CloseRequested` e oculta para a bandeja.
- `withGlobalTauri: true` e a capability inline `main-window-events` (janela
  `main`, permissões `core:event:allow-listen` e `core:event:allow-unlisten`)
  habilitam `window.__TAURI__.event.listen` e o `unlisten` devolvido por ele,
  usados pelos eventos do backend; comandos IPC via
  `__TAURI__.core.invoke`/`__TAURI_INTERNALS__.invoke` seguem funcionando
  normalmente.
- **Eventos compatíveis com o preload do Electron**: `src-tauri/src/events.rs`
  centraliza os 27 canais `app:status-changed`, `app:output`,
  `chat:display-request`, `chat:unread`, `chat:whatsapp-unread`,
  `saude-windows:progress`, `saude:open`, `analise-espaco:progress`,
  `winget:upgrade-progress`, `speedtest:progress`, `hwmon:update`,
  `display:change-reverted`, `hud:status`, `hud:update`, `focus:changed`,
  `game-suspension:change`, `programas:progress`, `uninstall:progress/log/complete`,
  `benchmark:progress`, `benchmark:stress-progress`, `firstRun:progress/log/complete`,
  `organizador:changed` e `bigPicture:enter-requested`. A emissão usa
  `window::main_window` + `emit_to("main", ...)`; os comandos `events_emit_*`
  (todos registrados em `main.rs`) são `async` + `spawn_blocking`, conferem
  `IpcFlowState`, validam o payload com as regras da Task 04 e respondem
  `IpcResponse` pt-BR. Os fluxos que já tinham nome próprio (`system:hwmon`,
  `system:speedtest-progress`, `system:display-reverted`, `first_run:*`,
  `app:status`, `big-picture:enter-requested`) continuam emitindo o nome antigo
  e também o alias do Electron; `--bigpicture` e o atalho global publicam
  `bigPicture:enter-requested`. Eventos cujo fluxo nativo ainda não existe no
  Hub Rust (`saude:open`, `analise-espaco:progress`, `game-suspension:change`,
  `focus:changed`, `app:output`) ficam disponíveis pelos comandos de emissão.
- **Big Picture** está disponível na topbar (botão "Big Picture"), no mega menu
  (Ações) e pelo atalho global (seção Atalhos das Configurações) ou por
  `?bigpicture=1`/`--bigpicture`. O backend Rust (`src-tauri/src/big_picture.rs`
  e `ipc/big_picture.rs`) lista os monitores reais do Windows, guarda o
  snapshot da janela e entra/sai em tela cheia no monitor resolvido
  (preferido → primário → primeiro), restaurando a janela ao sair; o atalho
  alterna o modo (entra/sai) e o frontend reage aos eventos
  `big-picture:entered/exited/fullscreen-changed`. O overlay tem carrossel dos
  jogos da biblioteca com capas/ícones do backend, navegação por teclado e
  gamepad (Gamepad API, degradação sem controle), iniciar/encerrar jogo focado,
  indicador de execução, tela de opções (monitor, botão do HUD 0..15, sons) com
  preferências persistidas via `big_picture_set_prefs`, trap de foco e regiões
  vivas. O fundo em tela cheia replica o Electron: arte do jogo em foco
  desfocada/ampliada cobrindo a tela (capa com blur 2 px/opacidade 85%/escala
  1.02; ícone com blur 34 px/opacidade 35%/escala 1.15; sem arte, gradiente da
  superfície), troca suave/determinística ao mudar o foco e scrims de leitura
  (gradiente vertical topo/base + vinheta radial) com `aria-hidden`. Em relação
  ao Electron ficaram simplificados: transição CSS leve (sem
  WebGL/partículas/captura), SFX sintetizados via WebAudio, sem banners online
  da Steam, menu de opções sem ações de energia/banner e sem toggle do HUD.
  Detalhes em `src/screens/bigPicture/README.md`.
- **Configurações** tem 4 abas (Geral, Atalhos, Registro de uso e Zona de
  perigo) com visual alinhado à identidade do Electron: cabeçalho hero com
  ícone/sobrancelha, abas com ícones e indicador ativo (tom de perigo na aba
  destrutiva), cards com título/descrição, switches estilizados, botões com
  estados hover/foco/disabled/ocupado ("Salvando…"), zona de perigo destacada
  em tom de perigo e layout responsivo (1280/900 px), mantendo
  roles/aria/contraste AA e `prefers-reduced-motion`. Kloud Games e modo foco
  foram removidos do app Rust (config legada migrada para as 11 chaves atuais;
  atalhos globais só de HUD e Big Picture; desinstalação Hub-only).
- **Build de produção**: o binário release (`target/release/Kolnd Hub.exe`) e o
  instalador NSIS (`target/release/bundle/nsis/Kolnd Hub_1.5.0_x64-setup.exe`)
  embutem todo o conteúdo de `dist/` (incluindo `dist/src/` e `dist/hud.html`), então o app roda
  sem `serve-dev.ps1`/`devUrl`. Ao alterar `src/`, sincronize `dist/src/` antes
  de gerar o build. `scripts/build-installer.ps1 -SkipAbsolemSync` compila com
  `@tauri-apps/cli@2.13.1 build --no-sign` e injeta o hook NSIS do usuário;
  depois do rebuild, regenere `SHA-256SUMS` com `scripts/gen-sha256sums.ps1`.

## Paridade com o Electron / limitações conhecidas

O Hub Rust cobre o fluxo principal do Electron: navegação, titlebar custom,
busca/ajuda, Biblioteca (cards, importação Steam/Epic/Minecraft, edição,
`I CAN RUN?` com base local), Chat (Go Live/WhatsApp em WebViews isolados,
não lidas/badge/som, erros/offline/recarga/limpar sessão, zoom/mudo), Meu PC
(11 abas — Início, Vídeo e energia editável, Atualizações do winget com
lista/fila/cancelamento/logs, Programas com desinstalação confirmada e retry
elevado, Rede/DNS com teste de conexão/ranking DNS, aplicar/desfazer DNS via
UAC único e teste de velocidade sob demanda via Cloudflare Speed,
Memória com limpeza automática programável — padrão ativada a cada 10 min,
1–60 min, somente trim sem UAC, preferência em
`%APPDATA%\kolnd-hub\system\ram-auto.json`, evento `system:ram-auto` —, entre
outras), Configurações (4 abas), IA (Absolem via `app_launch` com UAC e
terminal OpenCode em PTY real), atualizações, Big Picture e desinstalação. As
pendências de paridade, em ordem de prioridade, são:

| Área                             | O que ainda falta/difere do Electron                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organizador / Absolem            | Organizador Kanban implementado como página própria (tarefas, frentes, marcos, plano diário e revisões; `organizador_*`, evento `organizador:changed`, arquivo próprio). Diferenças: drag-and-drop insere no fim da coluna (posições intermediárias via "Mover para…"); sem histórico em lista de planos/revisões anteriores; `absolem` continua abrindo IA > Absolem.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Controle local / Absolem externo | Sem servidor local/pipe com token, comandos de UI remotamente (`hubUiCommand`/`page.open`) nem detecção do Absolem aberto fora do Hub (só o processo lançado pelo Hub é monitorado).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Chat                             | `chatMedia.mjs` (mic/câmera permissões/seletor de fontes) tem backend e testes mas não está montado na tela; faltam Voltar/Avançar, copiar link da sala, confirmação ao recarregar/sair de sala, ligar na tela o toggle/contador do bloqueador de anúncios e as prefs do WhatsApp (backend pronto: `chat_get_preferences`, `chat_set_adblock`, `chat_set_whatsapp_prefs`, `chat_adblock_stats`, `chat_clear_session` só `persist:golive` e `window_set_full_screen`; eventos `chat:display-request`/`chat:respond-display-request` e `chat:whatsapp-unread` com `increased`/`focused`; preferências em `%APPDATA%\kolnd-hub\chat\prefs.json`). O wry não liga automaticamente o `getDisplayMedia` do guest ao seletor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Primeira execução                | Backend completo com os 5 canais IPC (`first_run_check`, `first_run_mark_complete`, `first_run_start`, `first_run_cancel`, `first_run_retry_kloud_games`; todos `async` + `spawn_blocking`, `IpcFlowState`, validação Task 04 e `IpcResponse` pt-BR), eventos `first_run:progress`/`log`/`complete` emitidos para a janela principal (`window::main_window`) e snapshot do fluxo em `%APPDATA%\kolnd-hub\first-run\state.json` (fora do `ConfigStore`). Etapas `check → python → kloud-games → programs → finalize`; cancelamento cooperativo entre etapas; falha do Kloud Games é não fatal e o retry roda só essa etapa. Ainda não há tela de primeira execução no frontend (`?first-run=1`); o deploy de Programas segue `Skipped` e a instalação real do Kloud Games é `Failed` não fatal (sem MSI embutido nesta build). |
| Telemetria / Diagnóstico        | Backend completo dos canais de Telemetria (preferências locais em `%APPDATA%\kolnd-hub\telemetry.json` com escrita atômica, fila em memória com teto/retry/rate limit, normalização whitelist de eventos/erros/feedbacks; `telemetry_get_preferences/set_preferences/clear_local/enqueue_event/send_error/send_feedback/refresh_remote`) — **sem envio remoto nesta versão** (o `apiKey` nunca sai do backend; `refresh_remote` devolve `{config:null,license:null}`; `send_error`/`send_feedback` validam consentimento/rate limit e informam que o envio remoto está desativado), Diagnóstico sanitizado (`diagnostic_export` copia versões, contagens do store e últimas 200 linhas dos logs para a área de transferência, sem comandos/cwd/URLs/nomes de jogos, com redação de segredos) e Relatório de hardware (`hardware_report_export` abre diálogo nativo de salvar e grava TXT/JSON com aviso de sanitização e redação em duas camadas de dados pessoais; discos via saúde básica sem UAC). Todos `async` + `spawn_blocking`, `IpcFlowState` e validação Task 04. A tela de Configurações ainda não expõe botões para eles. |
| HUD / Monitor                    | HUD tem janela de sobreposição própria (`label: hud`, `dist/hud.html`) transparente, sempre no topo, sem foco e com clique atravessando; exibe FPS/frametime/processo (ou `—` + motivo) e itens selecionáveis (CPU/GPU/RAM/hora) a partir de `hud.items` (`kolnd_ia_*` não; `system_hud_config_set` aceita `items` parcial e o overlay aplica em tempo real, com recriação reaplicando a configuração salva). Ocultar/atalho global destrói a janela (sem fantasma) e o hotkey sincroniza o estado real via `system_hud_status`; mudar de aba oculta o preview in-page e o Big Picture reconcilia a janela. PresentMon 2.6.0 e PawnIO estão embarcados em `resources/{fps,pawnio}` (bundle.resources) e a captura real é ativada por UAC único (`system_hud_fps_activate`, supervisor protegido em `%ProgramData%\Kolnd Hub\capture` com ACL+SHA-256) — a validação manual com UAC aprovado fica pendente. O Monitor cobre CPU/RAM/disco/GPU/rede (bytes/s)/processos (memória/CPU aproximada)/sensores PawnIO, gráficos SVG ao vivo, pausa e retry; a GPU usa a fonte confiável do Windows (registro filtrado sem adaptadores virtuais/Parsec, prioridade NVIDIA > AMD > Intel > outros), % de uso/VRAM/temperatura via NVML em modo usuário (mostra "indisponível" quando não há leitura) e VRAM total de `qwMemorySize`. Faltam toggle do HUD pelo Big Picture e métricas elevadas de temperatura/voltagem/clocks/potência sem PawnIO ativo. |
| Configurações                    | O visual foi polido (hero, abas com ícones, cards, switches, responsivo, zona de perigo) e o escopo é 4 abas (Kloud Games e modo foco removidos). Faltam seções Desempenho (suspender durante jogo), Notificações nativas de crash, Gerenciador de títulos, Acesso remoto e Backup/restauração de configuração. Telemetria remota é ausência intencional (sem coleta remota).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Suspensão de jogos               | `gameSuspension` só existe no schema/migração (sem backend/UI).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Novidades                        | Sem modal/botão "Novidades" nem registro da última versão vista (o banner de atualização existe).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Big Picture                      | Fundo em tela cheia com arte do foco (capa → ícone → gradiente) desfocada + scrims e crossfade igual ao Electron; faltam banners online do jogo, transição WebGL/partículas/captura (hoje fade/zoom CSS), SFX WebAudio sintetizados e menu sem toggle do HUD, desligar PC, fechar Hub ou definir/remover banner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Biblioteca                       | Faltam Saúde da biblioteca, seleção/remoção em lote, selo/filtro de `.exe` ausente, filtros por origem/ordenação, cancelar importação com progresso, benchmark como desempate no `I CAN RUN?` e extração/busca automática de ícone/capa (hoje há ícone SVG gerado e mídia manual).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Meu PC                           | Rede/DNS implementado com paridade de canais (`rede_dns_status/test/apply/undo`; leitura sem UAC, teste TCP/DNS neutro, backup local em `%APPDATA%\kolnd-hub\system\rede-dns.json`, aplicar/desfazer com UAC único, virtuais ignorados); Programas tem no backend os canais `programas_list`, `programas_uninstall` (lote de até 50, sequencial), `programas_uninstall_one`, `programas_residues`, `programas_delete_residues` e o evento `programas:progress` (enumeração das 4 hives, re-resolução do id opaco, bloqueio de Hub/Kloud/interpretadores/`C:\Windows`, cache só em memória para resíduos); a tela ainda desinstala um item por vez e não tem UI de resíduos/lote; Vídeo e energia permitem resolução/taxa/escala (com confirmação em 10 s e reversão automática), plano de energia e desligamento programado (1–1440 min via `system_power_schedule_shutdown`, cancelar via `shutdown /a`, deadline local em `%APPDATA%\kolnd-hub\system\power.json` e contador regressivo), mas não HDR/brilho; limpeza só de temp >24h; sem caches de jogos, análise de espaço, prontidão para streaming ou cancelar o benchmark em andamento. O teste de estresse contínuo tem backend completo (canal `benchmark:stress-*` em `src-tauri/src/benchmark/stress.rs`, filhos em modo worker do próprio executável, watchdog de ack de 10 s, evento `benchmark:stress-progress` a cada 500 ms), mas ainda sem botões na tela de Benchmark. Saúde tem os canais de Saúde do Windows (`saude_windows_start/status/cancel` + evento `saude-windows:progress`, DISM/SFC com UAC único e cancelamento entre estágios), Saúde dos discos (`saude_discos_get/refresh`, SMART só com UAC explícito e cache em memória de 60 s) e Tendência/alertas (`saude_tendencia_*`, arquivos próprios em `%APPDATA%\kolnd-hub\saude\`; avaliação de limites pronta, sem notificação nativa do Windows nem amostrador automático de 30 min em background). O teste de velocidade usa Cloudflare Speed sob ação explícita (sem salvar em disco) e a limpeza automática de RAM usa só trim sem UAC (intervalo de 1–60 min; primeira execução após o intervalo).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Ferramentas / extras             | Página Ferramentas é placeholder (sem dashboard de apps do ecossistema, iniciar/parar/logs ou seções); o checklist pré-jogo tem backend completo (`prejogo_check`/`prejogo_open_settings`, probes somente leitura, cache de 30 s e abertura `ms-settings:` da whitelist), ainda sem tela no frontend; sem backup de config ou limpeza de cache de jogos.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Pendências de validação manual (não bloqueiam o build): aprovar o UAC único do
Absolem (`app_launch`) e da captura de FPS do HUD (`system_hud_fps_activate`,
PresentMon/PawnIO elevados), testar a desinstalação real e o UAC de programas,
e revisar a acessibilidade com NVDA/teclado em janela real. O servidor local de
controle/pipe com token e a integração de `chatMedia` na tela continuam
pendentes de tasks próprias.
