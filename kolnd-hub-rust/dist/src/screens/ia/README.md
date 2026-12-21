# Página IA (Task 22) — sub-abas Absolem e OpenCode

Página principal **IA** do novo Hub em vanilla ESM sem dependências (mesma decisão
das Tasks 08–21), consumindo os componentes base (`Button`) e os tokens do tema
(Task 08). A entrada substitui o antigo item "Absolem" da topbar: o Absolem agora
vive na sub-aba `absolem` da aba IA, sem mudança funcional no aplicativo separado;
a sub-aba `opencode` hospeda o terminal integrado **OpenCode (Kolnd-IA)** da
Task 23 — PowerShell com PTY real (ConPTY no backend Rust), OpenCode carregada
automaticamente e logs internos em tempo real.

## Arquivos

| Arquivo                     | Conteúdo                                                            |
| --------------------------- | ------------------------------------------------------------------- |
| `iaPage.mjs`                | Helpers puros + `createIaPage` (controlador da página e sub-abas)   |
| `iaPage.css`                | Estilos com tokens da Task 08 + classes do Button                   |
| `iaPage.test.mjs`           | Testes de lógica pura (`node --test`, sem DOM)                      |
| `iaPageFlow.test.mjs`       | Testes de fluxo com fake DOM (Absolem, eventos, erros, abas)        |
| `absolemClient.mjs`         | Cliente IPC do shell (`app_launch`/`app_stop`/`app_status`)          |
| `absolemClient.test.mjs`    | Testes do cliente e validação dos snapshots do backend             |
| `opencodeTerminal.mjs`      | Controlador do terminal (IPC, estados, teclado/cola, logs, resize, pasta de trabalho e tela cheia) |
| `opencodeTerminal.css`      | Estilos do terminal (grade fixa + cursor), pasta de trabalho, tela cheia e logs |
| `opencodeTerminal.test.mjs` | Testes de lógica pura (validação IPC, teclado, dims, logs, cwd/tela cheia) |
| `terminalEmulator.mjs`      | Emulador VT/ANSI mínimo sem dependências (tela, cores, cursor, alt) |
| `terminalEmulator.test.mjs` | Testes de lógica pura do emulador                                   |
| `iaPage-preview.html`       | Smoke manual com topbar, mega menu, busca e IPC/eventos mockados    |
| `README.md`                 | Este documento                                                      |

Estilos dependem de `../../styles/index.css`, `../../components/button.css`,
`iaPage.css` e `opencodeTerminal.css` (carregados antes do preview). A navegação
principal fica em `../../navigation/` (`navigation.css`).

## Uso

```js
import { createIaPage } from "./screens/ia/iaPage.mjs";

const iaPage = createIaPage({
  doc: document,
  win: window,
  container: document.getElementById("app"),
  // invoke é opcional: sem ele, tenta `window.__TAURI__.core.invoke` ou
  // `window.__TAURI_INTERNALS__.invoke` (Tauri 2)
  absolemState: { status: "stopped" },
  absolemApp: {
    appId: "absolem",
    command: "Absolem.exe",
    cwd: "resources/programs/Absolem",
  },
  onLaunchAbsolem: async (args) => {
    // args já validados pelo backend (app_validate_launch); o shell chama
    // `app_launch` via `createAbsolemClient` e devolve o snapshot do backend.
    return { status: "running", startedAt, source: "hub" };
  },
  onStopAbsolem: async (appId) => {
    // shell chama `app_stop` e devolve o snapshot { status: "stopped" }.
    return { status: "stopped" };
  },
  onTabChange: (tab) => {},
});

iaPage.getElement(); // <section class="kolnd-ia">
iaPage.selectTab("absolem"); // ou 'opencode'
iaPage.openAbsolemTab();
iaPage.setAbsolemState({ status: "running", startedAt, source: "hub" });
iaPage.destroy();
```

### Sub-abas

