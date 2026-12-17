# Tela Configurações (Task 14)

Tela do novo Hub em vanilla ESM sem dependências (mesma decisão das Tasks 08–13),
consumindo os componentes base (`Button`, `Modal`, `Toast`, `ErrorState`) e os
tokens do tema. O backend Rust fica em `src-tauri/src/ipc/config.rs`,
`src-tauri/src/shortcuts.rs`, `src-tauri/src/uninstall/` e
`src-tauri/src/usage_log.rs`.

## Arquivos

| Arquivo                       | Conteúdo                                                                 |
| ----------------------------- | ------------------------------------------------------------------------ |
| `settingsScreen.mjs`          | Helpers puros + `createSettingsScreen` (controlador da tela)             |
| `uninstallFlow.mjs`           | Helpers puros + modais do fluxo de desinstalação (Task 16)               |
| `settingsScreen.css`          | Estilos com tokens da Task 08 + classes dos componentes base             |
| `settingsScreen.test.mjs`     | Testes de lógica pura (`node --test`, sem DOM)                           |
| `settingsScreenFlow.test.mjs` | Testes de fluxo da tela com fake DOM + invoke/eventos fake               |
| `uninstallFlow.test.mjs`      | Testes de lógica pura do fluxo de desinstalação (`node --test`, sem DOM) |
| `uninstallFlowFlow.test.mjs`  | Testes de fluxo dos modais de desinstalação (fake DOM + modais reais)    |
| `settingsScreen-preview.html` | Smoke manual com `invoke`/eventos mockados (sem Tauri)                   |
| `README.md`                   | Este documento                                                           |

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
screen.selectTab('usage') // 'general' | 'shortcuts' | 'usage' | 'danger'
await screen.loadTab('usage')
screen.setLocked(true) // trava a UI (Task 16 pode chamar ao iniciar desinstalação)
await screen.refreshLockStatus() // consulta config_flow_status
screen.isLocked()
screen.getActiveTab()
screen.getState() // estado interno (para inspeção/testes)
screen.destroy() // remove DOM, modais, região de toast própria e listeners
```

A tela chama os comandos Tauri (equivalentes aos canais do Electron):

| Comando Tauri                                 | Uso na tela                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| `config_general_get` / `config_general_set`   | preferências gerais (tema, idioma, aviso de crash, autostart)            |
| `prefs_get_usage_log` / `prefs_set_usage_log` | `usageLog` (`{ enabled, retentionDays }`)                                |
| `shortcuts_get` / `shortcuts_set`             | atalhos globais de HUD e Big Picture                                     |
| `usage_read` / `usage_summary`                | lista filtrada e resumo do registro de uso local                         |
| `usage_export`                                | exportar JSON/CSV via diálogo nativo "salvar como"                       |
| `usage_clear`                                 | apagar só arquivos `usage-AAAA-MM-DD.jsonl`                              |
| `usage_page_view` / `usage_record_app`        | eventos `page-view`, `app-launch` e `app-stop`                           |
| `config_flow_status`                          | `{ locked }` (desinstalação destrutiva em andamento)                     |
| `config_uninstall_confirm`                    | valida a frase digitada `Kolnd Hub` (case-insensitive; Task 14)          |
| `uninstall_hub_status`                        | status somente leitura do desinstalador do Hub                           |
| `uninstall_hub`                               | desinstala o Kolnd Hub (`Kolnd Hub`, wipe e backup opcionais)            |
| `uninstall_backup_data`                       | backup opcional de `%APPDATA%\kolnd-hub` (Documentos ou pasta escolhida) |
| `uninstall_open_logs`                         | abre `%APPDATA%\kolnd-hub\logs` no Explorador                            |

Eventos escutados pela tela: `uninstall:progress` (`{ stepId, status, progress, message? }`),
`uninstall:log` (linha de texto), `uninstall:complete` (resultado do Hub),
`uninstall:state` e `config:flow` (`{ locked }`).

O `invoke` devolve `{ success, data?, error? }`; `unwrapIpcResponse` valida o
formato e lança `Error` com a mensagem pt-BR do backend (sem ecoar valores).

## Visual

- Cabeçalho **hero** com ícone, sobrancelha, título e subtítulo + ação
  "Atualizar"; abas com ícones decorativos e indicador ativo em âmbar (a aba
  **Zona de perigo** ativa usa tom de perigo com contraste AA).
- Cards `surface-card` com cabeçalho (ícone + título + descrição), grids
  responsivos de campos (1280/900 px), switches nativos estilizados
  (`input[type=checkbox]` com `aria-describedby` apontando a descrição), selects
  com chevron local (data URI, sem rede) e botões com variantes
  primary/secondary/ghost/danger e estado ocupado ("Salvando…" + `aria-busy`).
- Zona de perigo destacada com borda/realce `--danger-border`, ícone de alerta
  e badge de disponibilidade, preservando o tom de perigo sem perder contraste.
- `prefers-reduced-motion` desliga animações/transições; `pointer: coarse`
  aumenta alvos; todos os valores usam tokens de `styles/tokens.css`.

## Seções

- **Geral**: tema (escuro, allowlist `dark`), idioma (`pt-BR`), aviso quando o Hub
  travar (`notifyOnCrash`) e iniciar com o Windows (desabilitado quando
  `autostartSupported` é falso). O botão "Salvar preferências" envia o patch
  validado (`validateGeneralPreferences` espelha as allowlists do backend).
  Chaves legadas de `config.json` (`launchKloudOnStart`/`modoFoco`) são ignoradas
  e descartadas na migração/gravação sem quebrar a leitura.
- **Atalhos**: cartões para HUD e Big Picture com estado
  (Desativado/Registrado/Inativo/Falha), captura de combinação por teclado
  (Esc cancela), gravação (`shortcuts_set`) e desativação (`null`/vazio sem erro).
  Entrada inválida e conflito entre ações são detectados localmente
  (`parseShortcutInput`, `findShortcutConflict`) e o backend ainda valida,
  registra em ponto único com rollback do atalho anterior e persiste na store.
  Evento `shortcuts:changed` atualiza a tela.
- **Registro de uso**: preferências (`enabled` e retenção 7/30/90, padrão 30),
  resumo (sessões, tempo total, apps/jogos mais usados, visualizações por
  página, últimos dias), filtros por período/tipo/página, lista de eventos,
  exportação JSON/CSV (diálogo nativo no backend) e limpeza com modal
  destrutivo — apaga só `usage-AAAA-MM-DD.jsonl`, preservando `kolnd-hub.log`.
  Nenhum dado sai da máquina; os eventos só têm ids, nomes exibidos, página,
  versão, ação e duração.
- **Zona de perigo**: carrega `uninstall_hub_status` (somente leitura) com botão
  "Atualizar status". O cartão do Kolnd Hub só habilita no app instalado com
  desinstalador disponível e abre o modal "Desinstalar o Kolnd Hub?": sequência
  explicada, opção de manter ou apagar dados (`%APPDATA%\kolnd-hub` e
  `%APPDATA%\absolem`, irreversível), backup voluntário com pasta de destino
  opcional (em branco usa Documentos), confirmação digitada `Kolnd Hub`,
  progresso/log ao vivo e modal final com "Abrir pasta de logs"/"Fechar".
  Durante o fluxo destrutivo a UI fica travada (`applyLocked` via
  `config:flow`/`uninstall:state` e `IpcFlowState` no backend: bandeja, X da
  janela e `app:shutdown` inertes). Nada é apagado se o desinstalador/MSI não
  for encontrado; a execução real é do backend Rust
  (`src-tauri/src/uninstall/`, `src-tauri/src/ipc/uninstall.rs`).

## Acessibilidade e segurança

- Sem `innerHTML`: todo DOM é criado com `createElement`/`textContent`.
- Abas com `role="tablist"`/`role="tab"`/`tabpanel`, `aria-selected`,
  `aria-controls` e navegação por setas/Home/End.
- `start()` mostra a aba ativa imediatamente com placeholder `role="status"` +
  `aria-live="polite"` e `aria-busy="true"` no painel enquanto o status do
  fluxo (`config_flow_status`) e os dados da aba ainda não responderam; trocar
  de aba também exibe o placeholder até a carga terminar. Falhas de carga
  viram `ErrorState` (`role="alert"`) com "Tentar novamente".
- Erros de campo com `role="alert"` e `aria-invalid`; toasts reutilizam o
  componente base (pausa em hover/foco, `role=alert` para erro).
- Modal destrutivo usa `createModal` (foco inicial em Cancelar, foco preso,
  Esc/backdrop/X fecha); o botão de confirmar só habilita com a frase `Kolnd Hub`.
- Foco visível global + anel nos inputs/selects; em `pointer: coarse`, alvos
  maiores; `prefers-reduced-motion` desliga transições.
- Sem requisições externas e sem telemetria.

## Testes

```powershell
node --test kolnd-hub-rust/src/screens/settings/settingsScreen.test.mjs `
  kolnd-hub-rust/src/screens/settings/settingsScreenFlow.test.mjs `
  kolnd-hub-rust/src/screens/settings/uninstallFlow.test.mjs `
  kolnd-hub-rust/src/screens/settings/uninstallFlowFlow.test.mjs
```

