# Tela Meu PC (Task 13)

Tela do novo Hub em vanilla ESM sem dependências (mesma decisão das Tasks
08–12), consumindo os componentes base (`Button`, `Modal`, `Toast`,
`ErrorState`, `SearchInput`) e os tokens do tema. O backend Rust fica em
`src-tauri/src/system/`, `src-tauri/src/hud/` e `src-tauri/src/ipc/system/`.

Nenhum dado do PC sai da máquina: sem telemetria, sem requisições externas e
sem log de valores do sistema. O motor PresentMon é **embarcado** em
`resources/fps/PresentMon-2.6.0-x64.exe` e nunca é baixado em runtime.

## Arquivos

| Arquivo                    | Conteúdo                                                       |
| -------------------------- | -------------------------------------------------------------- |
| `meuPcScreen.mjs`          | Helpers puros + `createMeuPcScreen` (controlador da tela)      |
| `meuPcScreen.css`          | Estilos com tokens da Task 08 + classes dos componentes base   |
| `meuPcScreen.test.mjs`     | Testes de lógica pura (`node --test`, sem DOM)                 |
| `meuPcScreenFlow.test.mjs` | Testes de fluxo das 11 abas com fake DOM + invoke/eventos fake |
| `meuPcScreen-preview.html` | Smoke manual com `invoke` mockado (sem Tauri)                  |
| `README.md`                | Este documento                                                 |

Dependências de estilo: `../../styles/index.css`, `../../components/button.css`,
`../../components/actionHelp.css`, `../../components/modal.css`,
`../../components/toast.css`, `../../components/errorState.css`,
`../../components/searchInput.css` (nesta ordem), antes de `meuPcScreen.css`.

## Uso

```js
import { createMeuPcScreen } from './screens/meuPc/meuPcScreen.mjs'

const screen = createMeuPcScreen({
  doc: document,
  win: window,
  container: document.getElementById('app'),
  // invoke é opcional: sem ele, tenta `window.__TAURI__.core.invoke` ou
  // `window.__TAURI_INTERNALS__.invoke` (Tauri 2)
  invoke: (command, args) => window.__TAURI__.core.invoke(command, args)
})

screen.start() // monta a tela e carrega a primeira aba
screen.selectTab('hud') // ativa uma aba (carrega sob demanda)
screen.reloadActiveTab() // recarrega a aba atual
screen.toggleHudOverlay() // mostra/oculta a sobreposição do HUD
screen.destroy() // remove DOM, modais, timers e inscrições de evento
```

O `invoke` devolve `{ success, data?, error? }`; `unwrapIpcResponse` valida o
formato e lança `Error` com a mensagem pt-BR do backend (sem ecoar valores).

## Abas e comandos Tauri

| Aba             | Comandos Tauri                                                                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Início          | `system_startup_get`, `system_startup_toggle`, `system_startup_set_importance`                                                                                    |
| Vídeo e energia | `system_video_get`                                                                                                                                                |
| Atualizações    | `system_winget_list({ force })`, `system_winget_upgrade({ payload: { id } })`, `system_winget_cancel`                                                             |
| Rede/DNS        | `system_network_get`                                                                                                                                              |
| Limpeza         | `system_temp_preview`, `system_temp_clean`                                                                                                                        |
| Programas       | `system_programs_get`                                                                                                                                             |
| Saúde           | `system_health_history`, `system_health_collect`                                                                                                                  |
| Memória         | `system_ram_get`, `system_ram_optimize`, `system_ram_purge`                                                                                                       |
| Benchmark       | `system_benchmark_results`, `system_benchmark_cpu({ payload })`, `system_benchmark_save_gpu({ payload: { score } })`                                              |
| Monitor         | `system_hwmon_start({ payload: { intervalMs } })`, `system_hwmon_stop`, `system_hwmon_sample` + evento `system:hwmon`                                             |
| HUD FPS         | `system_hud_status`, `system_hud_config_set({ payload })`, `system_hud_fps`, `system_hud_hotkey_enable`, `system_hud_hotkey_disable` + evento `system:hud-toggle` |

## Recursos

- **Inicialização**: lista Run/Run32/pastas com status `StartupApproved`, origem
  (registro/pasta, 32/64 bits, usuário/sistema), ativa/desativa itens do usuário
  e permite definir a importância (`critico`/`recomendado`/`opcional`/`inutil`)
  persistida em `startupImportance`.
- **Vídeo e energia**: adaptadores, resolução/taxa, escala do Windows
  (`AppliedDPI`) e plano de energia ativo via `powercfg` — somente leitura.
