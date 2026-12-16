# Componentes do frontend — Kolnd Hub (v1.5.0)

## Componentes base genéricos (Task 11)

Quatro componentes reutilizáveis em vanilla ESM sem dependências, estilizados com o
tema da Task 08 e compartilhando o Button (Task 09) nas ações. Todos montam DOM só
com `createElement`/`textContent` (sem `innerHTML`), não fazem requisições externas
e não emitem telemetria.

| Componente    | Arquivos                                                              |
| ------------- | --------------------------------------------------------------------- |
| `Modal`       | `modal.mjs`, `modal.css`, `modal.test.mjs`                            |
| `Toast`       | `toast.mjs`, `toast.css`, `toast.test.mjs`                            |
| `ErrorState`  | `errorState.mjs`, `errorState.css`, `errorState.test.mjs`             |
| `SearchInput` | `searchInput.mjs`, `searchInput.css`, `searchInput.test.mjs`          |
| Smoke manual  | `baseComponents-preview.html` (os quatro componentes na mesma página) |

Dependências de estilo: `../styles/index.css` (tokens/base, incluindo `.surface-card`,
`.surface-toast` e `.surface-modal`) e `./button.css` (ações/recuperação reutilizam
`.kolnd-btn`), carregados antes dos CSS de cada componente.

### Modal (`createModal`)

```js
import { createModal } from './modal.mjs'

const modal = createModal({
  title: 'Excluir jogo',
  description: 'Essa ação não pode ser desfeita.', // opcional (aria-describedby)
  destructive: true, // foco inicial em Cancelar; comum foca a ação primária
  initialFocus: 'primary', // opcional: 'primary' | 'cancel' | 'first'
  disableClose: false, // true desliga Esc, backdrop clicável e botão X
  closeOnEsc: true, // false desliga só Esc/X
  content: 'Remover "Jogo X" da biblioteca?', // string, Node ou array
  actions: [
    { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
    {
      key: 'confirm',
      label: 'Excluir',
      variant: 'danger',
      primary: true,
      closeOnClick: true, // fecha após o onClick (padrão de ações cancel)
      onClick: ({ event, close }) => excluir()
    }
  ],
  onClose: ({ reason }) => {} // 'escape' | 'backdrop' | 'close-button' | key da ação | ...
})
modal.open()
modal.close('programmatic')
modal.isOpen() // boolean
modal.getElement() // raiz `.kolnd-modal` (backdrop + painel)
modal.getPanel() // painel role="dialog"
modal.getBackdrop()
modal.getAction('confirm') // botão de uma ação
modal.destroy()
```

Comportamento e acessibilidade:

- **Backdrop** `button` translúcido (`--bg-sunken` 90%, `tabindex="-1"`, `aria-label`
  = `closeLabel`) fecha ao clicar quando `!disableClose`; com `disableClose` vira um
  `div` `aria-hidden="true"` estático. O painel é `.kolnd-modal__panel.surface-modal`
  com `role="dialog"`, `aria-modal="true"`, `aria-labelledby` (título) ou `aria-label`
  (`ariaLabel` obrigatório quando não há título) e `aria-describedby` quando há
  `description`.
- **Focus trap:** Tab/Shift+Tab ciclam dentro do painel (primeiro/último dão a volta;
  foco fora do painel entra pela ponta certa; painel sem focáveis recebe o foco em si
  com `tabindex="-1"`). O trap ignora Tab enquanto um popover `.kolnd-action-help`
  estiver aberto (o ActionHelp tem trap próprio acima do modal).
- **Foco inicial:** `[data-autofocus]` (ações com `autofocus: true`) vence; senão
  modal `destructive` foca a ação Cancelar (`cancel: true`/`key: 'cancel'`) e modal
  comum foca a ação primária (`primary: true`/`key: 'primary'`/última ação não
  Cancelar), com fallback para o primeiro focável. `initialFocus: 'first'` escolhe o
  primeiro focável (o X, quando existe).
- **Esc** fecha (quando `shouldCloseOnEscape`), com `preventDefault` +
  `stopPropagation`; **clique no backdrop** e **botão X** também fecham, conforme
  `disableClose`/`closeOnEsc`. O listener de Esc é de bolha (um SearchInput dentro do
  modal pode consumir Esc para limpar o campo antes).
