# Medindo recursos do Kolnd Hub

Harness criado na task `00` de `gerente/tasks/otimizacao-recursos/`. Serve para
comparar **antes/depois** de qualquer otimização com o mesmo instrumento. Nada
aqui altera o app: os scripts são externos e os specs Playwright só leem o
renderer (FCP/marcos via `performance`, frames via `requestAnimationFrame`).

> Regra de ouro: número sem a carga da máquina ao lado não é baseline. Registre
> CPU total do sistema, processos pesados de outras sessões e a hora da medição.

## Pré-requisitos

- Windows 10/11, PowerShell 5.1 (os `.ps1` são ASCII puro de propósito).
- `kolnd-hub/` com dependências instaladas (`npm ci`).
- Build de produção atualizado **uma vez**:

```powershell
cd "C:\caminho\para\Kolnd Hub\kolnd-hub"
npm run build
```

Os specs e2e rodam o Electron real de `out/`. Sem build novo, você mede código
antigo.

## 1. CPU e RAM da árvore de processos

O Hub vive em vários processos (main, renderer, GPU, utility, filhos do
`hwmon`). Medir só o processo raiz esconde a maior parte do custo; o script
resolve a árvore inteira por `ParentProcessId`.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\perf\measure-process.ps1 `
  -RootPid 12345 -Seconds 60 -OutFile .\out\perf\b1-dashboard.csv -Label b1-dashboard
```

Parâmetros:

| Parâmetro  | Obrigatório | Descrição                                                                            |
| ---------- | ----------- | ------------------------------------------------------------------------------------ |
| `-RootPid` | sim         | PID do processo principal do app (`electron.exe` em dev, `Kolnd Hub.exe` no pacote). |
| `-Seconds` | não (60)    | Duração em segundos de **parede** (amostras alinhadas ao relógio).                   |
| `-OutFile` | sim         | CSV de saída (o diretório é criado se faltar).                                       |
| `-Label`   | não         | Rótulo que entra na linha de resumo.                                                 |

Saída: cabeçalho `timestamp,pid,name,cpuPercent,workingsetMb,privateMb`, uma
linha por processo + uma linha `pid=0,name=TOTAL` por segundo. No fim, uma linha
`#SUMMARY,...` com `samples`, `cores`, `avgCpuPercent`, `p95CpuPercent`,
`maxCpuPercent`, `avgCpuPercentOfMachine`, `avgWorkingSetMb`, `p95WorkingSetMb`,
`avgPrivateMb`, `p95PrivateMb`.

Como ler:

- `cpuPercent` é **% de um núcleo** (o TOTAL pode passar de 100 em máquinas
  multi-core). Para comparar com o Gerenciador de Tarefas, use
  `avgCpuPercentOfMachine` (TOTAL ÷ núcleos lógicos).
- CPU vem do delta de `TotalProcessorTime` entre amostras — não depende de
  contadores localizados (`\Process(*)\% Processor Time`).
- `workingsetMb` é a memória residente; `privateMb` é o privado do processo.
- Linhas de processos novos usam o `TotalProcessorTime` inteiro na primeira
  amostra em que aparecem (é a única forma de não zerar filhos curtos).

Achar o PID raiz:

```powershell
# dev (electron-vite / e2e)
Get-CimInstance Win32_Process -Filter "Name='electron.exe'" |
  Where-Object { $_.CommandLine -notmatch '--type=' } |
  Select-Object ProcessId, CommandLine

# instalado
Get-Process -Name 'Kolnd Hub' | Select-Object Id
```

## 2. Criação de processos (churn)

O ofensor nº 1 do relatório é o `hwmon`, que cria `powershell.exe`/`nvidia-smi`
a cada tick. Este script conta **PIDs novos** por nome.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\perf\count-spawns.ps1 `
  -RootPid 12345 -Seconds 30 -OutFile .\out\perf\b1-spawns.csv
```

Parâmetros:

| Parâmetro  | Obrigatório      | Descrição                                                                                                     |
| ---------- | ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `-Seconds` | não (60)         | Duração de parede.                                                                                            |
| `-OutFile` | sim              | CSV de saída.                                                                                                 |
| `-Names`   | não              | Lista separada por vírgula. Padrão: `powershell,nvidia-smi,winget,msiexec,node`.                              |
| `-RootPid` | não (0 = global) | Conta só descendentes deste PID. **Use sempre que possível**: o modo global captura atividade de outros apps. |

Saída: linhas `#SPAWN,<timestamp>,<nome>,<pid>` (eventos, para depurar
cadência), depois o CSV `name,spawns,spawnsPerMinute` e a linha `TOTAL`.

Limitação: cada amostra é um `Get-CimInstance Win32_Process` que custa
~100 ms nesta máquina; na prática a cadência efetiva fica em ~100–200 ms e
processos que vivem menos que isso podem escapar. Para o `hwmon` (tick de
600 ms+) isso não é problema.

Validação rápida do contador:

```powershell
# em uma janela: inicia a contagem por 8 s
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\perf\count-spawns.ps1 `
  -Seconds 8 -OutFile .\out\perf\t2-check.csv -Names 'nvidia-smi'

# em outra, durante a contagem:
Start-Process nvidia-smi -Wait
# Resultado esperado: nvidia-smi,1
```

O exemplo usa o modo global (sem `-RootPid`): se outro programa também chamar
`nvidia-smi` no mesmo período, a contagem sobe. Para atribuir ao Hub, passe o PID
raiz.

## 3. Abertura, frames e cenários (Playwright)

Os specs ficam em `kolnd-hub/tests/e2e/perf-*.spec.ts` e **não** fazem parte do
`npm run verify` (são e2e). Eles são um harness **manual**: só rodam com
`KOLDND_HUB_PERF=1`. Sem a flag os testes são **skipped** (a suíte normal do
`npm run test:e2e` segue rápida, sem os ~10–12 min de medição). Rode um por vez,
com contexto isolado:

```powershell
cd "C:\caminho\para\Kolnd Hub\kolnd-hub"

$env:KOLDND_HUB_PERF = '1'
$env:KOLDND_HUB_E2E_CONTEXT = Join-Path $env:TEMP 'kolnd-e2e-perf.json'
Remove-Item Env:ELECTRON_RENDERER_URL -ErrorAction SilentlyContinue
Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue

