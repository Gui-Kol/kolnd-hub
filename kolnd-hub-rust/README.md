# Kolnd Hub — Rust/Tauri 2

Novo aplicativo do Kolnd Hub para Windows, com backend em Rust e janela WebView2
(Tauri 2). O frontend atual é **vanilla ESM sem dependências** (`.mjs` + CSS puro
com tokens), em `src/`, e o entrypoint de desenvolvimento fica em `dist/`.

## Estrutura do frontend

| Caminho                        | Conteúdo                                                                          |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `dist/index.html`              | Entrypoint do frontend (carrega CSS de `src/`, shell e `./app.mjs`)               |
| `dist/app.mjs`                 | Shell: titlebar, topbar, mega menu, busca global, ajuda, banner e telas           |
| `dist/app.css`                 | Layout do shell (altura total, área principal rolável, mega menu)                 |
| `src/styles/`                  | Tema base (Inter offline, tokens, reset, foco, reduced motion)                    |
| `src/components/`              | Componentes base (Button, Modal, Toast, SearchInput, ErrorState, ActionHelp)      |
| `src/navigation/`              | Topbar, mega menu, busca global e helpers de navegação                            |
| `src/screens/`                 | Telas Biblioteca, Chat, Meu PC (`inicializacao`), IA, Configurações e Big Picture |
| `src/screens/*/*-preview.html` | Smokes manuais isolados de cada tela/componente                                   |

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

- Telas **Biblioteca**, **Chat**, **Meu PC**, **IA** e **Configurações** são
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
  própria no frontend web; exibe um aviso dentro do shell.
- A sub-aba **Absolem** usa o backend Rust (`app_launch`, `app_stop`,
  `app_status`, evento `app:status`): o executável é resolvido em
  `programs/Absolem/Absolem.exe` a partir dos recursos/instalação do Hub (ou
  staging de desenvolvimento), sem aceitar caminho arbitrário do renderer. O
  Absolem empacotado pede elevação (`requireAdministrator`): o backend aciona o
  UAC via `ShellExecuteEx runas` e cancelamento vira erro amigável. Pendências
  de paridade: aba Kanban/Organizador, servidor local de controle
  (pipe/token) e detecção de instância aberta fora do Hub.
- A sub-aba **OpenCode** usa o terminal integrado (PowerShell em ConPTY/Job
  Object) com comandos `kolnd_ia_*` assíncronos (`spawn_blocking`), eventos
  `kolnd-ia:data/status/exit/log`, digitação, colagem, redimensionamento e
  logs em tempo real; o processo não é encerrado por timeout e é finalizado no
  `Parar`/shutdown do Hub.
- A janela usa titlebar custom de 40 px (`src/components/titlebar.mjs`), pois
  abre sem decorações nativas (`decorations: false`): marca, região arrastável e
  controles Minimizar, Maximizar/Restaurar e Fechar via comandos Tauri
  (`window_minimize`, `window_toggle_maximize`, `window_start_dragging`,
  `window_close`). Fechar passa pelo `CloseRequested` e oculta para a bandeja.
- `withGlobalTauri: true` e a capability inline `main-window-events` (janela
  `main`, permissões `core:event:allow-listen` e `core:event:allow-unlisten`)
  habilitam `window.__TAURI__.event.listen`/`unlisten` usados pelos eventos do
  backend; comandos IPC via `__TAURI__.core.invoke`/`__TAURI_INTERNALS__.invoke`
  seguem funcionando normalmente.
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
  vivas. Em relação ao Electron ficaram simplificados: transição CSS leve (sem
  WebGL/partículas/captura), SFX sintetizados via WebAudio, menu de opções sem
  ações de energia/banner e sem toggle do HUD. Detalhes em
  `src/screens/bigPicture/README.md`.
- O build de produção (`frontendDist: "dist"`) ainda não empacota `src/` dentro
  de `dist/`; a execução completa da UI nesta etapa é via devUrl/servidor dev.