- `ia: 'absolem' | 'opencode'`, com `absolem` como padrão. A barra usa
  `role="tablist"`/`role="tab"`/`role="tabpanel"`, `aria-selected`, foco "roving"
  e setas ←/→, Home e End. Painéis usam `hidden` (não há WebView nativo aqui).
- **Absolem**: entrada/visualização do aplicativo separado — status
  (`Parado`/`Em execução`/`Parando…`/`Erro`), descrição, botões Iniciar/Parar,
  horário/origem quando em execução, aviso de erro e observação de que o app
  mantém o mesmo comportamento. Nenhum Kanban/backend novo é simulado.
- **OpenCode**: terminal interativo PowerShell (Kolnd-IA) da Task 23. Ao abrir a
  sub-aba, o frontend chama `kolnd_ia_start({ args: { cols, rows } })`; o backend
  Rust sobe o PowerShell em ConPTY real, emite a saída em `kolnd-ia:data` e os
  logs internos em `kolnd-ia:log`. A digitação/colagem vai para `kolnd_ia_write`
  (`data`) e o redimensionamento para `kolnd_ia_resize` (`args: { cols, rows }`).
  Estados: `starting` (Iniciando terminal…), `ready` (OpenCode pronta), `error`
  (mensagem amigável + Tentar novamente) e `stopped` (botão **Abrir PowerShell
  com OpenCode**). Sair da sub-aba não encerra a sessão; `Parar` ou fechar a
  página/Hub encerra o processo.
- **Comando padrão `opencode.cmd`**: o backend sobe o PowerShell já executando
  o OpenCode (`OPENCODE_COMMAND = "opencode.cmd"` no Windows; `startup_script_for`
  usa o `.cmd` encontrado no `PATH`). A UI reflete isso no cabeçalho do terminal
  (`Comando padrão: opencode.cmd`, constante `OPENCODE_DEFAULT_COMMAND`) e no
  botão **Abrir PowerShell com OpenCode** (`aria-label`/`title` citam o comando).
  Esse botão fica visível quando o terminal está parado, inicia a sessão via
  `kolnd_ia_start` (sem executar nada no renderer), limpa a tela da sessão
  anterior, replica o snapshot inicial e devolve o foco ao terminal; cliques
  duplicados são bloqueados por `busy`.
- **Interação com a TUI**: o emulador interpreta os modos privados `CSI ? ... h/l`
  usados pela OpenCode: mouse `1000/1002/1003` com codificação SGR `1006`
  (clique, arrasto, soltar, roda e menu de contexto; clique em botões/abas da
  TUI funciona), bracketed paste `2004` (colagem de várias linhas entra como
  bloco único via `CSI 200~`/`CSI 201~`) e reporte de foco `1004` (`CSI I`/`CSI O`).
  `Ctrl+V` fica para o evento nativo `paste` (não envia `0x16`). Cliques fora da
  área reportada ou com os modos desligados não são interceptados (a página rola
  normalmente). `Parar → Abrir PowerShell com OpenCode` recomeça com a grade
  limpa (sem resíduos da sessão anterior).

#### Renderização da TUI (grade de caracteres)

A TUI é desenhada em linhas `.kolnd-terminal__row` com `display:flex` e altura
fixa igual à caixa de conteúdo real da fonte monoespaçada (`charRect.height` do
span de medição, 15 px em Consolas 13 px no Windows), aplicada inline em cada
linha e em `line-height`. Antes a linha usava `line-height: 1.45` (18,85 px),
maior que o glifo de 15 px: os fundos ANSI viravam faixas horizontais separadas
por riscos escuros e os blocos `█▀▄` do logo da OpenCode ficavam "fatiados".
Os runs são itens flex sem quebra (`white-space: pre`) preenchendo a altura
inteira da célula; `measureMetrics()` atualiza `cellWidth`/`cellHeight` a cada
medição. O emulador aplica BCE (apagar linha/tela/células com fundo ativo pinta
os espaços com esse fundo) e o controlador desenha o cursor em
`.kolnd-terminal__cursor` (bloco na célula, oculto quando `?25l` ou parado).
`fitTerminalDimensions` usa a mesma altura de célula, então linhas/colunas do
PTY cabem exatamente na área visível (sem cortar a barra inferior).

