# Tela Meu PC (Task 13)

Tela do novo Hub em vanilla ESM sem dependências (mesma decisão das Tasks
08–12), consumindo os componentes base (`Button`, `Modal`, `Toast`,
`ErrorState`, `SearchInput`) e os tokens do tema. O backend Rust fica em
`src-tauri/src/system/`, `src-tauri/src/hud/` e `src-tauri/src/ipc/system/`.

Nenhum dado do PC sai da máquina: sem telemetria e sem log de valores do
sistema. A única requisição externa é o **teste de velocidade**, iniciado por
ação explícita do usuário contra endpoints neutros da Cloudflare Speed
(`speed.cloudflare.com/__down` e `__up`), com bytes anônimos e sem salvar o
resultado. O motor PresentMon é **embarcado** em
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

| Aba             | Comandos Tauri                                                                                                                                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Início          | `system_startup_get`, `system_startup_toggle`                                                                                                                                                                                                                                                                        |
| Vídeo e energia | `system_video_get`, `system_video_power_plan_set({ payload: { id } })`, `system_video_mode_set({ payload: { displayId, width, height, refreshHz } })`, `system_video_scale_set({ payload: { displayId, percent } })`, `system_video_change_confirm`, `system_video_change_revert` + evento `system:display-reverted` |
| Atualizações    | `system_winget_list({ force })`, `system_winget_upgrade({ payload: { id } })`, `system_winget_cancel`                                                                                                                                                                                                                |
| Rede            | `system_speedtest_start` (3 rodadas em sequência), `system_speedtest_cancel` + evento `system:speedtest-progress`                                                                                                                                                                                                       |
| Limpeza         | `system_temp_preview`, `system_temp_clean`                                                                                                                                                                                                                                                                           |
| Programas       | `programas_list`, `programas_uninstall_one({ payload: { id, elevated } })` (canal equivalente a `programas:list`/`programas:uninstall-one`)                                                                                                                                                                                                                                   |
| Saúde           | `system_health_history`, `system_health_collect`, `saude_windows_start`, `saude_windows_status`, `saude_windows_cancel`, `saude_discos_get({ payload: { elevated? } })`, `saude_discos_refresh`, `saude_tendencia_get_history`, `saude_tendencia_clear_history`, `saude_tendencia_get_alertas`, `saude_tendencia_set_alertas({ payload: boolean })` + evento `saude-windows:progress` |
| Memória         | `system_ram_get`, `system_ram_optimize`, `system_ram_auto_get`, `system_ram_auto_set({ payload: { enabled, intervalMinutes } })` + evento `system:ram-auto`                                                                                                                                      |
| Benchmark       | `system_benchmark_results`, `system_benchmark_cpu({ payload })`, `system_benchmark_save_gpu({ payload: { score } })`, `system_benchmark_clear`                                                                                                                                                                        |
| Monitor         | `system_hwmon_start({ payload: { intervalMs } })`, `system_hwmon_stop`, `system_hwmon_sample` + evento `system:hwmon`                                                                                                                                                                                                |
| HUD FPS         | `system_hud_status`, `system_hud_config_set({ payload })`, `system_hud_fps`, `system_hud_fps_activate`, `system_hud_hotkey_enable`, `system_hud_hotkey_disable` + evento `system:hud-toggle`                                                                                                                           |

## Recursos

- **Inicialização**: lista Run/Run32/pastas com status `StartupApproved`, origem
  (registro/pasta, 32/64 bits, usuário/sistema) e ativa/desativa itens do
  usuário. A importância (`critico`/`recomendado`/`opcional`/`inutil`) é
  exibida apenas como informação (classificada automaticamente; valores legados
  em `startupImportance` ainda são respeitados na leitura) e não pode ser
  alterada pela interface. Itens do sistema são somente leitura.
- **Vídeo e energia**: monitores reais (`\\.\DISPLAYn`), resoluções e taxas
  suportadas, escala DPI por monitor e plano de energia ativo (`powercfg`).
  Permite alterar: plano ativo (GUID validado contra `powercfg /list`),
  resolução/taxa e escala com validação contra a enumeração do Windows; toda
  mudança de tela pede confirmação em 10 s e é revertida automaticamente se
  não confirmada (evento `system:display-reverted`). O backend usa
  `EnumDisplaySettingsW`/`ChangeDisplaySettingsExW` e DisplayConfig direto no
  Win32, sem dependências novas; o renderer só envia ids de monitor validados e
  valores dos modos enumerados.