- Ao fechar (Esc, backdrop, X, ação ou `close()`), o foco volta ao elemento que estava
  focado antes de `open()` se ele ainda existir no DOM e não estiver desabilitado.
  `destroy()` remove a raiz sem devolver foco.
- Ações são construídas com `createButton` (variantes/tamanhos do Button; `helpId`
  repassa o gatilho `?`); `onClick` recebe `{ event, action, close }`. Ação `cancel`
  fecha por padrão após o `onClick`, salvo `closeOnClick: false`; as demais só fecham
  com `closeOnClick: true` (e não fecham se `onClick` retornar `false`).

Funções puras exportadas: `resolveModalCloseLabel`, `resolveFocusPreference`,
`resolveTabTrap`, `shouldCloseOnEscape`, `shouldCloseOnBackdrop`, `modalClassNames`,
`isCancelAction`, `isPrimaryAction`, `normalizeModalActions`, `getFocusableElements`,
`nextModalId`, além das constantes `MODAL_CLASS`, `MODAL_BACKDROP_CLASS`,
`MODAL_PANEL_CLASS`, `MODAL_FOCUSABLE_SELECTOR`, `MODAL_INITIAL_FOCUS_OPTIONS`.

### Toast (`createToast` / `createToastRegion`)

```js
import { createToast, createToastRegion } from './toast.mjs'

createToastRegion() // região fixa no canto inferior direito (uma vez por janela)
const toast = createToast({
  kind: 'success', // info (padrão) | success | error
  title: 'Tudo certo', // opcional
  message: 'Biblioteca atualizada.',
  duration: 2000, // padrão 2 s; 0 desliga o auto-dismiss
  onClose: ({ id, kind, reason }) => {} // 'timeout' | 'button' | 'dismiss' | 'destroy'
})
toast.isOpen()
toast.pause() / toast.resume() // pausa/retoma o temporizador (hover/foco já fazem)
toast.close('dismiss')
toast.destroy()
toast.getElement()
```

- **Semântica ARIA:** `success`/`info` usam `role="status"` + `aria-live="polite"`;
  `error` usa `role="alert"` + `aria-live="assertive"`; todos têm
  `aria-atomic="true"` e o botão fechar com `aria-label="Fechar aviso"` (customizável
  por `closeLabel`).
- **Auto-dismiss:** padrão `2000` ms (`DEFAULT_TOAST_DURATION`); `0`/negativo desliga
  (o toast fica até o botão fechar ou `close()`); valores inválidos caem no padrão.
  O temporizador pausa enquanto o ponteiro (`mouseenter`/`mouseleave`) ou o foco
  (`focusin`/`focusout`) estão sobre o toast e retoma com o tempo restante.
- **Visual:** `.kolnd-toast.surface-toast.kolnd-toast--<tom>` com ícone SVG decorativo
  por tom, barra lateral e borda na cor semântica (`--accent`/`--success`/`--danger`),
  animação de entrada de 180 ms desligada em `prefers-reduced-motion`; botão fechar
  44 × 44 px em `pointer: coarse`.
- `createToast` insere o elemento em `container` (padrão `doc.body`); para empilhar
  vários, passe a região retornada por `createToastRegion({ doc, container, className })`
  como `container`. `message` vazia lança `TypeError`.

Funções puras exportadas: `isValidToastKind`, `resolveToastKind`, `toastSemantics`,
`resolveToastDuration`, `shouldAutoDismiss`, `normalizeToastMessage`,
`resolveToastCloseLabel`, `toastClassNames`, `computeRemainingMs`, além das
constantes `TOAST_KINDS`, `DEFAULT_TOAST_KIND`, `DEFAULT_TOAST_DURATION`,
`DEFAULT_TOAST_CLOSE_LABEL`, `TOAST_CLASS`, `TOAST_REGION_CLASS`.

### ErrorState (`createErrorState`)

```js
import { createErrorState } from './errorState.mjs'

const erro = createErrorState({
  title: 'Não foi possível carregar sua biblioteca.', // padrão 'Algo deu errado'
  message: 'Verifique sua conexão e tente novamente.', // obrigatória (pt-BR)
  technical: 'Error: fetch failed\n  at loadLibrary (library.mjs:42)', // opcional
  retryLabel: 'Tentar novamente', // ou 'Reiniciar'
  onRetry: () => void carregar(), // se ausente, não há botão de recuperação
  autoFocus: true, // padrão true: foca a ação de recuperação
  technicalLabel: 'Detalhes técnicos'
})
host.append(erro.getElement())
erro.getRetryButton()
erro.focusAction()
erro.isTechnicalExpanded() / erro.toggleTechnical()
erro.destroy()
```