$env:KOLDND_HUB_PERF='1'; npx playwright test --config=tests/e2e/playwright.config.ts tests/e2e/perf-startup.spec.ts
$env:KOLDND_HUB_PERF='1'; npx playwright test --config=tests/e2e/playwright.config.ts tests/e2e/perf-frames.spec.ts
$env:KOLDND_HUB_PERF='1'; npx playwright test --config=tests/e2e/playwright.config.ts tests/e2e/perf-scenarios.spec.ts
```

`KOLDND_HUB_E2E_CONTEXT` precisa apontar para um **arquivo** `.json` (o global
setup escreve o contexto ali). Sem ele, o default é
`%TEMP%\kolnd-hub-e2e-context.json` e você pode colidir com outra sessão.

### O que cada spec mede

| Spec                     | Cenário                                | O que sai                                                                                                                                          |
| ------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `perf-startup.spec.ts`   | T3: 3 aberturas (1 warm-up descartado) | FCP, first paint, `domContentLoaded`, `load`, `responseEnd`, tempos de parede até a janela/heading. JSON em `out/perf/startup-*.json`.             |
| `perf-startup.spec.ts`   | B7: abrir com HUD ligado               | FCP, primeiro `hud:update` (via `capturedAt` do main), spawns dos primeiros 10 s. JSON em `out/perf/b7-*.json`.                                    |
| `perf-frames.spec.ts`    | T4: Dashboard por 60 s                 | frame gap p50/p95/máx, gaps > 100 ms, long tasks (`PerformanceObserver`). JSON em `out/perf/frames-dashboard-*.json`.                              |
| `perf-scenarios.spec.ts` | B1–B5                                  | CSV de CPU/RAM (60 s) + spawns (30 s) + cadência do `hwmon` (B4) + invocações de `winget` no `stubs.log` (B5). JSON em `out/perf/scenario-*.json`. |

Cada teste cria o próprio `userData` em `%TEMP%` (flag de first-run semeada,
HUD desligado por padrão). O contexto e2e global só empresta o diretório de
stubs (`winget.exe`/`msiexec.exe`), necessário no B5.

### Cenários do baseline

| Cenário | Como o spec monta                                                                                                                                                                                                                                                           |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1      | Dashboard visível, após 3 s de acomodação.                                                                                                                                                                                                                                  |
| B2      | Fecha a janela pelo X (`BrowserWindow.close()`), o app oculta para a bandeja; HUD desligado.                                                                                                                                                                                |
| B3      | `window.api.hudSetVisible(true)` no renderer, espera a janela `#hud` visível, depois fecha a principal (bandeja).                                                                                                                                                           |
| B4      | Meu PC → aba Monitor; `window.api.hwmonSetInterval(500)`; mede também a cadência real dos pushes (`onHwMonitorUpdate`).                                                                                                                                                     |
| B5      | Meu PC → aba Atualizações, conta linhas `winget` no `stubs.log`; o stub responde `--version` e JSON em `--output json` (1 item), então a 1ª ativação faz 2 invocações e a 2ª, em < 10 min, deve ser 0 (cache do main); sai para Ferramentas e volta a Meu PC para reativar. |
| B7      | `config.json` com `hud.visible = true`; mede abertura + spawns dos 10 s iniciais.                                                                                                                                                                                           |

### Limitações conhecidas

- **Primeira execução é warm-up.** O `perf-startup` já descarta uma abertura;
  nos scripts, rode uma vez e descarte antes de comparar.
- **Sampling de 1 Hz** (T1) pode perder filhos que vivem menos de 1 s; o CPU de
  um PID novo é atribuído ao primeiro intervalo em que ele aparece.
- **`count-spawns` pesa** (~100 ms de CIM por amostra). Por isso os specs rodam
  CPU/RAM primeiro e spawns **depois**, nunca ao mesmo tempo.
- **FCP/marcos** vêm de `performance.getEntriesByType('paint'|'navigation')`:
  é o que o Chromium expõe, sem `performance.mark` no código de produção.
- **Primeiro `hud:update`**: o spec anexa a sonda assim que a janela `#hud`
  existe; o instante reportado é o `capturedAt` do primeiro update que chegou
  depois do attach. Se a sonda anexar tarde, o número é o próximo push (≤ 1 s).
- **Spawns do B7**: o `count-spawns` começa ~0,5–1 s depois do launch (startup
  do PowerShell); a janela de 10 s não inclui esses primeiros instantes.
- **Frames**: `requestAnimationFrame` pausa com a janela oculta. Os testes B6/T4
  mantêm a janela visível; não meça frames na bandeja. Se o Chromium throttlar a
  janela (oclusão), a sonda coleta menos de 300 frames em 60 s — o spec foca a
  janela pelo main (`show`/`focus`/`moveTop`) e repete uma vez; a tentativa
  inválida não entra no resumo.
- **HUD com atalho ocupado**: `Shift+Insert` pode estar em uso por outro app. A
  visibilidade não depende do atalho; o spec usa o IPC, então a medição segue
  válida.
- **Carga externa**: outro `npm run dev`, jogo aberto ou sessão paralela de e2e
  muda o número. Registre a carga (`Get-CimInstance Win32_Processor`) e a hora.
- **Máquina de referência do baseline (26/11/2026):** Ryzen 7 5700X (8C/16T),
  23,9 GB RAM, RTX 5060 Ti 8 GB, Windows 11 Pro 10.0.26300; medições feitas com
  outra instância em `npm run dev` ativa e gravação de tela (carga de 16–43%).
  Os números brutos
  daquela sessão estão em `gerente/tasks/otimizacao-recursos/baseline-2026-11-26.md`.

