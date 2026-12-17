# Navegação principal (Task 22) — topbar, mega menu e busca

Módulo vanilla ESM sem dependências que centraliza a navegação do novo Hub
Rust/Tauri. A entrada **IA** substitui o antigo item **Absolem** na topbar e no
mega menu; a busca encontra IA, Absolem e OpenCode (abrindo a sub-aba
correspondente). O contrato do controle local do Electron é preservado:
`page.open` para `absolem`/`organizador` continua válido e cai em **IA > Absolem**.

## Arquivos

| Arquivo                | Conteúdo                                                                         |
| ---------------------- | -------------------------------------------------------------------------------- |
| `navigation.mjs`       | Fonte única de dados/rotas puras, busca e continuidade do controle               |
| `topbar.mjs`           | `createTopbar` (navegação principal, Buscar… e Mais)                             |
| `megaMenu.mjs`         | `createMegaMenu` (Navegação · Ações · rodapé de versão)                          |
| `globalSearch.mjs`     | `createGlobalSearch` (overlay de busca com navegação por teclado)                |
| `shellErrors.mjs`      | Tratamento genérico de falhas de `createX`/`start` do shell (ErrorState + retry) |
| `navigation.css`       | Estilos com tokens da Task 08 (sem cores literais)                               |
| `navigation.test.mjs`  | Testes de lógica pura (`node --test`, sem DOM)                                   |
| `shellErrors.test.mjs` | Testes do estado de erro por página e de `runShellScreenStart`                   |
| `README.md`            | Este documento                                                                   |

## Dados e helpers puros (`navigation.mjs`)

- `MAIN_NAV_ITEMS`: `Biblioteca`, `Chat`, `Meu PC`, `IA`, `Configurações`.
- `MEGA_MENU_NAV_ITEMS`: `Ferramentas`, `Biblioteca`, `Chat`, `Meu PC`, `IA`
  ("Absolem e OpenCode"), `Configurações`; `buildMegaMenuNavItems({ pcName })`
  troca o rótulo de Meu PC pelo nome real quando fornecido.
- `SEARCH_TARGETS` + `filterNavigationSearch(query, { limit, pcName })`:
  busca sem acento/caixa sobre rótulos, subtítulos e palavras-chave; retorna no
  máximo 8 alvos com `{ kind, id, label, subtitle, page, iaTab }`.
- `resolvePageTarget(value)`: página ou alias → `{ page, iaTab, absolemTab }`.
  `'absolem'` → `{ page: 'ia', iaTab: 'absolem' }`; `'organizador'` →
  `{ page: 'ia', iaTab: 'absolem', absolemTab: 'tasks' }`; `'ia'` mantém a
  sub-aba atual (`iaTab: null`).
- `CONTROL_PAGE_IDS` espelha `kolnd-hub/src/shared/hubControl.ts`
  (`dashboard`, `biblioteca`, `inicializacao`, `absolem`, `organizador`,
  `settings`; `chat` proibido). `resolveControlNavigation(payload)` trata
  somente `{ kind: 'page.open', page }`.
- `handleControlPageOpen(payload, { navigate, iaPage })`: converte o pedido do
  controle, chama `navigate(page, { iaTab, absolemTab, source })` e seleciona a
  sub-aba no `iaPage` (`iaPage.selectTab(tab, { focus: false, source })`).
- `navigateToTarget(input, { navigate, iaPage })`: mesma aplicação para
  resultados de busca/topbar.

## Uso

```js
import { createTopbar } from './navigation/topbar.mjs'
import { createMegaMenu } from './navigation/megaMenu.mjs'
import { createGlobalSearch } from './navigation/globalSearch.mjs'
import { handleControlPageOpen } from './navigation/navigation.mjs'

const topbar = createTopbar({
  doc: document,
  container: document.getElementById('topbar'),
  currentPage: 'ia',
  onNavigate: (page) => navigate(page),
  onOpenSearch: () => openSearch(),
  onToggleMenu: () => toggleMenu()
})

// Mega menu (ex.: montado ao abrir "Mais")
const menu = createMegaMenu({
  doc: document,
  container: megaHost,
  id: 'kolnd-megamenu',
  currentPage: 'ia',
  pcName: 'PC da Sala',
  version: '1.5.0',
  onNavigate: (page) => navigate(page),
  onOpenSearch: () => openSearch(),
  onClose: () => closeMega()
})

// Busca global (aberta pelo atalho `/` ou pelo botão Buscar…)
const search = createGlobalSearch({
  doc: document,
  win: window,
  container: document.body,
  onNavigate: (page, details) => navigate(page, details),
  onClose: () => {}
})

// Continuidade do controle local
handleControlPageOpen({ kind: 'page.open', page: 'absolem' }, { navigate, iaPage })
```

A topbar aceita `currentPage: 'absolem'` como alias e destaca **IA**. O mega menu
chama `onClose` antes de executar a ação (navegar/buscar/Big Picture/sair). A
busca chama `onClose(reason)` ao fechar (`escape`, `backdrop`, `select`) e
`onNavigate(page, { iaTab, absolemTab, source: 'search' })` ao escolher.

Estilos dependem de `../styles/index.css` e `../components/button.css` (para o
tema/base), carregados antes de `navigation.css`.

## Erros de inicialização do shell (`shellErrors.mjs`)

`createShellPageErrors({ doc, win, pageHosts, showToast })` substitui o host da
página por um `ErrorState` acessível (`role="alert"`, título pt-BR e mensagem do
erro) com botão "Tentar novamente" que limpa o erro e repete `createX`/`start`;
sem host (ou com host sem `replaceChildren`) cai em toast de erro.
`runShellScreenStart({ screen, onStarted, onFailure })` executa `start()`
(síncrono ou assíncrono), encadeia `onStarted` e encaminha qualquer falha a
`onFailure` sem unhandled rejection. O shell (`dist/app.mjs`) usa os dois para
`biblioteca`, `inicializacao`, `settings`, `ia` e `chat`, e para o `start()` do
Big Picture (toast de erro). Testes em `shellErrors.test.mjs` com o fake DOM de
`../test/fakeDom.mjs`.
