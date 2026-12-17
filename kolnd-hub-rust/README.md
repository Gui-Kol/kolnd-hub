# Kolnd Hub — Rust/Tauri 2

Novo aplicativo do Kolnd Hub para Windows, com backend em Rust e janela WebView2
(Tauri 2). O frontend atual é **vanilla ESM sem dependências** (`.mjs` + CSS puro
com tokens), em `src/`, e o entrypoint de desenvolvimento fica em `dist/`.

## Estrutura do frontend

| Caminho                         | Conteúdo                                                                 |
| ------------------------------- | ------------------------------------------------------------------------ |
| `dist/index.html`               | Entrypoint do frontend (carrega CSS de `src/`, shell e `./app.mjs`)        |
| `dist/app.mjs`                  | Shell: topbar, mega menu, busca global, ajuda contextual, banner e telas |
| `dist/app.css`                  | Layout do shell (altura total, área principal rolável, mega menu)        |
| `src/styles/`                   | Tema base (Inter offline, tokens, reset, foco, reduced motion)            |
| `src/components/`               | Componentes base (Button, Modal, Toast, SearchInput, ErrorState, ActionHelp) |
| `src/navigation/`               | Topbar, mega menu, busca global e helpers de navegação                    |
| `src/screens/`                  | Telas Biblioteca, Chat, Meu PC (`inicializacao`), IA e Configurações       |
| `src/screens/*/*-preview.html`  | Smokes manuais isolados de cada tela/componente                           |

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
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-dev.ps1
```

O script prepara a toolchain Rust GNU/MSYS2 e o staging do Absolem e executa
`cargo run --package kolnd-hub --locked`; a janela do Tauri abre carregando
`http://localhost:1420/` (UI real do frontend). Se preferir rodar o cargo
diretamente com o ambiente já configurado:

```powershell
cargo run --package kolnd-hub --locked
```

### 3. Testar apenas a UI no navegador (opcional)

Com o servidor do passo 1 rodando, abra `http://localhost:1420/`. Sem o runtime
do Tauri, os comandos IPC não existem e as telas mostram seus estados de erro/
indisponível, mas a navegação, o tema, o mega menu, a busca (`/`) e a ajuda
contextual funcionam para inspeção visual.

## Mapeamento de URLs do `serve-dev.ps1`

| URL requisitada      | Arquivo servido                        |
| --------------------- | -------------------------------------- |
| `/`                   | `dist/index.html`                      |
| `/<arquivo>`          | `dist/<arquivo>` (ex.: `/app.mjs`)     |
| `/dist/<arquivo>`     | `dist/<arquivo>`                       |
| `/src/<arquivo>`      | `src/<arquivo>` (módulos ESM, CSS, fontes, sons) |

Arquivos inexistentes retornam `404`; métodos diferentes de `GET`/`HEAD`
retornam `405`; travessia de diretório (`..`, `\`, `:`) é bloqueada.

## Comportamento atual e limitações conhecidas

- Telas **Biblioteca**, **Chat**, **Meu PC**, **IA** e **Configurações** são
  criadas sob demanda na primeira navegação e mantidas montadas (o Chat desativa
  `setPageActive(false)` e oculta o WebView nativo ao sair).
- A entrada **Ferramentas** do mega menu (`dashboard`) ainda não tem tela
  própria no frontend web; exibe um aviso dentro do shell.
- O Absolem é iniciado por um backend futuro (`app_launch`); enquanto isso, o
  gancho `onLaunchAbsolem` não é ligado e a página IA exibe o erro acessível de
  integração indisponível ao tentar iniciar.
- Alguns eventos Tauri do frontend (`listenTauriEvent`) usam
  `window.__TAURI__.event.listen`, que depende de `withGlobalTauri`/camada de
  eventos; comandos IPC via `__TAURI_INTERNALS__.invoke` funcionam normalmente.
- O build de produção (`frontendDist: "dist"`) ainda não empacota `src/` dentro
  de `dist/`; a execução completa da UI nesta etapa é via devUrl/servidor dev.