- **Acessibilidade:** raiz `<section class="kolnd-error-state surface-card"
role="alert">` com `aria-labelledby` no título e `aria-describedby` na mensagem;
  ícone de alerta decorativo (`aria-hidden="true"`). O bloco "Detalhes técnicos" é um
  `<button type="button">` nativo com `aria-expanded` e `aria-controls` ligado ao
  `<pre>` oculto até ser expandido; `technical` vazio/whitespace não renderiza o bloco.
- **Foco na recuperação:** com `onRetry` e `autoFocus !== false`, o botão de
  recuperação (`.kolnd-btn` via Button, variante `secondary` por padrão ou
  `retryVariant`) recebe foco; como o consumidor normalmente anexa o elemento depois
  de criar, o foco é tentado na hora e refeito numa microtarefa após a montagem
  síncrona. Use `autoFocus: false` + `focusAction()` para controlar o momento.
- **Sem `onRetry`:** nenhum botão é renderizado. `message` vazia lança `TypeError`.
- `retryLabel` aceita "Reiniciar"/"Tentar novamente" etc. (padrão "Tentar novamente").
  O visual segue o cartão de erro do Hub: borda `--danger-border`, ícone em
  `--danger` sobre `--danger-muted`, detalhe técnico mono em `--bg-sunken`.

Funções puras exportadas: `resolveErrorStateTitle`, `resolveErrorRetryLabel`,
`resolveErrorTechnical`, `resolveErrorRetryAction`, `nextTechnicalExpanded`,
`errorStateClassNames`, `nextErrorStateId`, além das constantes
`ERROR_STATE_CLASS`, `ERROR_STATE_DEFAULT_TITLE`, `ERROR_STATE_DEFAULT_RETRY_LABEL`,
`ERROR_STATE_DEFAULT_RETRY_VARIANT`, `ERROR_STATE_TECHNICAL_LABEL`.

### SearchInput (`createSearchInput`)

```js
import { createSearchInput } from './searchInput.mjs'

const busca = createSearchInput({
  label: 'Buscar jogos', // label associado; cai para placeholder → 'Buscar'
  placeholder: 'Nome do jogo…',
  hideLabel: false, // true deixa o label só para leitores de tela (.sr-only)
  value: '',
  clearLabel: 'Limpar busca',
  disabled: false,
  invalid: false,
  onInput: (valor, event) => filtrar(valor),
  onClear: () => {}, // opcional; sem ele o limpar chama onInput('', null)
  onKeyDown: (event, valor) => {}
})
host.append(busca.getElement())
busca.getInput() / busca.getLabel() / busca.getClearButton()
busca.getValue()
busca.setValue('portal')
busca.clear({ focus: true, notify: true })
busca.focus()
busca.setDisabled(true) / busca.setInvalid(true)
busca.destroy()
```

- **Estrutura e acessibilidade:** `<div class="kolnd-search">` com
  `<label for="id">` associado ao `<input type="search">` (id único gerado por
  `nextSearchInputId` quando ausente), lupa SVG decorativa (`aria-hidden="true"`) e
  botão "Limpar busca" (`aria-label` customizável) que só aparece quando há texto
  (`hidden` + `data-has-value`). `aria-invalid="true"`/`data-invalid` no estado
  inválido; `disabled`/`data-disabled` no desabilitado.
- **Foco:** o conjunto (lupa + input + limpar) recebe o anel global de 2 px
  `--focus-ring` via `.kolnd-search__field:focus-within`, com borda `--accent`; o
  outline nativo do input é suprimido apenas nesse contexto (mesmo contraste do anel).
  O "X" nativo do `type="search"` é removido por CSS para não duplicar o botão limpar.
- **Limpar:** clicar no botão ou pressionar Esc com texto limpa o campo, devolve o
  foco ao input e chama `onClear('')` (ou `onInput('', null)` se não houver `onClear`).
  Esc com o campo vazio não é consumido (`resolveSearchKeyAction` → `'none'`), então
  segue para o Modal. `setValue` não dispara callbacks;
  `clear({ notify: false })` limpa em silêncio.