## 4. Consolidando repetições

Depois de rodar cada cenário 3×:

```powershell
node .\scripts\perf\summarize.mjs
# ou: node .\scripts\perf\summarize.mjs --dir .\out\perf
```

Ele lê todos os JSONs de `out/perf/` e imprime medianas + faixa (min..max) de
CPU/RAM/spawns por cenário, FCP das aberturas, frames e B7. Sem dependências.

## 5. Onde ficam os artefatos

- `kolnd-hub/out/perf/*.csv` e `*.json` — brutos, ignorados pelo git.
- `gerente/tasks/otimizacao-recursos/baseline-2026-11-26.md` — tabela
  consolidada (a pasta `gerente/tasks/` é ignorada).
- Nada em `out/perf/` deve ser commitado.

## 6. Transição do Big Picture (v3.1)

Os números desta seção vêm das constantes de `src/renderer/src/lib/bigPictureWebgl.ts`,
`bigPictureTarget.ts`, `bigPictureParticles.ts`, `bigPictureRender.ts`,
`bigPictureSfx.ts`, `src/shared/bigPicture.ts` e `BigPictureTransition.tsx`. Mudou uma
constante? Atualize os dois lados no mesmo diff.

### Por que a v2 saiu

A v2 quebrava a captura da tela antiga em blocos e os remontava numa **miniatura dentro de
uma moldura** no centro da tela; só depois a interface do Big Picture (BP) aparecia. O
resultado era a sensação de “tela nada a ver e depois o BP do nada”: o olho via a captura
encolher para um espelho que não era o destino real.

A v3 trocou o alvo e a v3.1 fechou o caminho de volta: a transição mede o **DOM já montado
do BP** (fundo, foco, vizinhos, textos e acento), desenha essa composição num canvas-alvo em
tela cheia e anima cada bloco da captura até a célula correspondente do alvo. O reveal
termina na própria tela do BP, **sem moldura e sem miniatura**. Na saída o mesmo alvo é a
origem e a captura do app é o destino, **sem fade para o BP**.

### Pipeline

1. O main captura a janela **uma vez**, antes do fullscreen (`captureWindowFrame`).
2. O renderer mostra a captura imediatamente (textura A) e, num `requestAnimationFrame`
   depois do layout, mede `[data-testid="big-picture"]` (`measureBigPictureTarget`).
3. A medição vira uma especificação serializável — viewport, fundo (`src`/fit/blur/
   opacidade), cards ±2 com ícone ou iniciais, título, metadados, selo e paleta lida das
   CSS vars — e é desenhada num canvas 2D do tamanho da viewport (`renderBigPictureTarget`,
   DPR ≤ 2). DOM incompleto → `buildTargetSpecFromConstants` só com o que veio nas props;
   canvas 2D indisponível → fade.
4. O WebGL2 instanciado recebe A (captura) e B (canvas-alvo) e desenha a grade de tela
   cheia: quatro vértices por instância, um único `drawArraysInstanced` por quadro e nenhum
   `readPixels`. Cada instância amostra o **mesmo pedaço** da tela em A e em B (UV da casa),
   então os dois lados casam pixel a pixel.
5. Na **entrada** (`direction: 'enter'`), o selo faz o crossfade de **150 ms** para a UI
   real, que já está montada atrás e é visualmente idêntica ao alvo.
6. Na **saída** (`direction: 'exit'`), as texturas trocam de papel: o primeiro quadro é o
   alvo B (o BP real) e o último é a captura A (a tela do app). O canvas fica opaco até o
   unmount, sem fade para o BP; no selo a captura A sobe por baixo do canvas e a última
   frame é a tela do app. O mesmo `1100 ms` comprime a linha nominal de 1700 ms, então as
   janelas de mistura por instância continuam válidas.