#### Tela cheia do terminal

- Botão **Tela cheia** no cabeçalho (rótulo/`aria-label`/`title` mudam para
  **Sair da tela cheia**), atalho **F11** (alterna; não envia sequência à TUI) e
  **Esc** (sai; em tela cheia não envia ESC ao PTY).
- O overlay move o `.kolnd-opencode` para `document.body` com
  `.kolnd-opencode--fullscreen` (fixo, `inset: 0`, `100vw × 100vh`, acima do
  shell), marca `#app` como `inert`/`aria-hidden="true"` (preservando valores
  anteriores) e mantém o cabeçalho próprio com o botão de sair. Ao sair, o
  elemento volta para o pai/posição original, o shell é restaurado, o foco volta
  ao terminal e o `ResizeObserver`/medição reenviam `kolnd_ia_resize`.
- Em paralelo, o frontend chama `kolnd_ia_fullscreen_set({ args: { active } })`
  (`async` + `spawn_blocking`): o backend guarda snapshot da janela (posição
  externa, tamanho interno, maximizada/tela cheia), chama `set_fullscreen(true)`
  e, ao sair, restaura exatamente o estado anterior (`plan_restore`); falha ao
  entrar faz rollback.
- `deactivate()` (troca de sub-aba) e `destroy()` saem da tela cheia, restauram
  o shell e avisam o backend; idempotente quando já inativo.

#### Pasta de trabalho configurável

- A linha **Pasta de trabalho** mostra o caminho atual (truncado por CSS com
  `title` e `aria-label` completos), botão **Escolher local** e **Restaurar
  padrão** (visível só com pasta personalizada); feedback acessível
  (`role="status"`, `role="alert"` em erro) com tons info/success/warning/error.
- `kolnd_ia_cwd_get` devolve `{ cwd, isDefault, defaultCwd, warning? }`.
  `kolnd_ia_pick_cwd` abre o seletor nativo de pasta do Windows
  (`IFileOpenDialog`/`FOS_PICKFOLDERS` via FFI COM em thread `spawn_blocking`
  com `CoInitializeEx` STA, dono da janela principal) e devolve
  `{ canceled, cwd, isDefault, defaultCwd, warning? }`; cancelar não altera
  nada. `kolnd_ia_cwd_reset` volta ao padrão (`%USERPROFILE%`).
- O backend nunca confia em caminho do renderer: valida forma (não vazio, ≤1024
  caracteres, sem controles, absoluto) e disco (existente e diretório) em
  `kolnd_ia/prefs.rs`, persiste de forma atômica em
  `%APPDATA%\kolnd-hub\kolnd-ia\prefs.json` (`{"cwd": "..."}` ou `null`) e o
  gerenciador resolve a pasta no `start`: configurada válida → usa; ausente/
  inválida → `%USERPROFILE%` com aviso amigável (log interno e `warning` na UI).
  O `pty.rs` passa `lpCurrentDirectory` em UTF-16 (`wide_null_path`),
  preservando acentos/espaços/Unicode.
- Trocar a pasta com o terminal em execução **não mata o processo**: a UI mostra
  o aviso "Pasta de trabalho alterada. Reinicie o terminal para usar a nova
  pasta." e o botão **Reiniciar agora** (stop + start com a nova pasta); parar o
  terminal limpa a pendência. O próximo `Iniciar` já usa a nova pasta.

Comandos IPC do terminal (todos `async` + `spawn_blocking`, validação Task 04 e
`IpcFlowState`): `kolnd_ia_start`, `kolnd_ia_write`/`kolnd_ia_input`,
`kolnd_ia_resize`, `kolnd_ia_stop`, `kolnd_ia_state_get`, `kolnd_ia_cwd_get`,
`kolnd_ia_pick_cwd`, `kolnd_ia_cwd_reset`, `kolnd_ia_fullscreen_set`.

### Lançamento do Absolem via IPC validado