- `onChange` é aceito como alias de `onInput` (o callback recebe `(valor, event)`).

Funções puras exportadas: `normalizeSearchValue`, `isSearchInputClearable`,
`resolveSearchLabelText`, `resolveSearchClearLabel`, `resolveSearchKeyAction`,
`resolveSearchFieldState`, `searchInputClassNames`, `nextSearchInputId`, além das
constantes `SEARCH_INPUT_CLASS`, `SEARCH_INPUT_DEFAULT_LABEL`,
`SEARCH_INPUT_DEFAULT_CLEAR_LABEL`.

### Testes e smoke dos componentes base

```powershell
node --test kolnd-hub-rust/src/components/modal.test.mjs `
  kolnd-hub-rust/src/components/toast.test.mjs `
  kolnd-hub-rust/src/components/errorState.test.mjs `
  kolnd-hub-rust/src/components/searchInput.test.mjs
```

Smoke manual: servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via
`file://`) e abrir `components/baseComponents-preview.html` (ex.: `python -m http.server`
dentro de `kolnd-hub-rust/src`). Conferir: modal padrão abre com foco em "Salvar" e
Tab cicla; Esc/backdrop/X fecham e devolvem o foco ao gatilho; modal destrutivo foca
"Cancelar"; modal travado ignora Esc/backdrop e não tem X; toasts info/sucesso/erro
aparecem no canto inferior direito e somem (os fixos ficam até fechar; erro usa
`role="alert"`); ErrorState mostra título/mensagem, expande "Detalhes técnicos" e foca
"Tentar novamente" (que dispara o contador de tentativas); SearchInput associa o
label, digita/filtra, mostra o botão limpar e limpa por botão ou Esc mantendo o foco.

## ActionHelp (Task 10)

Popover de ajuda contextual acessível, consumido pelo gatilho `?` do Button. O
conteúdo vem do catálogo tipado em pt-BR `src/content/actionHelpContent.mjs`
(`actionHelpContent`), buscado pelo id da ação (`detail.actionId`).

### Arquivos

| Arquivo                   | Conteúdo                                                                 |
| ------------------------- | ------------------------------------------------------------------------ |
| `actionHelp.mjs`          | `createActionHelp` + lógica pura (pedido, toggle, posição, foco, clique) |
| `actionHelp.css`          | Estilos do popover (tokens da Task 08 + `.surface-popover`)              |
| `actionHelp.test.mjs`     | Testes de lógica pura (Node `node:test`, sem DOM)                        |
| `actionHelp-preview.html` | Página de smoke manual do popover e da navegação por teclado             |

Dependências de estilo: `../styles/index.css` (tokens/base) e `./button.css` (o
botão "Fechar" do rodapé reutiliza `.kolnd-btn`), carregados antes de
`actionHelp.css`.

### API

```js
import { createActionHelp } from './actionHelp.mjs'

const help = createActionHelp({
  onOpen: ({ actionId, title, trigger }) => {},
  onClose: ({ actionId, title, reason }) => {}
})
// Já escuta `kolnd:action-help` no document (crie uma instância global).
help.open({ actionId: 'common.save', title: 'Salvar', trigger: botaoHelp })
help.close() // fecha e devolve o foco ao gatilho
help.isOpen()
help.getActionId()
help.getTrigger()
help.getElement()
help.destroy() // remove listeners e o popover
```

Comportamento:

- **Abertura:** clique/Enter/Espaço no `?` (botão nativo) disparam
  `kolnd:action-help`; o ActionHelp chama `preventDefault()` e abre o popover
  ancorado em `detail.trigger`. Acionar o mesmo `?` de novo fecha (toggle);
  acionar outro `?` troca a âncora e o conteúdo.
- **Conteúdo:** `resolveActionHelpContent({ actionId, title })` usa a entrada
  de `actionHelpContent` ou um fallback pt-BR com o título do gatilho.
- **Acessibilidade:** `role="dialog"` com `aria-labelledby` (título) e
  `aria-describedby` (resumo); foco inicial no primeiro elemento interativo
  (botão "Fechar ajuda" do cabeçalho); Tab/Shift+Tab ciclam dentro do popover;
  setas ↑/↓ e Home/End alternam entre os controles quando há mais de um; Escape
  e clique fora fecham; ao fechar (incluindo toggle e botão Fechar) o foco volta
  ao `?` de origem se ele ainda existir. `aria-expanded` é atualizado via
  `setHelpExpanded` e `aria-controls` aponta para o id do popover enquanto aberto
  (o valor anterior do gatilho é restaurado ao fechar).