### Storyboard (entrada com captura)

| Fase       | Janela       | O que acontece                                                                                                             | `data-phase`   |
| ---------- | ------------ | -------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Foco       | 0–140 ms     | a captura fica visível; o alpha das partículas sobe de 0 a 1 e a UI real ainda não aparece                                 | `focus`        |
| Desintegra | 140–820 ms   | os blocos explodem do centro para as bordas com ruído, viés vertical, rotação e um leve crescimento (até 14%)              | `disintegrate` |
| Vórtice    | 820–1480 ms  | cada bloco espirala com ângulo/raio próprios e volta à casa; a mistura A→B por instância começa em ~1000 ms e termina aqui | `vortex`       |
| Selo       | 1480–1700 ms | o alpha cai a zero e o overlay faz o crossfade de 150 ms para a interface real, que assume exatamente no fim               | `seal`         |

- **Duração total da entrada:** 1700 ms (`PARTICLE_TOTAL_MS` = 140 + 680 + 660 + 220),
  nunca maior que isso mesmo no caminho `fade` decidido pelo guard de FPS.
- **Saída com captura:** **1100 ms** (`TRANSITION_EXIT_TOTAL_MS`), partindo do alvo B já
  opaco (match cut) e remontando a captura A. O foco visível é pulado — o primeiro quadro
  desenhado já é `disintegrate`; depois vêm `vortex` e `seal`.
- **Sem captura válida na saída:** 500 ms, começando da geometria exata do carrossel
  (backdrop, barras e foco), antes de restaurar a janela do app.
- **Sem captura válida na entrada:** coreografia anterior de 1180 ms (backdrop, letterbox,
  feixe, anéis, foco e vizinhos), que termina no match cut do carrossel — sem
  moldura/miniatura.
- **Reduced motion:** fade único de **150 ms**, na entrada e na saída, sem partículas.

### Captura da janela

- O main captura a janela **uma vez** com `capturePage()` **antes** do fullscreen — depois
  disso a imagem já seria da tela cheia.
- Orçamento de **220 ms** (`Promise.race`): se o compositor demorar, a promise do timer
  vence e a captura tardia é descartada. No pior caso o fullscreen espera esse orçamento
  antes de começar; a animação em si nunca espera a imagem.
- Codificação JPEG **q92**; PNG só como plano B se o JPEG falhar ou estourar o teto. Aceita
  apenas `data:image/png|jpeg;base64`, com a data URL até **4 MiB** de comprimento
  (`BIG_PICTURE_CAPTURE_MAX_BYTES`); dimensões até 16384 px.
- Timeout, imagem vazia, encode inválido ou estouro do teto → `null`: a entrada cai na
  coreografia antiga de 1180 ms (e a saída, na de 500 ms), sem prender a interface.
- A imagem não é gravada em disco, não vai para log e não é persistida; só viaja
  main → renderer. O App **mantém a captura** durante todo o modo e a usa de novo como
  textura A na saída; a memória é liberada em `handleBigPictureExited`.

### Grade, tiers de qualidade e limites