`launchAbsolem()`/`validateAndLaunchAbsolem()`:

1. Monta `{ appId: 'absolem', command, cwd }` e valida localmente os mesmos
   limites do backend (`appId` 100, `command` 4096, `cwd` 1024 bytes UTF-8;
   `appId` precisa ser `absolem`).
2. Chama o IPC `app_validate_launch({ args })` (Task 04) e confere a resposta
   `{ success, data }` (`parseValidatedLaunchArgs`).
3. Só com a validação aceita chama o gancho `onLaunchAbsolem(args)` do shell.
   Falha no IPC, resposta inválida ou ausência do gancho bloqueiam o lançamento
   e mostram erro acessível (`role="alert"`).

No shell (`dist/app.mjs`), `createAbsolemClient` liga os ganchos aos comandos
Rust `app_launch`, `app_stop` e `app_status` (equivalente aos `app:*` do
Electron, sem `:` no nome do comando). O backend resolve o executável
`programs/Absolem/Absolem.exe` a partir dos recursos/instalação do Hub (nunca de
um caminho informado pelo renderer), monitora o processo, emite `app:status` e
trata a elevação exigida pelo Absolem via UAC (`ShellExecuteEx runas`); o
cancelamento do UAC vira erro amigável e o estado continua `Parado`.

A página assina `app:status` (quando há evento Tauri disponível) e aplica o
snapshot com `extractAbsolemState`, ignorando payloads inválidos ou de outro
app. O gancho de lançamento pode devolver um snapshot (`running`/`stopped`/
`error`) para atualizar a UI imediatamente; o botão Parar usa o retorno de
`onStopAbsolem` (ou marca `stopped` em sucesso) e reabilita o Iniciar. Cliques
duplicados são bloqueados por `launching`/`stopping`.

Pendências de paridade com o Absolem do Electron (fora do backend atual):
aba Kanban/Organizador (`organizadorGet`) e detecção de instância aberta fora
do Hub (processos em segundo plano/WMI); o servidor local de controle
(pipe/token `KOLND_HUB_CONTROL_*`) ainda não existe no backend Rust — o env
`ABSOLEM_HUB_VERSION` é repassado quando o processo abre sem elevação.

## Testes

```powershell
node --test kolnd-hub-rust/src/screens/ia/iaPage.test.mjs
node --test kolnd-hub-rust/src/screens/ia/iaPageFlow.test.mjs
node --test kolnd-hub-rust/src/screens/ia/absolemClient.test.mjs
node --test kolnd-hub-rust/src/screens/ia/terminalEmulator.test.mjs
node --test kolnd-hub-rust/src/screens/ia/opencodeTerminal.test.mjs
node --test kolnd-hub-rust/src/navigation/navigation.test.mjs
```

Cobrem: sub-abas, navegação por teclado, estado do Absolem, formatação de
horário/origem, validação de argumentos, parsing da resposta IPC, fluxo
validate-before-launch, bloqueio em falha, ganchos/cliente do shell, eventos
`app:status`, erros acessíveis e bloqueio de cliques duplicados (fake DOM); no
terminal: validação de payloads (status/data/log/snapshot/cwd/pick-cwd),
estados visuais, teclado (setas, Ctrl, Alt, F1–F12), colagem, cálculo de
colunas/linhas, formatação/cópia de logs, pasta de trabalho (carga, escolher,
cancelar, erro, reset, pendência de reinício), tela cheia (overlay, shell
inerte, foco, resize, Esc/F11, restauração, destroy), mouse SGR/roda,
bracketed paste, reporte de foco, botão **Abrir PowerShell com OpenCode** com o
comando padrão `opencode.cmd` e o emulador VT/ANSI
(cursor, limpeza, BCE, SGR 16/256/truecolor, tela alternativa, resize,
UTF-16, modos de mouse/colagem/foco); na navegação: ausência de
"Absolem" na topbar/mega menu, IA presente, busca por IA/Absolem/OpenCode e
continuidade do controle (`page.open` com `absolem`/`organizador` → IA +
sub-aba Absolem).

