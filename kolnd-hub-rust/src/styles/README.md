# Tema visual base — frontend do Kolnd Hub (v1.5.0)

Base de estilização reaproveitada pelas tasks 09–11 (botões/ActionHelp, componentes
Modal/Toast/ErrorState/SearchInput) e pelas telas. Preserva a identidade do
`kolnd-hub/` Electron: **tema escuro, acento âmbar `#e2a33f`, fonte Inter offline,
raios 8/10/12/pill, superfícies em camadas, foco visível e `prefers-reduced-motion`**.

Nenhuma requisição externa: a fonte Inter é servida dos `.woff2` locais em
`src/assets/fonts/` (licença OFL 1.1 em `src/assets/fonts/OFL.txt`).

## Arquivos

| Arquivo      | Conteúdo                                                                     |
| ------------ | ---------------------------------------------------------------------------- |
| `index.css`  | Entrada única: importa `fonts.css` → `tokens.css` → `base.css`               |
| `fonts.css`  | `@font-face` da Inter (pesos 400/500/600/700, `latin` + `latin-ext`)         |
| `tokens.css` | Todas as Custom Properties (`:root`), única fonte de verdade                 |
| `base.css`   | Reset, corpo, foco global, scrollbar, superfícies por camada, reduced motion |

Uso no frontend (quando a stack for definida): importar `styles/index.css`
(`import './styles/index.css'` ou `<link rel="stylesheet">`). Não alterar
`tauri.conf.json` é necessário nesta task; `frontendDist: "dist"` continua valendo
para o build web futuro.

## Tokens de cor (`tokens.css`)

### Superfícies e bordas

| Token                              | Valor                   | Uso                                        |
| ---------------------------------- | ----------------------- | ------------------------------------------ |
| `--bg-base` / `--surface-base`     | `#0e141b`               | Fundo do app (body)                        |
| `--bg-sunken` / `--surface-sunken` | `#090e13`               | Wells, inputs, track da scrollbar          |
| `--surface-1`                      | `#151d26`               | Cards (elevado 1)                          |
| `--surface-2`                      | `#1b2430`               | Painéis, hover elevado                     |
| `--surface-3`                      | `#222d3a`               | Modais, toast, popover, thumb da scrollbar |
| `--border-subtle`                  | `rgba(255,255,255,.06)` | Borda padrão 1px                           |
| `--border-strong`                  | `rgba(255,255,255,.10)` | Borda hover/ênfase 1px                     |

### Texto

| Token              | Valor     | Uso                                                        |
| ------------------ | --------- | ---------------------------------------------------------- |
| `--text-primary`   | `#e8eaed` | Títulos/corpo                                              |
| `--text-secondary` | `#a8b3bd` | Metadados/descrições (use em `surface-2/3`)                |
| `--text-tertiary`  | `#7d8894` | Labels/legendas (contraste AA só em `surface-1`/`bg-base`) |

### Acento âmbar

| Token                               | Valor                  | Uso                         |
| ----------------------------------- | ---------------------- | --------------------------- |
| `--accent` / `--color-accent-amber` | `#e2a33f`              | Botões, links, estado ativo |
| `--accent-hover`                    | `#f0bb63`              | Hover                       |
| `--accent-active`                   | `#c98d2f`              | Pressionado                 |
| `--accent-contrast`                 | `#241705`              | Texto sobre acento          |
| `--accent-muted`                    | `rgba(226,163,63,.12)` | Fundo translúcido do acento |
| `--accent-border`                   | `rgba(226,163,63,.32)` | Borda translúcida do acento |

### Semânticas

`--success` `#47c476` · `--warning` `#f5d76e` · `--danger` `#f06048`, cada uma com
`-muted` (12%) e `-border` (30%).

### Foco

| Token                                 | Valor     | Uso                         |
| ------------------------------------- | --------- | --------------------------- |
| `--focus-ring` / `--focus-ring-color` | `#e2a33f` | Cor do anel (equals acento) |
| `--focus-ring-width`                  | `2px`     | Espessura do outline        |
| `--focus-ring-offset`                 | `2px`     | Offset do outline           |

`:focus-visible` global em `base.css` aplica o anel a qualquer focável. Componentes
não devem usar `outline: none` sem substituto de mesmo contraste; a classe
`.focus-ring` existe para reforçar o anel onde necessário.

## Tipografia

- `--font-sans` / `--font-display`: `'Inter', system-ui, -apple-system, sans-serif`
- `--font-mono`: `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
- Tamanhos: `--font-size-caption` 11px · `--font-size-body-sm` 13px ·
  `--font-size-body` 14px · `--font-size-title-sm` 16px · `--font-size-title` 20px ·
  `--font-size-display` 28px
- Pesos: `--font-weight-regular` 400 · `--font-weight-medium` 500 ·
  `--font-weight-semibold` 600 · `--font-weight-bold` 700
- Line-height: `--line-height-tight` 1.25 · `--line-height-normal` 1.5
- `.tnum` para números tabulares (contadores/relógio).

## Raios

| Token                                                    | Valor                   | Camada                 |
| -------------------------------------------------------- | ----------------------- | ---------------------- |
| `--radius-sm`                                            | `8px`                   | Chips/kbd/selos        |
| `--radius-control`                                       | `10px`                  | Base de controles      |
| `--radius-card`                                          | `12px`                  | Cards/painéis          |
| `--radius-pill`                                          | `9999px`                | Pills/toggles          |
| `--radius-button` / `--radius-input`                     | `var(--radius-control)` | Botões/inputs          |
| `--radius-modal` / `--radius-popover` / `--radius-toast` | `var(--radius-card)`    | Modais/popovers/toasts |

## Superfícies e elevação

Sombras frias curtas (sem glow): `--shadow-sm/md/lg` e `--highlight` (inset).
Aliases: `--shadow-1/2/3`. Tokens por camada (tasks 09–11):

| Camada             | Tokens                                               | Classe base        |
| ------------------ | ---------------------------------------------------- | ------------------ |
| Card               | `--surface-card-bg/border/shadow`                    | `.surface-card`    |
| Popover/ActionHelp | `--surface-popover-bg/border/shadow`                 | `.surface-popover` |
| Toast              | `--surface-toast-bg/border/shadow`                   | `.surface-toast`   |
| Modal              | `--surface-modal-bg/border/shadow` (+ `--highlight`) | `.surface-modal`   |

Z-index: `--z-rail` 30 · `--z-chrome` 40 · `--z-dropdown` 50 · `--z-toast` 60 ·
`--z-overlay` 80 · `--z-backdrop` 90 · `--z-modal` 100.

## Motion e reduced motion

- Durações: `--motion-fast` 120ms · `--motion-base` 180ms · `--motion-slow` 240ms ·
  `--motion-screen` 360ms (aliases `--dur-1..4`), easing `--ease-out` /
  `--ease-standard` = `cubic-bezier(0.16, 1, 0.3, 1)`.
- `@media (prefers-reduced-motion: reduce)`: zera os tokens de duração, reduz
  animações/transições CSS a `0.01ms` (iteração 1) e desliga `.animate-pulse`,
  `.animate-skew`, `.skeleton` e `.skeleton-shimmer`. Componentes não devem
  depender de movimento para transmitir estado.
- `html[data-focus-mode="true"]` também desliga as animações decorativas
  conhecidas (skeleton/pulse/skew), preservando spinners/progressos funcionais.

## Utilitários em `base.css`

`.surface-card`, `.surface-popover`, `.surface-toast`, `.surface-modal`,
`.focus-ring`, `.tnum`, `.sr-only`, `.skeleton`, `.skeleton-shimmer`.