- **Posição:** `position: fixed` calculada por `computePopoverPosition`
  (abaixo do gatilho, acima se faltar espaço, com margem de 8 px da viewport);
  reposiciona em `resize` e `scroll`; fecha sem devolver foco se o gatilho sair
  do DOM. O z-index fica acima de `--z-modal` para funcionar dentro de modais.
- **Segurança/CSP:** conteúdo montado só com `createElement`/`textContent`
  (sem `innerHTML`) e sem requisições externas/telemetria.

Funções puras exportadas (testadas em `actionHelp.test.mjs`):
`normalizeActionHelpId`, `normalizeActionHelpRequest`, `isSameHelpSource`,
`resolveHelpTriggerAction`, `computePopoverPosition`, `cycleFocusIndex`,
`isOutsideActionHelp`, `getFocusableElements`.

### Catálogo `actionHelpContent`

`src/content/actionHelpContent.mjs` exporta `actionHelpContent` (mapa congelado
id → entrada), `ACTION_HELP_ENTRIES`, `ACTION_HELP_IDS`,
`ACTION_HELP_CATEGORIES`, `ACTION_HELP_CATEGORY_LABELS` (pt-BR),
`getActionHelpContent`, `hasActionHelpContent`, `resolveActionHelpContent` e
`validateActionHelpCatalog`. Cada entrada tem `id` (`area.acao`), `title`,
`category` (`button` | `shortcut` | `screen` | `general`), `summary`, `details`
(lista de itens) e `shortcut` (atalho fixo conhecido ou `null`). Os tipos estão
em JSDoc (`ActionHelpContentEntry`, `ActionHelpCategory`). Conteúdo é
estritamente pt-BR.

### Testes e smoke

```powershell
node --test kolnd-hub-rust/src/components/actionHelp.test.mjs kolnd-hub-rust/src/content/actionHelpContent.test.mjs
```

Smoke manual: servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via
`file://`) e abrir `components/actionHelp-preview.html`, por exemplo com
`python -m http.server` dentro de `kolnd-hub-rust/src`. Conferir: `?` abre o
popover com o selo/categoria e o conteúdo; Escape fecha; clique fora fecha;
acionar o mesmo `?` fecha; foco volta ao `?`; Tab/Shift+Tab ciclam; setas
alternam entre os dois botões Fechar; fallback aparece para id sem catálogo.

## Button (Task 09)

Primitivo único de botão do novo Hub, com as cinco variantes do `kolnd-hub/` Electron
(`primary`, `secondary`, `ghost`, `danger`, `subtle-danger`) e ajuda contextual `?`.
Como a stack do frontend ainda não foi fechada com o usuário, o componente é **vanilla
ESM sem dependências** (`.mjs`) + CSS puro consumindo os tokens da Task 08. Quando a
stack for definida (React etc.), este módulo é a fonte de verdade visual/comportamental
a portar.

### Arquivos

| Arquivo               | Conteúdo                                                                  |
| --------------------- | ------------------------------------------------------------------------- |
| `button.mjs`          | `createButton`, constantes, lógica pura de variantes/estados e evento `?` |
| `button.css`          | Estilos das 5 variantes, tamanhos `sm`/`md`, foco, disabled, `?` e coarse |
| `helpIcon.mjs`        | SVG inline do `?` (`HELP_ICON_SVG` e `createHelpIcon`)                    |
| `button.test.mjs`     | Testes de lógica pura (Node `node:test`, sem DOM)                         |
| `helpIcon.test.mjs`   | Testes do SVG/markup e da montagem via DOM                                |
| `button-preview.html` | Página de smoke manual das 5 variantes + `?`                              |

Dependência de estilo: os tokens/base da Task 08 (`../styles/index.css`) devem ser
carregados antes de `button.css`.

### Variantes e tamanhos

- `primary` — acento âmbar sólido (`--accent`), texto `--accent-contrast`; hover
  `--accent-hover`; active `--accent-active`.
- `secondary` (padrão) — `--surface-2` + `--border-strong`, texto `--text-secondary`;
  hover/active sobem para `--surface-3` + `--text-primary`.