## Smoke manual

Servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via `file://`) e
abrir `screens/ia/iaPage-preview.html`. Conferir:

1. Topbar mostra **IA** (sem item Absolem); "Mais" abre o mega menu com IA.
2. Sub-aba Absolem mostra status Parado; Iniciar chama `app_validate_launch` e o
   mock muda para Em execução; Parar volta para Parado.
3. Sub-aba OpenCode abre o terminal mockado (PowerShell/OpenCode), mostra status
   "OpenCode pronta", o comando padrão `opencode.cmd` e o botão **Abrir
   PowerShell com OpenCode** quando parado, aceita digitação (eco no terminal),
   alterna o painel de logs e permite Parar/Abrir; o preview também mocka
   `kolnd_ia_cwd_get/pick_cwd/cwd_reset/fullscreen_set` (os controles de pasta e
   tela cheia funcionam no preview quando o mock responde).
4. "Buscar…" acha "IA", "Absolem" e "OpenCode"; escolher OpenCode abre a sub-aba.
5. "Simular pedido do Absolem (controle)" navega para IA e abre a sub-aba Absolem.

No aplicativo Tauri real (`dist/index.html` + `dist/app.mjs` com
`serve-dev.ps1`), o smoke valida os IPCs de verdade: Iniciar/Parar do Absolem
(com UAC quando o executável empacotado exige `requireAdministrator`; cancelar
mostra erro amigável), status via `app:status`, e no terminal o PTY ConPTY com
`powershell.exe` já iniciando `opencode.cmd` (ou o executável encontrado no PATH,
preferindo `.cmd`), digitação/colagem,
redimensionamento, logs em tempo real, Parar/Iniciar e encerramento sem
processos órfãos. O processo PowerShell não pode ser encerrado por timeout
artificial (o antigo limite de 5 s derrubava a OpenCode logo após abrir).

### API do OpenCode, código de início e botão Reiniciar

- A área **Início do OpenCode** na sub-aba OpenCode tem dois campos linha
  única: **API do OpenCode** (referência `provedor/modelo` ou objeto JSON de
  configuração; 2000 caracteres; modelo até 200) e **Código executado ao
  iniciar** (até 1000 caracteres, sem caracteres de controle/quebra de linha),
  com botão **Salvar inicialização** e feedback acessível
  (`role="status"`/`role="alert"`). Helpers puros: `normalizeStartupPayload`,
  `validateStartupForm` (espelham o backend). O preview mocka
  `kolnd_ia_startup_get`/`kolnd_ia_set_startup`.
- Persistência em `%APPDATA%\kolnd-hub\kolnd-ia\prefs.json` (`opencodeApi` e
  `startupCommand`, preservando `cwd`); IPC `kolnd_ia_startup_get` e
  `kolnd_ia_set_startup({ args: { api, startup } })` — `async` +
  `spawn_blocking`, validação Task 04, `IpcFlowState`, `IpcResponse` pt-BR e
  log sem conteúdo.
- No lançamento (`kolnd_ia_start`), o backend passa `OPENCODE_CONFIG_CONTENT`
  no bloco de ambiente do `CreateProcessW` (JSON seguro via `serde_json`; se a
  API for objeto JSON é usada como está; senão `{"model":"..."}`), nunca na
  linha de comando. Quando há API configurada a OpenCode inicia com
  `--standalone` (servidor privado da sessão) para aplicar a configuração; sem
  API usa `opencode.cmd` normal. O código de início e o comando da OpenCode são
  montados num script PowerShell executado já na abertura do processo
  (`-NoLogo -NoProfile -NoExit -EncodedCommand`), com o código de início na
  primeira linha antes da OpenCode (e também no fallback PowerShell sem OpenCode).
- O botão **Reiniciar** fica visível no cabeçalho enquanto houver sessão e faz
  stop + start aplicando pasta/API/código atuais; alterações com o terminal
  rodando mostram o aviso com **Reiniciar agora** e não derrubam o processo em
  silêncio.