| Parâmetro         | Valor / regra                                                                 | Efeito                                                                                    |
| ----------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| DPR do canvas     | 1 a **2** (`resolveCanvasDpr`)                                                | acima de 2 o custo dobra sem ganho; pixels = CSS × DPR                                    |
| Partículas `high` | célula **8 px** (`V3_CELL_PX`), teto **48.000** (`V3_MAX_PARTICLES`)          | 1080p = 240×135 = **32.400** instâncias; 1440p/4K crescem a célula para caber no cap      |
| Partículas `low`  | célula **14 px** (`V3_LOW_CELL_PX`), teto **14.000** (`V3_LOW_MAX_PARTICLES`) | 1080p = 137×77 = **10.549** (~10,5k); recria a grade no mesmo canvas                      |
| `low`             | média **< 48 fps** e ≥ 30 fps                                                 | decide uma vez e recria o renderer; a animação continua do instante atual                 |
| `fade`            | média **< 30 fps**, sem WebGL2, `contextlost`, alvo/decode falhando           | remove o canvas e faz um fade limpo de 250 ms; conclui no mesmo prazo (1700 / 1100 ms)    |
| Decisão do guard  | 3 quadros de warm-up + 12 amostras válidas, **uma vez** por execução          | a ~60 fps decide em ~250 ms (≈15 quadros), já na desintegração                            |
| Antes da decisão  | `high`                                                                        | nunca reinicia o relógio ao degradar                                                      |
| `data-quality`    | `high` \| `low` \| `fade`                                                     | atributo de depuração/teste no container da transição, nas duas direções                  |
| `data-phase`      | `focus` \| `disintegrate` \| `vortex` \| `seal` \| `fade`                     | fase do relógio v3.1; a saída pula o foco; reduced/sem captura expõe `entering`/`exiting` |

O `data-quality`/`data-phase` fica em `[data-testid="big-picture-transition"]`, que é
`aria-hidden` e `pointer-events-none` (conteúdo puramente decorativo). `fade` aparece na
captura ausente/inválida (coreografia legada de 1180 ms na entrada ou 500 ms na saída), no
reduced e na captura válida que não pôde ser animada por GPU/alvo/FPS. Na saída, a medição
do alvo precisa vir do DOM real: sem ele, a transição cai no fade em vez de reconstruir o BP
por constantes.

### Áudio

Entrada (1700 ms):

| Evento             | Janela       | Pico     | Observação                                     |
| ------------------ | ------------ | -------- | ---------------------------------------------- |
| Riser              | 140–820 ms   | 0,14     | ruído filtrado acompanhando a desintegração    |
| Shimmer            | 1450–1640 ms | 0,05     | cluster de senos agudos “acendendo” com o selo |
| Impacto            | 1480–1700 ms | 0,16     | seno grave curto no selo                       |
| **Soma (entrada)** | —            | **0,35** | teto de `TRANSITION_SFX_MAX_GAIN`              |

Saída (1100 ms):

| Evento           | Janela      | Pico     | Observação                               |
| ---------------- | ----------- | -------- | ---------------------------------------- |
| Whoosh reverso   | 80–760 ms   | 0,14     | sweep descendente, como fita rebobinando |
| Fechamento       | 860–1100 ms | 0,16     | seno grave curto no fim                  |
| **Soma (saída)** | —           | **0,30** | abaixo do mesmo teto (sem shimmer)       |

- O áudio é sintetizado por Web Audio, sem assets; o contexto é fechado no
  `stop`/unmount (sem contexto órfão). Um novo disparo para o áudio anterior antes de tocar.
- **Sons desligados** no Big Picture: nada toca. **Reduced motion:** só o impacto da
  direção, a **40%** do pico (≈0,064), sem whoosh/shimmer; na entrada ele começa junto do
  fade de 150 ms.
- Falha de áudio é silenciosa: nunca impede a entrada ou a saída.

### Reduced motion e acessibilidade

- `prefers-reduced-motion`: fade único de 150 ms na entrada **e** na saída, sem
  canvas/partículas/zoom; a transição mantém `aria-hidden="true"` e não recebe foco.
- Qualquer input durante a entrada chama `onComplete` (skip); o timer de segurança encerra
  no prazo mesmo se canvas/GPU falharem.
- Nada de conteúdo novo na árvore de acessibilidade: o overlay é decorativo e a interface
  real já está montada atrás.

### Procedimento de medição

1. Gere o build de produção (`npm run build`) e rode o app empacotado (ou o `out/`); feche
   jogos, gravações e outra sessão de e2e. Anote CPU/GPU/RAM, resolução, DPR, hora e carga
   da máquina.
2. Abra o Big Picture **5 vezes** com o carrossel ativo, descartando a primeira (warm-up de
   decode/compilação de shader), e **feche** as mesmas 5 vezes.
