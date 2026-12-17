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
| `opencodeTerminal.mjs`      | Controlador do terminal (IPC, estados, teclado/cola, logs e resize) |
| `opencodeTerminal.css`      | Estilos do terminal e do painel de logs                             |
| `opencodeTerminal.test.mjs` | Testes de lógica pura (validação IPC, teclado, dims, logs)          |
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
  (mensagem amigável + Tentar novamente) e `stopped` (Iniciar). Sair da sub-aba
  não encerra a sessão; `Parar` ou fechar a página/Hub encerra o processo.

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
terminal: validação de payloads (status/data/log/snapshot), estados visuais,
teclado (setas, Ctrl, Alt, F1–F12), colagem, cálculo de colunas/linhas,
formatação/cópia de logs e o emulador VT/ANSI (cursor, limpeza, SGR
16/256/truecolor, tela alternativa, resize, UTF-16); na navegação: ausência de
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
   "OpenCode pronta", aceita digitação (eco no terminal), alterna o painel de
   logs e permite Parar/Iniciar.
4. "Buscar…" acha "IA", "Absolem" e "OpenCode"; escolher OpenCode abre a sub-aba.
5. "Simular pedido do Absolem (controle)" navega para IA e abre a sub-aba Absolem.

No aplicativo Tauri real (`dist/index.html` + `dist/app.mjs` com
`serve-dev.ps1`), o smoke valida os IPCs de verdade: Iniciar/Parar do Absolem
(com UAC quando o executável empacotado exige `requireAdministrator`; cancelar
mostra erro amigável), status via `app:status`, e no terminal o PTY ConPTY com
`powershell.exe`, `opencode` carregada (quando no PATH), digitação/colagem,
redimensionamento, logs em tempo real, Parar/Iniciar e encerramento sem
processos órfãos. O processo PowerShell não pode ser encerrado por timeout
artificial (o antigo limite de 5 s derrubava a OpenCode logo após abrir).