- **Atualizações**: lista do winget com cache de 10 min (`force` ignora),
  atualização individual com cancelamento cooperativo e timeout curto.
- **Rede/DNS**: adaptadores ativos e servidores DNS — somente leitura.
- **Limpeza**: pré-visualização (total e lista) e limpeza confirmada por modal
  destrutivo; somente arquivos com mais de 24 h nas raízes TEMP/TMP,
  `%LOCALAPPDATA%\Temp` e `%SystemRoot%\Temp`.
- **Programas**: nome, versão, fabricante, tamanho, escopo/arquitetura e se há
  desinstalador suportado (o comando de desinstalação nunca vai ao renderer).
- **Saúde**: amostras agregadas (RAM, disco do sistema) com histórico local
  limitado a 500 amostras / 30 dias na chave `saudeHistory`.
- **Memória**: total/em uso/disponível/cache/standby/commit, top 10 processos
  por working set, otimização de working sets (sem elevação) e limpeza da
  standby list com UAC explícito (cancelar o UAC não altera nada).
- **Benchmark**: CPU determinístico em Rust (1 thread por núcleo, máx. 8) e GPU
  via WebGL no WebView; resultados (últimos 20) salvos localmente em
  `%APPDATA%\kolnd-hub\system\benchmark.json`.
- **Monitor**: amostragem leve de CPU/RAM/disco; usa o evento `system:hwmon`
  quando o Tauri está disponível e cai em polling de `system_hwmon_sample` no
  preview/fallback.
- **HUD FPS**: motor PresentMon embarcado em `resources/fps` (conferido pelo
  tamanho; nunca baixado em runtime), leitura do sink `latest.json` do agente
  (`%ProgramData%\Kolnd Hub\capture`), sobreposição local com FPS/frametime/
  processo, configuração validada (atalho, visibilidade, largura, escala,
  opacidade) e atalho global via `RegisterHotKey` (Win32, sem dependência nova).

## Testes

```powershell
node --test kolnd-hub-rust/src/screens/meuPc/meuPcScreen.test.mjs `
  kolnd-hub-rust/src/screens/meuPc/meuPcScreenFlow.test.mjs
```

Cobrem: `normalizeSearchText`, `formatBytes`/`formatPercent`/`formatNumber`,
`importanceLabel`, `unwrapIpcResponse`, `createTauriInvoke`, `listenTauriEvent`,
resumos de temporários/winget/RAM, `filterPrograms`, normalização e formatação
da leitura de FPS, `normalizeAccelerator`/`acceleratorFromKeyEvent`/
`formatAcceleratorLabel` e `validateHudForm`; e, nos testes de fluxo com fake
DOM (`../../test/fakeDom.mjs`, sem jsdom), o carregamento acessível
(`role="status"`/`aria-busy`) e as 11 abas (Início, Vídeo e energia,
Atualizações, Rede/DNS, Limpeza, Programas, Saúde, Memória, Benchmark,
Monitor e HUD FPS) com respostas realistas, ações, modais, erros/retry,
eventos Tauri, fallback de polling do monitor, overlay do HUD e `destroy`.
Abas com falha de IPC exibem `ErrorState` (`role="alert"`) com "Tentar
novamente"; estados vazios e bloqueios ficam visíveis.

## Smoke manual

Servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via `file://`) e
abrir `screens/meuPc/meuPcScreen-preview.html` (ex.:
`python -m http.server` dentro de `kolnd-hub-rust/src`). Conferir:

1. Abre na aba **Início** com 3 itens; alternar importância e desativar/ativar
   “OneDrive” atualiza a lista (o item de sistema fica somente leitura).
2. **Vídeo e energia** mostra resolução, escala, plano ativo e planos.
3. **Atualizações** lista 2 itens; “Atualizar” remove o item e mostra toast;
   “Cancelar atualização em andamento” mostra o retorno do mock.
4. **Rede/DNS** mostra adaptadores e chips de DNS; **Limpeza** mostra resumo e
   lista; confirmar no modal destrutivo exibe o toast do resultado.
5. **Programas** filtra por nome/fabricante/versão sem acento.
6. **Saúde** mostra a amostra mais recente e o histórico; “Coletar amostra
   agora” adiciona uma nova.
7. **Memória** mostra cartões, barra e processos; otimizar e limpar standby
   exibem toasts (limpar standby abre confirmação).
8. **Benchmark** executa CPU e GPU (WebGL no Edge) e adiciona resultados.
9. **Monitor** inicia/para a amostragem e atualiza os cartões.
10. **HUD FPS** mostra motor embarcado, FPS `live`, salvar configuração,
    capturar atalho e a sobreposição fixa no canto inferior esquerdo.
