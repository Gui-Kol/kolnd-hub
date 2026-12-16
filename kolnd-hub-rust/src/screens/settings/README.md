# Tela Configurações (Task 14)

Tela do novo Hub em vanilla ESM sem dependências (mesma decisão das Tasks 08–13),
consumindo os componentes base (`Button`, `Modal`, `Toast`, `ErrorState`) e os
tokens do tema. O backend Rust fica em `src-tauri/src/ipc/config.rs`,
`src-tauri/src/shortcuts.rs`, `src-tauri/src/focus_mode.rs` e
`src-tauri/src/usage_log.rs`.

## Arquivos

| Arquivo                       | Conteúdo                                                     |
| ----------------------------- | ------------------------------------------------------------ |
| `settingsScreen.mjs`          | Helpers puros + `createSettingsScreen` (controlador da tela) |
| `settingsScreen.css`          | Estilos com tokens da Task 08 + classes dos componentes base |
| `settingsScreen.test.mjs`     | Testes de lógica pura (`node --test`, sem DOM)               |
| `settingsScreen-preview.html` | Smoke manual com `invoke` mockado (sem Tauri)                |
| `README.md`                   | Este documento                                               |

Dependências de estilo: `../../styles/index.css`, `../../components/button.css`,
`../../components/modal.css`, `../../components/toast.css`,
`../../components/errorState.css`, `../../components/actionHelp.css` (nesta ordem),
antes de `settingsScreen.css`.

## Uso

```js
import { createSettingsScreen } from './screens/settings/settingsScreen.mjs'

const screen = createSettingsScreen({
  doc: document,
  win: window,
  container: document.getElementById('app'),
  // invoke é opcional: sem ele, tenta `window.__TAURI__.core.invoke` ou
  // `window.__TAURI_INTERNALS__.invoke` (Tauri 2)
  invoke: (command, args) => window.__TAURI__.core.invoke(command, args)
})

await screen.start() // monta e carrega a aba inicial (Geral)
screen.selectTab('usage') // 'general' | 'shortcuts' | 'focus' | 'usage' | 'danger'
await screen.loadTab('usage')
screen.setLocked(true) // trava a UI (Task 16 pode chamar ao iniciar desinstalação)
await screen.refreshLockStatus() // consulta config_flow_status
screen.isLocked()
screen.getActiveTab()
screen.getState() // estado interno (para inspeção/testes)
screen.destroy() // remove DOM, modais, região de toast própria e listeners
```

A tela chama os comandos Tauri (equivalentes aos canais do Electron):

| Comando Tauri                                            | Uso na tela                                                                         |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `config_general_get` / `config_general_set`              | preferências gerais (tema, idioma, aviso de crash, autostart, `launchKloudOnStart`) |
| `prefs_get` / `prefs_set`                                | `launchKloudOnStart` (equivalentes a `prefs:get`/`prefs:set`)                       |
| `prefs_get_usage_log` / `prefs_set_usage_log`            | `usageLog` (`{ enabled, retentionDays }`)                                           |
| `shortcuts_get` / `shortcuts_set`                        | atalhos globais de HUD, Big Picture e modo foco                                     |
| `focus_get` / `focus_set_active` / `focus_set_auto_exit` | modo foco (`{ ativo, sairNoFimDoJogo }`)                                            |
| `usage_read` / `usage_summary`                           | lista filtrada e resumo do registro de uso local                                    |
| `usage_export`                                           | exportar JSON/CSV via diálogo nativo "salvar como"                                  |
| `usage_clear`                                            | apagar só arquivos `usage-AAAA-MM-DD.jsonl`                                         |
| `usage_page_view` / `usage_record_app`                   | eventos `page-view`, `app-launch` e `app-stop`                                      |
| `config_flow_status`                                     | `{ locked }` (desinstalação destrutiva em andamento)                                |
| `config_uninstall_confirm`                               | valida a frase digitada `Kolnd Hub` (case-insensitive)                              |

O `invoke` devolve `{ success, data?, error? }`; `unwrapIpcResponse` valida o
formato e lança `Error` com a mensagem pt-BR do backend (sem ecoar valores).

## Seções

- **Geral**: tema (escuro, allowlist `dark`), idioma (`pt-BR`), aviso quando o Hub
  travar (`notifyOnCrash`), iniciar Kloud Games junto com o Hub
  (`launchKloudOnStart`/`prefs_set`) e iniciar com o Windows (desabilitado quando
  `autostartSupported` é falso). O botão "Salvar preferências" envia o patch
  validado (`validateGeneralPreferences` espelha as allowlists do backend).