- `ghost` — transparente, texto `--text-secondary`; hover `--surface-2`.
- `danger` — `--danger-muted` + `--danger-border`, texto `--danger`; hover/active
  borda `--danger` e texto `--text-primary`.
- `subtle-danger` — transparente, texto `--danger`; hover/active `--danger-muted` +
  `--danger-border`.

Tamanhos: `sm` (32 px, fonte `--font-size-caption`) e `md` (40 px, 12 px, padrão).
Estados: hover, active (`scale(0.98)`), disabled (50% de opacidade, sem hover) e
`:focus-visible` com anel de 2 px `--focus-ring` + offset 2 px. Com
`prefers-reduced-motion`, a transição é praticamente instantânea e a escala do active é
desligada. Em `pointer: coarse`, o gatilho `?` vira alvo de 44 × 44 px.

### API

```js
import { createButton } from './button.mjs'

const grupo = createButton({
  label: 'Salvar',
  variant: 'primary', // primary | secondary | ghost | danger | subtle-danger
  size: 'md', // sm | md
  type: 'button', // padrão: não submete formulário
  disabled: false,
  helpId: 'common.save', // quando presente, mostra o "?" ao lado
  helpTitle: 'Salvar alterações', // usado no aria-label "Ajuda: <título>" e no evento
  onClick: () => salvar()
})
document.body.append(grupo)
grupo.button // <button class="kolnd-btn ..."> (controle principal)
grupo.helpButton // <button class="kolnd-btn-help" aria-haspopup="dialog"> ou null
```

`createButton` devolve sempre o grupo `<span class="kolnd-button-group" data-variant
data-size>` com o botão principal e, se houver `helpId`, o gatilho `?` **irmão** (nunca
aninhado — evita interativo dentro de interativo). `label` ou `ariaLabel` é obrigatório
(nome acessível). `icon` aceita um nó DOM opcional antes do rótulo.

Funções puras exportadas (testadas em `button.test.mjs`): `BUTTON_VARIANTS`,
`BUTTON_SIZES`, `resolveButtonVariant`, `resolveButtonSize`, `buttonClassNames`,
`resolveButtonState`, `shouldShowHelp`, `normalizeHelpId`, `helpTriggerAriaLabel`,
`createHelpRequestDetail`. Helpers DOM: `setHelpExpanded(trigger, expanded)` e
`setButtonDisabled(grupoOuBotao, disabled)`.

### Contrato da ajuda contextual `?` (Task 09 → Task 10)

- O gatilho é `<button type="button" class="kolnd-btn-help">` nativo: **Enter/Espaço
  funcionam pelo comportamento nativo de botão**. Clique/teclado não propagam para o
  botão principal, card, linha ou backdrop.
- Atributos iniciais: `aria-label="Ajuda: <título>"`, `aria-haspopup="dialog"`,
  `aria-expanded="false"` e `data-help-id="<helpId>"`. `aria-controls` fica a cargo do
  `ActionHelp` (Task 10), que deve atualizar `aria-expanded` via `setHelpExpanded`.
- Ao acionar, o gatilho dispara o `CustomEvent` **`kolnd:action-help`**
  (`bubbles: true`, `composed: true`, `cancelable: true`) com
  `detail = { actionId, title, trigger }`. Se nenhum listener chamar
  `event.preventDefault()`, o callback opcional `onHelpRequest(detail)` é chamado.
- A Task 10 deve escutar `kolnd:action-help` no `document`, chamar
  `event.preventDefault()` e abrir/fechar o popover ancorado em `detail.trigger`, com
  foco devolvido ao mesmo gatilho ao fechar.
- O botão desabilitado mantém o `?` ativo de propósito (explica por que a ação está
  indisponível). O `?` não executa a ação principal.

### Testes e smoke

Sem dependências novas: os testes usam o runner nativo do Node 26.

```powershell
node --test kolnd-hub-rust/src/components/button.test.mjs kolnd-hub-rust/src/components/helpIcon.test.mjs
```

Smoke manual: servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via
`file://`) e abrir `components/button-preview.html`, por exemplo com
`python -m http.server` dentro de `kolnd-hub-rust/src`. Conferir as 5 variantes nos
dois tamanhos, foco visível por Tab, disabled e o aviso de ajuda ao acionar o `?`.