Cobrem: constantes/allowlists, normalização/formatação de accelerator, conversão
de `keydown`, `parseShortcutInput`, conflito canônico, selos de status,
validação de preferências gerais e do registro de uso, confirmação `Kolnd Hub`
e bloqueio da ação, duração/data/descrição de eventos, `isDateKey`,
`buildUsageFilters` (incluindo período invertido e allowlists), `unwrapIpcResponse`,
resolução do `invoke` do Tauri 2 e, no fluxo de desinstalação: frase
`Kolnd Hub`, habilitação do botão/gate do Hub, montagem de `args`/payload de
backup e normalização de progresso/resultado.
Os testes de fluxo com fake DOM (`../../test/fakeDom.mjs`, sem jsdom) cobrem
`start()` com placeholder antes do status, troca de abas por clique/teclado,
carregamento de todas as seções com respostas realistas, salvar/validar/erros,
captura de atalho, registro de uso (filtros/exportação/limpeza),
zona de perigo, eventos Tauri, bloqueio destrutivo, retry e `destroy`; nos
modais de desinstalação cobrem confirmação digitada, progresso/log ao vivo,
erro/retry, backup opcional e wipe.
Nenhum MSI/NSIS real é executado.

## Smoke manual

Servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via `file://`) e
abrir `screens/settings/settingsScreen-preview.html` (ex.:
`python -m http.server` dentro de `kolnd-hub-rust/src`). Conferir:

1. "Geral" abre com preferências atuais; alterar toggles/selects e "Salvar
   preferências" mostra toast de sucesso e mantém os valores.
2. "Atalhos" mostra os dois cartões; capturar combinação, gravar (toast),
   conflito entre ações mostra erro no campo, "Desativar" limpa sem erro.
3. "Registro de uso" mostra resumo e eventos; filtrar por página/tipo/período;
   exportar JSON/CSV mostra caminho mockado; "Limpar histórico" pede confirmação
   em modal destrutivo e zera a lista.
4. "Zona de perigo": mostrar status do Hub (disponível); "Atualizar status"
   reconsulta. "Desinstalar Kolnd Hub" abre o modal; trocar dados para "apagar";
   buscar backup com pasta escolhida mostra o caminho; o botão de confirmar só
   habilita com `Kolnd Hub`; confirmar simula progresso/log e o modal
   "Desinstalador do Kolnd Hub iniciado" (com aviso de falhas do wipe, se
   houver). Nenhum MSI/NSIS real é executado no preview.
5. `?` dos botões abre o popover ActionHelp (instância global criada no preview).