- **Atalhos**: cartões para HUD, Big Picture e modo foco com estado
  (Desativado/Registrado/Inativo/Falha), captura de combinação por teclado
  (Esc cancela), gravação (`shortcuts_set`) e desativação (`null`/vazio sem erro).
  Entrada inválida e conflito entre ações são detectados localmente
  (`parseShortcutInput`, `findShortcutConflict`) e o backend ainda valida,
  registra em ponto único com rollback do atalho anterior e persiste na store.
  Evento `shortcuts:changed` atualiza a tela.
- **Modo foco**: interruptores de `ativo` e `sairNoFimDoJogo` via
  `focus_set_active`/`focus_set_auto_exit`; o estado é persistido na chave
  `modoFoco` do `config.json`, publicado em `focus:changed` e refletido em
  `html[data-focus-mode='true']` quando ativo (o backend suprime notificações
  nativas com o mesmo estado).
- **Registro de uso**: preferências (`enabled` e retenção 7/30/90, padrão 30),
  resumo (sessões, tempo total, apps/jogos mais usados, visualizações por
  página, últimos dias), filtros por período/tipo/página, lista de eventos,
  exportação JSON/CSV (diálogo nativo no backend) e limpeza com modal
  destrutivo — apaga só `usage-AAAA-MM-DD.jsonl`, preservando `kolnd-hub.log`.
  Nenhum dado sai da máquina; os eventos só têm ids, nomes exibidos, página,
  versão, ação e duração.
- **Zona de perigo**: modal "Desinstalar Kolnd Hub" com confirmação digitada
  (`Kolnd Hub`, case-insensitive; confirmar só habilita com a frase correta),
  validação no backend (`config_uninstall_confirm`) e trava da UI quando
  `config_flow_status`/eventos `config:flow`/`uninstall:state` informam fluxo
  destrutivo em andamento (`applyLocked`: banner, abas e controles desabilitados).
  A execução destrutiva real (MSI/NSIS/wipe) é da Task 16; esta tela não executa
  nada destrutivo.

## Acessibilidade e segurança

- Sem `innerHTML`: todo DOM é criado com `createElement`/`textContent`.
- Abas com `role="tablist"`/`role="tab"`/`tabpanel`, `aria-selected`,
  `aria-controls` e navegação por setas/Home/End.
- Erros de campo com `role="alert"` e `aria-invalid`; toasts reutilizam o
  componente base (pausa em hover/foco, `role=alert` para erro).
- Modal destrutivo usa `createModal` (foco inicial em Cancelar, foco preso,
  Esc/backdrop/X fecha); o botão de confirmar só habilita com a frase `Kolnd Hub`.
- Foco visível global + anel nos inputs/selects; em `pointer: coarse`, alvos
  maiores; `prefers-reduced-motion` desliga transições.
- Sem requisições externas e sem telemetria.

## Testes

```powershell
node --test kolnd-hub-rust/src/screens/settings/settingsScreen.test.mjs
```

Cobrem: constantes/allowlists, normalização/formatação de accelerator, conversão
de `keydown`, `parseShortcutInput`, conflito canônico, selos de status,
validação de preferências gerais e do registro de uso, confirmação `Kolnd Hub`
e bloqueio da ação, duração/data/descrição de eventos, `isDateKey`,
`buildUsageFilters` (incluindo período invertido e allowlists), `unwrapIpcResponse`
e resolução do `invoke` do Tauri 2.

## Smoke manual

Servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via `file://`) e
abrir `screens/settings/settingsScreen-preview.html` (ex.:
`python -m http.server` dentro de `kolnd-hub-rust/src`). Conferir:

1. "Geral" abre com preferências atuais; alterar toggles/selects e "Salvar
   preferências" mostra toast de sucesso e mantém os valores.
2. "Atalhos" mostra os três cartões; capturar combinação, gravar (toast),
   conflito entre ações mostra erro no campo, "Desativar" limpa sem erro.
3. "Modo foco" alterna ativo (estado e selo mudam; `data-focus-mode` no `<html>`)
   e auto-saída.
4. "Registro de uso" mostra resumo e eventos; filtrar por página/tipo/período;
   exportar JSON/CSV mostra caminho mockado; "Limpar histórico" pede confirmação
   em modal destrutivo e zera a lista.
5. "Zona de perigo": "Desinstalar Kolnd Hub" abre modal; botão de confirmar fica
   desabilitado até digitar `Kolnd Hub` (qualquer caixa); confirmar aceita e
   informa que nenhuma ação destrutiva foi executada.
6. `?` dos botões abre o popover ActionHelp (instância global criada no preview).
