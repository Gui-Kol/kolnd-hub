# Componentes do frontend — Kolnd Hub (v1.5.0)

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