- **Atualizações**: lista do winget com cache de 10 min (`force` ignora),
  parser robusto para a tabela pt-BR/en-US (cabeçalhos localizados, ANSI,
  rodapés, saída degenerada das flags `--accept-*`, markers de "nenhuma
  atualização"), atualização individual, fila "Atualizar todos" sequencial com
  progresso, cancelamento cooperativo e detalhes/erro por item.
  Cada item também tem um checkbox acessível (`role="checkbox"`,
  `aria-checked`, `aria-label` "Selecionar atualização …", foco visível via
  `.kolnd-winget-check`) para marcar alguns itens e usar **Atualizar
  selecionados**: o contador `.kolnd-winget-selection__count` mostra
  "X itens selecionados" (ou "1 item selecionado") e o botão de lote só fica
  habilitado com ao menos 1 marcado (`describeWingetSelection`). O lote reusa
  a mesma fila/`system_winget_upgrade` sequencial do "Atualizar todos",
  atualizando **apenas** os selecionados, com barra de progresso, cancelamento
  cooperativo e resumo "Lote concluído: …" (toast + aviso inline). A seleção
  fica só na memória da tela (`Set` de ids), é zerada ao recarregar a aba
  (`loadTab`/`reloadActiveTab`) ou a lista após um lote, e itens em busy
  (atualizando) ficam com checkbox desabilitado e ignoram cliques até terminar.
  Estados/transições respeitam `prefers-reduced-motion` e alvos maiores em
  `pointer: coarse`.
- **Rede**: a aba exibe somente o cartão **Teste de rede**, sem adaptadores,
  servidores, backup, ranking ou qualquer alteração de configuração de rede.
  O botão "Testar rede" abre a confirmação ("Iniciar teste"/"Agora não") e o
  teste roda **3 rodadas** (`SPEED_TEST_ROUNDS`) de `system_speedtest_start`,
  cada uma com download (~5 s) e upload (~4 s) em Mbps e latência (ping em ms,
  TTFB do download), ~30 s no total. O primeiro ~20% de cada rodada é
  descartado como aquecimento; o resultado final é a **média** das rodadas para
  download, upload e ping (mais estável), com jitter calculado pela diferença
  média entre as latências. O progresso acessível mostra a rodada atual, as
  etapas Ping/Download/Upload (`role="progressbar"` + `aria-live`), detalhe de
  bytes/tempo e botão Cancelar; os cards finais são **Download** (Mbps),
  **Upload** (Mbps) e **Ping** (ms). Há estado vazio inicial ("Nenhum teste de
  rede realizado ainda.") e falhas mostram alerta `role="alert"` com "Tentar
  novamente". A aba não chama `system_network_get` nem os comandos legados de
  configuração de rede (que continuam registrados no backend apenas para
  compatibilidade).
  O backend (`src-tauri/src/system/speedtest.rs`, WinHTTP nativo sem
  dependências novas) usa os endpoints públicos
  `https://speed.cloudflare.com/__down?bytes=N` (GET) e
  `https://speed.cloudflare.com/__up?bytes=N` (POST) com blocos moderados
  (10 MB download / 5 MB upload, tetos de 200 MB / 100 MB), timeouts por
  requisição, total de 20 s por rodada e um teste por vez (`IpcFlowState` +
  `SpeedTestState`). Nada é salvo em disco; IP/URL/host não entram em log nem
  no resultado. Erros de rede/timeout/HTTP não-2xx viram mensagens amigáveis
  com retry.
- **Limpeza**: pré-visualização (total e lista) e limpeza confirmada por modal
  destrutivo; somente arquivos com mais de 24 h nas raízes TEMP/TMP,
  `%LOCALAPPDATA%\Temp` e `%SystemRoot%\Temp`.
- **Programas**: nome, versão, fabricante, tamanho, escopo/arquitetura e se há
  desinstalador suportado (o comando de desinstalação nunca vai ao renderer).
  Desinstalação por item com modal destrutivo, execução sem shell (MSI sempre
  elevado; EXE direto e retry "Executar como administrador" via UAC quando
  necessário), estado "Desinstalando…", laudo/erro por item e atualização da
  lista ao final; componentes do próprio Hub/Kloud e interpretadores de script
  são bloqueados.
- **Saúde**: além do histórico agregado legado (`system_health_history` /
  `system_health_collect`, chave `saudeHistory` do store), a aba expõe os canais
  equivalentes do Electron:
  - **Saúde do Windows**: `saude_windows_start` dispara DISM (CheckHealth →
    ScanHealth → RestoreHealth) e depois `sfc /scannow` com um único UAC
    explícito e thread própria; `saude_windows_status`/`saude_windows_cancel`
    consultam/cancelam entre estágios (arquivo `stop.flag`); o progresso chega
    pelo evento `saude-windows:progress` (percentual ASCII, estágio e resumo
    redigido). O último resultado fica em
    `%APPDATA%\kolnd-hub\saude\windows-last.json`.
  - **Saúde dos discos**: `saude_discos_get` lê discos/volumes sem UAC (cache
    em memória de 60 s) e somente com `{ elevated: true }` abre um UAC para os
    contadores SMART (desgaste, horas ligado, temperatura, erros);
    `saude_discos_refresh` ignora o cache. Campo ausente nunca vira número:
    cada valor traz `motivo`. Uma leitura elevada válida registra uma amostra
    (sem nome/rótulo/serial) no histórico de tendência.
  - **Tendência e alertas**: `saude_tendencia_get_history`,
    `saude_tendencia_clear_history`, `saude_tendencia_get_alertas` e
    `saude_tendencia_set_alertas({ payload: boolean })` usam arquivos JSON
    próprios em `%APPDATA%\kolnd-hub\saude\` (`history.json`/`alertas.json`,
    escrita atômica, leitura tolerante; cap 500 amostras / 30 dias). A
    avaliação de limites (`system/saude/alertas.rs`) tem histerese, borda de
    subida e dedupe diário; ao ligar os alertas a amostra mais recente (≤ 60
    min) é avaliada na hora.
  - **Visual da aba**: o topo mostra o cartão **Visão geral da saúde** com
    selo de estado geral, texto ao vivo (`role="status"`) e quatro
    indicadores (Saúde do Windows, Discos monitorados, Alertas de saúde e
    Amostras na tendência). Abaixo vêm os cartões `.kolnd-health-card` de
    **Saúde do Windows** (barra de progresso `role="progressbar"` com
    `aria-valuemin/max/now` e `aria-valuetext`, etapas DISM→SFC com
    `aria-current="step"`, resultado e log), **Saúde dos discos** (um cartão
    por disco com tons de estado, métricas de SMART, medidor de desgaste e
    barra de espaço livre por volume, ambos `role="progressbar"`),
    **Tendência e alertas** (interruptor `role="switch"`, chips das
    condições ativas e histórico) e **Histórico de saúde** (amostras legadas).
    Estados vazios e indisponíveis têm texto próprio em pt-BR; os estilos
    novos ficam escopados em `.kolnd-health-*` no `meuPcScreen.css` usando
    apenas tokens de `styles/tokens.css` (sem cores literais).
  Todos os comandos são `async` + `spawn_blocking`, validam payload (Task 04) e
  checam `IpcFlowState` antes do despacho; nada de telemetria ou dado pessoal.
- **Memória**: total/em uso/disponível/cache/standby/commit, top 10 processos
  por working set e otimização de working sets (trim, sem elevação/UAC). A
  limpeza manual da standby list com UAC não é mais exposta na aba (o comando
  `system_ram_purge` continua no backend, mas não é chamado pelo frontend). A
  seção **Limpeza automática** permite ativar/desativar e programar o intervalo
  (inteiro de 1 a 60 min; padrão **ativada a cada 10 min**), com validação
  inline, feedback acessível e estado real (próxima execução, última execução e
  resultado). O backend (`src-tauri/src/system/ram_auto.rs`) persiste em
  `%APPDATA%\kolnd-hub\system\ram-auto.json` (escrita atômica, leitura
  tolerante), agenda a primeira execução só depois do intervalo completo, roda
  somente `trim_working_sets` (sem UAC, sem fechar programas) em thread própria
  `kolnd-ram-auto` sem sobreposição, para ao desabilitar e no shutdown, e emite
  `system:ram-auto` a cada início/término/alteração de preferência.
- **Benchmark**: tecla "Executar benchmark" roda GPU (WebGL no WebView, com
  fallback 2D) e CPU (carga determinística em Rust, 1 thread por núcleo, máx.
  8) na sequência; também há botões individuais. Visual com hero card,
  perfil Games/IA local/Geral (só muda o destaque), gauge de aproveitamento,
  cards de CPU/GPU com recorde pessoal e delta (`↑/↓ %`) vs. execução anterior,
  histórico com badge de variação, modal destrutivo "Limpar histórico"
  (`system_benchmark_clear`) e persistência local dos últimos 20 resultados em
  `%APPDATA%\kolnd-hub\system\benchmark.json`.
- **Monitor**: amostragem leve de CPU/RAM/disco/GPU/rede/processos; usa o
  evento `system:hwmon` quando o Tauri está disponível e cai em polling de
  `system_hwmon_sample` no preview/fallback. Mostra cartões de CPU, RAM, disco
  do sistema livre, GPU (uso/VRAM), **Modelo da CPU**, **Modelo da GPU**,
  **Tempo de atividade** (`uptimeSeconds`), **Temperatura da CPU** (ACPI
  aproximada sem elevação, ou driver quando houver), **Temperatura da GPU**
  (NVML), **Bateria** (só quando há bateria, com % e estado) e status do
  PawnIO; cartão **Uso de energia** com total estimado e linhas CPU/GPU/
  plataforma em W, cada uma com selo de origem (`Medido`/`Estimado`/
  `Indisponível`). Barras acessíveis (`role="progressbar"`) coloridas por
  estado (verde/amarelo/vermelho) para CPU, RAM, disco ocupado, GPU,
  temperatura (escala 0–110 °C) e bateria; gráficos sparkline SVG de CPU, RAM,
  GPU, Disco usado e Rede (pico, escala automática) com as últimas 40 amostras;
  taxa de rede (bytes/s) a partir dos contadores Win32 `GetIfTable`; lista dos
  8 maiores processos por memória ou CPU aproximada (variação de
  `GetProcessTimes`) com PID, memória, CPU e **Tempo de CPU** acumulado
  (`formatCpuTime`); avisos de dependência de sensores avançados (PawnIO) e
  NVML; pausar/retomar, intervalo, erro com "Tentar novamente" e estado vazio.
- **HUD FPS**: motor PresentMon 2.6.0 embarcado em `resources/fps` (cópia
  versionada de `kolnd-hub/resources/fps`, SHA-256 conferido; nunca baixado em
  runtime) e PawnIO em `resources/pawnio`. O backend (`hud/capture.rs`) mantém
  heartbeat de 2 s, tenta o PresentMon direto quando já elevado e, no botão
  "Ativar captura de FPS" (`system_hud_fps_activate`), faz o estágio protegido
  em `%ProgramData%\Kolnd Hub\capture` (ACL antes da cópia + SHA-256) via UAC
  único (`-EncodedCommand`) e executa o supervisor que grava `latest.json`
  (schema 2) a cada 1 s. A sobreposição é uma janela Tauri própria
  (`label: hud`, `hud.html`) transparente, sempre no topo, sem foco e com
  clique atravessando. Exibe todas as 26 chaves de `hud.items` em 6 categorias
  (`hud.categories`: FPS, CPU, GPU, RAM, Energia e Rodapé), cada uma com
  interruptor principal que oculta o grupo no overlay sem apagar as
  preferências individuais (efetivo = categoria ligada E item ligado). O
  rodapé mostra a hora da última atualização (`updatedAt` do payload). Métricas
  sem leitura real aparecem como `N/D` (CPU/plataforma/total de energia não têm
  medição real sem elevação; GPU usa NVML; clock/tensão de CPU/RAM vêm do
  SMBIOS cacheado; temperatura da CPU vem do ACPI cacheado); estados de FPS
  sem leitura `live` continuam `—` + motivo. A altura da janela é recalculada
  a partir das linhas efetivamente visíveis (`overlay_height_for`), sem deixar
  espaços vazios. `hud.visible/width/scale/backgroundOpacity/shortcut` são
  respeitados e o atalho global (dono único `ShortcutManager`) alterna
  mostrar/ocultar. O tamanho da sobreposição pode ser ajustado por slider,
  campo numérico (180–560 px, passo de 10) ou predefinições Compacta (180 px),
  Normal (300 px) e Grande (560 px), e a opacidade do fundo por slider/campo
  (0–100%, passo de 5). Esses controles, a escala e a opacidade persistem em
  tempo real por patch parcial (`system_hud_config_set`) e são aplicados na
  janela `hud`/no overlay local (`hud.html` define `--hud-width` e
  `--hud-background-opacity` a partir do payload `hud:update`, com defaults
  300 px e 60%). O FPS é obrigatório: categoria e item `fps` ficam sempre
  ligados (normalização/validação/payload forçam `true`; a UI mostra os dois
  switches fixos em ligado com a dica “Sempre ativo ao iniciar a sobreposição”),
  enquanto frametime, processo, CPU, GPU, RAM, energia e rodapé continuam
  configuráveis. Ao exibir a sobreposição (botão/select, atalho global ou
  `visible` persistido no boot), a captura do PresentMon é ativada
  automaticamente em background com um único UAC por execução do app; se o
  usuário cancelar/falhar, o estado fica em `captureActivation` no
  `system_hud_status` e a UI mostra apenas o botão de retry “Tentar ativar
  captura de FPS”. A UI de configuração organiza os cartões em duas linhas
  (FPS | CPU | GPU e RAM | ENERGIA | RODAPÉ) com switches âmbar e persiste
  mudanças de itens/categorias imediatamente via patch parcial. O preview
  local da aba continua disponível como espelho.

## Testes

```powershell
node --test kolnd-hub-rust/src/screens/meuPc/meuPcScreen.test.mjs `
  kolnd-hub-rust/src/screens/meuPc/meuPcScreenFlow.test.mjs
```

Cobrem: `normalizeSearchText`, `formatBytes`/`formatPercent`/`formatNumber`,
`importanceLabel`, `unwrapIpcResponse`, `createTauriInvoke`, `listenTauriEvent`,
resumos de temporários/winget/RAM, `filterPrograms`, normalização e formatação
da leitura de FPS, `normalizeAccelerator`/`acceleratorFromKeyEvent`/
`formatAcceleratorLabel`, `validateHudForm`, os helpers puros do teste de
velocidade (`formatSpeedTestMbps`/`formatSpeedTestLatency`/
`speedTestMeasurementDetail`/`normalizeSpeedTestProgress`/
`normalizeSpeedTestResult`/`aggregateSpeedTestRounds`/`computePingJitterMs`/
`SPEED_TEST_ROUNDS`) e da limpeza automática (`validateRamAutoForm`,
`normalizeRamAutoStatus`, `describeRamAutoState`/`NextRun`/`LastRun`); e, nos
testes de fluxo com fake DOM (`../../test/fakeDom.mjs`, sem jsdom), o
carregamento acessível (`role="status"`/`aria-busy`) e as 11 abas (Início,
Vídeo e energia, Atualizações, Rede, Limpeza, Programas, Saúde, Memória,
Benchmark, Monitor e HUD FPS) com respostas realistas, ações, modais,
erros/retry, eventos Tauri (incluindo progresso/cancelamento do teste de
velocidade e `system:ram-auto`), fallback de polling do monitor, overlay do HUD
e `destroy`. A aba Rede cobre o estado vazio, a confirmação, o progresso das
3 rodadas com etapas Ping/Download/Upload, o cancelamento, o agregado de
média/ping, rodadas parciais com erro, "Tentar novamente" e a ausência de
chamadas a adaptadores/comandos legados. Os helpers puros legados de
normalização de rede continuam exportados porque `meuPcScreen.test.mjs` os
testa, mas não são chamados pela aba. A aba Atualizações cobre seleção por item (checkbox/`aria-checked`,
contador, habilitação do lote, foco), atualização em lote só dos selecionados,
bloqueio de checkbox em busy, cancelamento e erro do lote e reset da seleção ao
recarregar a aba. Abas com falha de IPC exibem `ErrorState` (`role="alert"`) com
"Tentar novamente"; estados vazios e bloqueios ficam visíveis.

## Smoke manual

Servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via `file://`) e
abrir `screens/meuPc/meuPcScreen-preview.html` (ex.:
`python -m http.server` dentro de `kolnd-hub-rust/src`). Conferir:

1. Abre na aba **Início** com 3 itens; o badge de importância é somente
   informativo (sem seletor) e desativar/ativar “OneDrive” atualiza a lista (o
   item de sistema fica somente leitura).
2. **Vídeo e energia** mostra monitores, resolução/taxa/escala editáveis e
   planos de energia; alterar abre o modal "Manter estas configurações?" com
   contagem regressiva (confirmar/reverter); “Usar este plano” troca o plano.
3. **Atualizações** lista 3 itens com checkbox por item e o contador “0 itens
   selecionados” (botão “Atualizar selecionados” desabilitado); marcar itens
   atualiza o contador (“1 item selecionado”/“X itens selecionados”), habilita
   o botão e mantém o foco no checkbox; “Atualizar selecionados” executa só os
   marcados (mock com atraso de ~400 ms, barra de progresso, checkbox
   bloqueado durante o busy e resumo “Lote concluído”), “Atualizar” e
   “Atualizar todos” continuam funcionando e “Cancelar atualização em
   andamento” mostra o retorno do mock; recarregar a aba zera a seleção.
4. **Rede** mostra apenas o cartão "Teste de rede" com o estado vazio ("Nenhum
   teste de rede realizado ainda.") e o botão "Testar rede": "Testar rede" →
   "Iniciar teste"/"Agora não"; "Iniciar teste" exibe a rodada atual, as
   etapas Ping/Download/Upload, barra de progresso e botão Cancelar, roda 3
   rodadas (mock com ~350 ms por rodada) e depois mostra os cards de
   Download/Upload/Ping (mock responde 120,4 Mbps / 45,6 Mbps / 18 ms com
   detalhe de média de 3 rodadas e jitter). Não há adaptadores, servidores,
   campos de entrada, backup, ranking ou ações de alteração de rede.
   **Limpeza** mostra resumo e lista; confirmar no modal destrutivo exibe o
   toast do resultado.
5. **Programas** filtra por nome/fabricante/versão sem acento e oferece
   “Desinstalar” (modal de confirmação; mock mostra sucesso, “Executar como
   administrador” e erro com laudo).
6. **Saúde** abre com o cartão "Visão geral da saúde" (estado geral, texto ao
   vivo e indicadores de Windows/discos/alertas/tendência) e os cartões de
   Saúde do Windows (progresso acessível, etapas DISM→SFC, iniciar/cancelar e
   resultado), Saúde dos discos (dois discos de exemplo com estados
   saudável/atenção, métricas SMART, medidores de desgaste e espaço livre),
   Tendência e alertas (interruptor, chips de condições ativas, histórico e
   limpar histórico) e Histórico de saúde; “Coletar amostra agora” adiciona
   uma nova amostra.
7. **Memória** mostra cartões, barra, processos e a seção "Limpeza automática"
   (ativada a cada 10 min por padrão, intervalo editável de 1 a 60 min,
   validação inline, salvar com feedback, status/última execução); só há o
   botão "Otimizar working sets" (trim sem UAC), que exibe toast com o
   resultado. Não há botão de limpeza manual da standby list com UAC.
8. **Benchmark** executa CPU e GPU (WebGL no Edge) e adiciona resultados.
9. **Monitor** inicia/para a amostragem e atualiza os cartões; o cartão da
   GPU mostra o modelo real (adaptador virtual descartado), uso em tempo real
   via NVML (ou "Uso indisponível" quando não há leitura), VRAM e gráfico;
   também exibe modelos de CPU/GPU, temperatura, energia (W com origem),
   bateria, uptime, sparklines de disco/rede e processos com tempo de CPU.
10. **HUD FPS** mostra motor embarcado, FPS `live`, salvar configuração,
    capturar atalho, 6 cartões de categoria com interruptor principal e
    interruptores individuais das 26 métricas (FPS fixo em ligado; demais
    refletidos no overlay em tempo real e persistidos em patch parcial),
    controles de tamanho da sobreposição (slider/numérico 180–560 px e
    predefinições Compacta/Normal/Grande) e opacidade do fundo (slider/numérico
    0–100%) aplicados ao overlay local e à janela `hud` em tempo real,
    mostrar/ocultar (destrói a janela `hud` de verdade; ao mostrar, a captura
    de FPS é auto-ativada e só há botão de retry se falhar/cancelar) e a
    sobreposição fixa no canto superior esquerdo.

### Desligamento programado (Vídeo e energia)

- Cartão **Desligamento programado** com campo de minutos (1–1440), botão
  **Agendar desligamento**, validação inline (`role="alert"`), feedback
  `role="status"` e, quando ativo, contador regressivo (`HH:MM:SS`), horário
  local do desligamento e botão **Cancelar desligamento** (só aparece com
  agendamento ativo). Helpers puros exportados: `normalizePowerScheduleStatus`,
  `normalizePowerActionResult`, `validateShutdownMinutes`,
  `remainingShutdownSeconds`, `formatShutdownRemaining`,
  `formatShutdownCountdown`, `formatShutdownClock`.
- Backend (`system/power.rs` + `ipc/system`): `system_power_schedule_get`,
  `system_power_schedule_shutdown({ minutes })` (apenas inteiro 1..1440; o
  backend monta `shutdown.exe /s /t <segundos> /c <texto fixo>` sem shell) e
  `system_power_cancel_shutdown` (`shutdown.exe /a`). Deadline persistida em
  `%APPDATA%\kolnd-hub\system\power.json` (arquivo próprio, fora do schema de
  13 chaves), expirada é limpa; códigos 1116 (nenhum desligamento em andamento)
  e 1190 (já agendado) têm mensagens pt-BR fixas. Todos os comandos são
  `async` + `spawn_blocking`, com `IpcFlowState` e validação Task 04. O
  agendamento real só acontece com o clique explícito em **Agendar
  desligamento** (testes usam executor fake e nunca executam `shutdown /s`).

### GPU do Monitor

- O modelo vem de `system/gpu.rs` (registro `DriverDesc` filtrado: adaptadores
  virtuais/Parsec/Basic Display/Remote são descartados; prioridade NVIDIA >
  AMD > Intel > outros; VRAM de `HardwareInformation.qwMemorySize` em MiB).
- Uso %, VRAM em uso, temperatura e potência (`nvmlDeviceGetPowerUsage`, mW →
  W arredondado a 0,1 W, teto de sanidade 2.000.000 mW) vêm da NVML
  (`nvml.dll`, modo usuário, carregada dinamicamente via
  `LoadLibraryW`/`GetProcAddress`, sem shell nem elevação); sem NVML os campos
  ficam ausentes e a UI mostra "Uso indisponível" e
  `data-gpu-usage="unavailable"`. O snapshot `system:hwmon` ganhou os campos
  aditivos `gpuUsagePercent`, `gpuVramUsedMb`, `gpuVramTotalMb`, `gpuTempC` e
  `gpuPowerW`; o histórico ganhou as séries GPU, Disco e Rede.
- Campos aditivos novos do snapshot (`system/hwmon.rs`): `cpuTempC`/
  `cpuTempSource` (ACPI aproximada via PowerShell local — `MSAcpi_ThermalZoneTemperature`
  e `Win32_PerfFormattedData_Counters_ThermalZoneInformation`, décimos de Kelvin
  → °C com plausibilidade 15–110 °C e cache de 10 s), `cpuCores` (núcleos
  físicos via `GetLogicalProcessorInformationEx`, fallback lógicos),
  `cpuPowerEstimatedW` (modelo fixo do Electron: classe térmica
  `35 + 4,5 × núcleos` limitada a 45–150 W × `0,25 + 0,75 × uso^1,2`),
  `platformPowerEstimatedW` (30 W fixos), `totalPowerEstimatedW` (só existe com
  GPU medida), `batteryPresent`/`batteryPercent`/`batteryCharging`/
  `batteryAcOnline` (`GetSystemPowerStatus`) e `uptimeSeconds`
  (`GetTickCount64 / 1000`). Sem dependências novas; CPU/plataforma são sempre
  rotuladas como estimadas e a temperatura ACPI como aproximada.
