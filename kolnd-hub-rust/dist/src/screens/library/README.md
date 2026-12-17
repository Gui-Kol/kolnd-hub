# Tela Dashboard / Biblioteca de jogos (Task 12)

Tela do novo Hub em vanilla ESM sem dependências (mesma decisão das Tasks 08–11),
consumindo os componentes base (`Button`, `Modal`, `Toast`, `ErrorState`,
`SearchInput`) e os tokens do tema. O backend Rust fica em
`src-tauri/src/ipc/games.rs` + `src-tauri/src/games/`.

## Arquivos

| Arquivo                      | Conteúdo                                                     |
| ---------------------------- | ------------------------------------------------------------ |
| `libraryScreen.mjs`          | Helpers puros + `createLibraryScreen` (controlador da tela)  |
| `libraryScreen.css`          | Estilos com tokens da Task 08 + classes dos componentes base |
| `libraryScreen.test.mjs`     | Testes de lógica pura (`node --test`, sem DOM)               |
| `libraryScreen-preview.html` | Smoke manual com `invoke` mockado (sem Tauri)                |
| `README.md`                  | Este documento                                               |

Dependências de estilo: `../../styles/index.css`, `../../components/button.css`,
`../../components/modal.css`, `../../components/toast.css`,
`../../components/searchInput.css`, `../../components/errorState.css`,
`../../components/actionHelp.css` (nesta ordem), antes de `libraryScreen.css`.

## Uso

```js
import { createLibraryScreen } from './screens/library/libraryScreen.mjs'

const screen = createLibraryScreen({
  doc: document,
  win: window,
  container: document.getElementById('app'),
  // invoke é opcional: sem ele, tenta `window.__TAURI__.core.invoke` ou
  // `window.__TAURI_INTERNALS__.invoke` (Tauri 2)
  invoke: (command, args) => window.__TAURI__.core.invoke(command, args)
})

screen.getElement() // raiz <section class="kolnd-library">
screen.load() // recarrega jogos/execução/mídias
screen.refresh() // alias de load
screen.destroy() // remove DOM, modais, busca e região de toast própria
```

A tela chama os comandos Tauri (equivalentes aos canais `games:*` do Electron):

| Comando Tauri                        | Uso na tela                                               |
| ------------------------------------ | --------------------------------------------------------- |
| `games_get`                          | lista da biblioteca (`StoredGame[]`)                      |
| `games_add`                          | cadastro manual (`{ input }`)                             |
| `games_update`                       | favorito, nome, exe, coleções (`{ id, patch }`)           |
| `games_remove`                       | remoção com confirmação (`{ id }`)                        |
| `games_get_icon` / `games_get_cover` | data URL do ícone/capa persistidos (`{ id }`)             |
| `games_set_icon` / `games_set_cover` | envia data URL PNG/JPG/WebP escolhido (`{ id, dataUrl }`) |
| `games_launch` / `games_stop`        | iniciar/encerrar jogo (`{ id }`)                          |
| `games_running`                      | marca jogos em execução                                   |
| `games_import_source`                | `{ source: 'all' }` (ou `steam`/`epic`/`minecraft`)       |
| `games_can_run`                      | `{ id, requirements: null }` — verificação local          |

O `invoke` devolve `{ success, data?, error? }`; `unwrapIpcResponse` valida o
formato e lança `Error` com a mensagem pt-BR do backend (sem ecoar valores).

## Recursos

- **Lista/cards**: capa (se houver) com ícone em badge, ou só ícone, ou iniciais
  como fallback; nome, selo de origem (Steam/Epic Games/Minecraft/Personalizado),
  tempo de jogo formatado (`formatPlaytime`), coleções.
- **Busca e filtros**: busca sem acento/caixa por nome ou coleção, filtro
  "Favoritos" e chips de coleção; ordenação favoritos primeiro e depois nome
  (`pt-BR`).
- **Importação**: botão "Buscar jogos instalados" chama `games_import_source`
  com `source: 'all'` e mostra um toast com o resumo (`summarizeImportReport`).
- **Cadastro/edição**: modal com nome, caminho do executável, coleções
  (vírgula, máx. 8, até 24 caracteres), favorito e, na edição, troca opcional de
  ícone/capa por arquivo local (PNG/JPG/WebP, data URL). Validação espelha os
  limites do IPC (`validateGameForm`).
- **Iniciar/encerrar**: alterna `games_launch`/`games_stop`, marca o jogo como em
  execução e recarrega tempo de jogo ao encerrar.
- **Remover**: modal destrutivo (foco inicial em Cancelar) confirma antes de
  chamar `games_remove`; avisa que os arquivos do jogo não são apagados.
- **"I CAN RUN?"**: abre modal com veredito (`recommended`/`minimum`/
  `unsupported`/`unknown`), resumo, hardware detectado, tabela de checks
  mínimos/recomendados e notas/origem dos requisitos. Tudo local.
- **Ajuda contextual**: botões usam `helpId` do catálogo da Task 10
  (`library.add`, `library.favorite`, `library.launch`, `library.remove`).

Sem `innerHTML`, sem telemetria e sem requisições externas: as imagens vêm do
backend como `data:` URLs da pasta `%APPDATA%\kolnd-hub\game-icons`.

## Testes

```powershell
node --test kolnd-hub-rust/src/screens/library/libraryScreen.test.mjs
```

Cobrem: normalização de busca, `formatPlaytime`, rótulos de origem e iniciais,
coleções distintas, filtro/ordenação, parsing de coleções, `validateGameForm`
(incluindo limites em bytes UTF-8), vereditos de "I CAN RUN?", resumo da
importação, `unwrapIpcResponse`, resolução do `invoke` do Tauri 2 e resumo de
hardware.

## Smoke manual

Servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via `file://`) e
abrir `screens/library/libraryScreen-preview.html` (ex.:
`python -m http.server` dentro de `kolnd-hub-rust/src`). Conferir:

1. Lista com 3 jogos; favorito (Dying Light) primeiro; capas/ícones carregados.
2. Buscar "acao" filtra; chip "Ação" filtra; "Favoritos" alterna; contador
   atualiza ("3 jogos" / "2 de 3 jogos").
3. Favoritar/desfavoritar alterna o selo e a ordem.
4. "Buscar jogos instalados" adiciona o jogo de smoke e mostra toast de resumo.
5. "Adicionar jogo" valida campos e adiciona um jogo personalizado; "Editar"
   altera nome/coleções e aceita ícone/capa PNG/JPG/WebP.
6. "Iniciar" muda para "Encerrar"; "Encerrar" mostra toast com tempo e atualiza o
   tempo de jogo.
7. "I CAN RUN?" abre o modal com veredito, hardware e tabelas de checks.
8. "Remover" abre confirmação destrutiva; confirmar remove da lista e dos chips.
9. `?` dos botões abre o popover ActionHelp (no preview, instância global criada).