3. Meça com o painel **Performance** do DevTools (ou uma sonda de `requestAnimationFrame`)
   e registre, **para cada direção**: FPS médio na janela de 1700 ms (entrada) e 1100 ms
   (saída), **pior frame** (gap), long tasks > 50 ms, uso de GPU no Gerenciador de Tarefas,
   `data-quality`/`data-phase` observados, a direção e se o alvo foi medido do DOM ou veio
   das constantes.
4. Repita a matriz:

| Cenário         | Como preparar                                                     | O que deve acontecer                                                       |
| --------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1080p           | monitor em 1920×1080                                              | `high` (32.400), entrada ~1,7 s e saída ~1,1 s, sem engasgo; UI sem “pulo” |
| 1440p           | monitor em 2560×1440                                              | re-grid dentro do cap; pode cair para `low`; ainda termina no tempo        |
| 4K              | monitor em 3840×2160 (DPR 1–2)                                    | re-grid dentro do cap; pode cair para `low`; sem travar a entrada/saída    |
| iGPU/PC fraco   | force a GPU integrada nas Configurações de Vídeo do Windows       | `low` ou `fade`; a transição nunca congela                                 |
| Alt+Tab         | troque de janela no meio da desintegração e volte                 | animação pausa e retoma do ponto; não reinicia (entrada e saída)           |
| Janela oculta   | minimize/oculte durante a transição                               | rAF para; ao voltar, retoma sem contar o tempo oculto                      |
| Captura falha   | simule timeout/invalidez em dev (sem tocar no código de produção) | entrada em 1180 ms / saída em 500 ms, sem moldura errada                   |
| Alvo/GPU falha  | force `contextlost` ou um DOM parcial em dev                      | fade limpo de 250 ms; conclui em 1700 ms (entrada) ou 1100 ms (saída)      |
| Reduced motion  | ligue a preferência no Windows                                    | fade de 150 ms nas duas direções; áudio só impacto a 40%                   |
| Sons desligados | desligue **Sons** no Big Picture                                  | nenhum riser/shimmer/impacto nem whoosh/fechamento                         |

Critério prático: a percepção manda, mas o número precisa acompanhar — se o `data-quality`
ficou `high` e houve hitch visível, o problema é render; se caiu para `low`/`fade`,
registre a máquina e compare com a próxima medição.

### Checklist de aceitação visual

1. **A tela reconstruída é a do BP, sem moldura/miniatura**: fundo, foco, vizinhos, textos
   e acento batem com a interface real no reveal.
2. **A saída é o caminho inverso**: o BP quebra e remonta a tela do app, sem fade para o
   BP, em ~1,1 s; a última frame é a captura do app.
3. 1080p: 32.400 partículas, entrada completa em ~1,7 s, sem engasgo; a UI aparece sem
   “pulo”.
4. 1440p e 4K: re-grid dentro do cap (48k) e/ou `low`, mas termina no tempo.
5. iGPU/PC fraco: `low` ou `fade`, nunca trava a entrada nem a saída.
6. Alt+Tab/janela oculta: a animação pausa e retoma; não reinicia.
7. Reduced motion: fade de 150 ms nas duas direções, sem partículas/áudio exagerado.
8. Captura falhando (simulada): entrada em 1180 ms e saída em 500 ms, sem moldura errada;
   sem WebGL/alvo, fade de 250 ms coerente.
9. Sons desligados: nenhum efeito; ligados: entrada (riser + shimmer + impacto) e saída
   (whoosh reverso + fechamento) soam distintos e sem clipping.
10. Gamepad/teclado: abrir/fechar opções durante a entrada não quebra o foco; sem
    screenshot em disco/log; sem processo/contexto/áudio órfão após sair.

> Smoke visual e de áudio não são cobertos pelo `npm run verify` (Vitest/jsdom não desenha
> canvas nem toca Web Audio). Esses itens precisam de validação manual no app empacotado.
