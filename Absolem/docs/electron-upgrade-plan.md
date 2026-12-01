# Plano de migração do Electron 28.3.3 (EOL)

Documento da task P0 #1 do relatório técnico. **Este documento é um plano: nenhum
arquivo de configuração, dependência ou código foi alterado para produzi-lo.**

- Data da coleta de dados: **2026-12-01**.
- Escopo: app `Absolem/` (Electron + electron-vite + React + TS), alvo Windows x64
  (`dist/win-unpacked`, embarcado no Kolnd Hub).
- Todas as versões e datas abaixo foram lidas do registry npm, do
  `releases.electronjs.org/releases.json`, do `abi_registry.json` do `node-abi`,
  das releases do `better-sqlite3` e do tarball publicado de cada pacote. Onde não
  foi possível confirmar, está marcado **a confirmar** (seção 8).

---

## 0. Decisão

| Papel                        | Versão             | Por quê                                                                                                                                                        |
| ---------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Alvo recomendado**         | `electron@45.5.0`  | Major estável mais nova (Chromium 156, Node 24.22.3). Fica suportada por mais tempo (até a 48 sair, ~abr/2027) e é a única faixa com folga para dois upgrades. |
| **Alternativa conservadora** | `electron@44.11.6` | Uma major atrás: um ciclo menos de mudanças de Chromium/Node, ainda dentro da janela de suporte. Mesmo Node 24, ABI 149, mesmos ajustes de código.             |
| **Não recomendado**          | `electron@43.8.13` | É a major **mais antiga** ainda suportada: sai de suporte quando o 46 estável sair (46 já está em `alpha.15` desde 2026-11-30). Não é "LTS".                   |
| **`better-sqlite3`**         | `13.2.0`           | Primeira linha N-API: binário `prebuilds/win32-x64.node` vem **dentro do pacote npm** e serve qualquer ABI. Elimina o download de prebuild por ABI.            |
| **`electron-builder`**       | `26.18.0`          | Faixa que grava o recurso `Integrity/ElectronAsar` no `.exe` (asar integrity no Windows). A 24.13.3 instalada só faz isso no macOS.                            |
| **`electron-vite`**          | `5.0.0` (opcional) | Aceita `vite@5.4.21` (o instalado) sem cascata. Não é exigida pelo upgrade do Electron; a 2.3.0 atual continua funcionando.                                    |

Regra de bolso: **um upgrade por PR**. Fase 1 (runtime + módulo nativo + builder) é o
PR que muda o Electron; as fases 2–4 são PRs separados, cada um com rollback próprio.

---

## 1. Fatos verificados

### 1.1 Quais majors o Electron suporta

A política oficial é **as 3 últimas majors estáveis**
(<https://www.electronjs.org/docs/latest/tutorial/electron-timelines>).

Com `latest = 45.5.0` (publicado em 2026-11-24), as majors suportadas hoje são
**45, 44 e 43**. A 28.3.3 (2024-05-23) está fora de suporte há muito tempo.

| Major | Stable inicial | Data       | Fim de suporte (estimado)          |
| ----- | -------------- | ---------- | ---------------------------------- |
| 43    | 43.0.0         | 2026-06-30 | quando 46 estável sair (~dez/2026) |
| 44    | 44.0.0         | 2026-08-25 | quando 47 estável sair (~fev/2027) |
| 45    | 45.0.0         | 2026-10-21 | quando 48 estável sair (~abr/2027) |

Cadência de 8 semanas por major; o 46 está em `46.0.0-alpha.15` (2026-11-30), o que
coloca a 43 a semanas do EOL.

### 1.2 Matriz de runtime por candidato

Dados de `https://releases.electronjs.org/releases.json` (campo `node`/`chrome`) e
`abi_registry.json` do repo `electron/node-abi`.

| Electron   | Node    | Chromium       | ABI | Prebuild `better-sqlite3` win32-x64 | Observação                         |
| ---------- | ------- | -------------- | --- | ----------------------------------- | ---------------------------------- |
| **28.3.3** | 18.18.2 | 120.0.6099.291 | 119 | sim (`electron-v119`, baixado hoje) | estado atual                       |
| 43.8.13    | 24.22.3 | 150.0.7871.250 | 148 | não em 12.11.1 (para em `v146`)     | ok com `better-sqlite3@13` (N-API) |
| 44.11.6    | 24.22.3 | 152.0.7977.169 | 149 | não em 12.11.1                      | ok com `better-sqlite3@13` (N-API) |
| **45.5.0** | 24.22.3 | 156.0.8078.109 | 150 | não em 12.11.1                      | ok com `better-sqlite3@13` (N-API) |

Plataformas: o README da v45.5.0 declara **Windows 10 ou superior**, x64 e arm64. Não
há bloqueio de SO para o parque atual.

### 1.3 `better-sqlite3`: por que a 13.2.0 muda o jogo

| Fato                                                                                                                                                         | Fonte verificada                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `13.0.0` (2026-07-21) é a **primeira versão N-API**; removeu `prebuild-install`; os binários passaram a ser publicados **dentro do pacote npm**.             | release notes `v13.0.0` no GitHub (WiseLibs/better-sqlite3) |
| `13.2.0` traz `prebuilds/win32-x64.node` (2.021.888 B) no tarball npm; `engines.node = ">=22"`; `dependencies = { node-addon-api: ^8 }`; `"gypfile": false`. | `package.json` do tarball 13.2.0 via jsDelivr / `npm view`  |
| O loader (`lib/binding.js`) tenta **primeiro** `build/Debug` e `build/Release` e só depois `prebuilds/<platform>-<arch>.node`.                               | `lib/binding.js` do tarball 13.2.0                          |
| `12.11.1` (última 12.x no npm) publica prebuilds até `electron-v146` (Electron 42). Não existe `v148/v149/v150`.                                             | assets da release `v12.11.1` na API do GitHub               |
| `11.10.0` (versão atual do app) **não** traz binário no tarball — daí o `scripts/postinstall-sqlite.cjs` baixar `electron-v119`.                             | `data.jsdelivr.com` (29 arquivos, nenhum `prebuilds/`)      |

**Consequência direta:** com `better-sqlite3@13.2.0`, ABI deixa de ser problema e o app
pode sair da faixa 43–45 livremente. Em troca, é preciso apagar `node_modules/better-sqlite3/build/`
no upgrade — senão o loader prefere um `better_sqlite3.node` velho (ABI 119) e o app
quebra com `NODE_MODULE_VERSION` mismatch.

Atenção ao tamanho: o tarball 13.2.0 inclui **8** binários de plataforma (~17 MB). Só
`win32-x64.node` (~2 MB) interessa; o resto precisa ser excluído do pacote.

### 1.4 `electron-builder`: asar integrity no Windows

| Fato                                                                                                                                                   | Fonte verificada                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `26.18.0` é o `latest`; existe `26.18.1` sob a tag `v26` (não é `latest`).                                                                             | `npm view electron-builder dist-tags`                            |
| A 26.18.0 grava o recurso PE `type: "INTEGRITY"`, `id: "ELECTRONASAR"` com o JSON de hashes (`addWinAsarIntegrity`, em `out/electron/electronWin.js`). | tarball `app-builder-lib@26.18.0` empacotado e inspecionado      |
| A integridade é calculada em `platformPackager.js` **antes** do hook `afterPack` (quando `asar` está ligado e `disableAsarIntegrity` não está setado). | `out/platformPackager.js` do mesmo tarball                       |
| A 24.13.3 (instalada) só escreve `ElectronAsarIntegrity` no macOS (`electronMac.js`); não existe `addWinAsarIntegrity`.                                | grep em `node_modules/app-builder-lib@24.13.3`                   |
| O runtime valida o **header** do asar e encerra o app se o hash não bater. Windows suportado desde `electron >= 30.0.0`.                               | <https://www.electronjs.org/docs/latest/tutorial/asar-integrity> |

### 1.5 `electron-vite` e a cadeia Vite

| Versão        | `peerDependencies.vite`          | `engines.node`            | Publicada  |
| ------------- | -------------------------------- | ------------------------- | ---------- |
| 2.3.0 (atual) | `^4.0.0 \|\| ^5.0.0`             | —                         | —          |
| 4.0.1         | `^5.0.0 \|\| ^6.0.0 \|\| ^7.0.0` | `^20.19.0 \|\| >=22.12.0` | 2025-09-21 |
| 5.0.0         | `^5.0.0 \|\| ^6.0.0 \|\| ^7.0.0` | `^20.19.0 \|\| >=22.12.0` | 2025-12-07 |
| 6.0.0         | `^6.0.0 \|\| ^7.0.0 \|\| ^8.0.0` | `^20.19.0 \|\| >=22.12.0` | 2026-10-14 |

Instalado hoje: `electron-vite 2.3.0` + `vite 5.4.21` + `@vitejs/plugin-react 4.7.0`
(aceita Vite 4–7). **A 5.0.0 é a mais nova que mantém Vite 5**; a 6.0.0 exigiria
`vite@8` + `@vitejs/plugin-react@6` (que hoje pede `oxc-transform-react`) — cascata que
não pertence a este plano.

### 1.6 Fuses e o wire do Electron ≥ 30

`@electron/fuses@2.1.3` (instalada e `latest`) enumera **9 posições** de fuse v1:

| Índice | Fuse                                    | Estado atual do Absolem            |
| ------ | --------------------------------------- | ---------------------------------- |
| 0      | `RunAsNode`                             | DISABLE                            |
| 1      | `EnableCookieEncryption`                | default                            |
| 2      | `EnableNodeOptionsEnvironmentVariable`  | DISABLE                            |
| 3      | `EnableNodeCliInspectArguments`         | DISABLE                            |
| 4      | `EnableEmbeddedAsarIntegrityValidation` | DISABLE (guardado)                 |
| 5      | `OnlyLoadAppFromAsar`                   | ENABLE                             |
| 6      | `LoadBrowserProcessSpecificV8Snapshot`  | default                            |
| 7      | `GrantFileProtocolExtraPrivileges`      | default (não existe no wire da 28) |
| 8      | `WasmTrapHandlers`                      | não existe no wire da 28           |

O wire do Electron 28 tem 7 posições (comentário em `scripts/afterPack.cjs:9`; o hook
aborta se `wireLength <= OnlyLoadAppFromAsar` em `:96-101`). A biblioteca já suporta
`strictlyRequireAllFuses`, que falha o build se um fuse novo aparecer sem decisão
explícita — recomendado a partir da Fase 3.

### 1.7 Electron ≥ 42: o binário não vem mais no `postinstall`

Breaking change da 42 (`docs/breaking-changes.md`, seção 42.0): o pacote `electron` não
baixa mais o runtime no `postinstall`; o download acontece na primeira execução do bin
(`npx electron`) ou via `npx install-electron`.

Efeitos no repo:

- `electron@45.5.0` declara `bin: { electron: cli.js, install-electron: install.js }` e
  `engines.node >= 22.12.0` (o Node local é 26.13.1; o CI usa `node-version: 22`).
- Depois de `npm ci`, `node_modules/electron/dist/electron.exe` pode **não existir** até
  o primeiro `npx electron`/`package:dir`. `scripts/smoke-bundle.mjs:32` aponta direto
  para esse caminho → precisa de um passo explícito.
- `electron-builder` baixa a distribuição por conta própria quando
  `node_modules/electron/dist` não existe (via `electronDownload`/`@electron/get` em
  `ElectronFramework.unpack`), então `package:dir` não depende do download do pacote
  `electron`.
- `electron@45.5.0` depende de `@types/node@^24.9.0`; a 28 dependia de `^18.11.18`. O
  typecheck passa a ver APIs de Node 24 (é um risco de tipos, não de runtime).

---

## 2. Inventário: tudo que o upgrade toca

| Arquivo:linha                                               | Hoje                                                                                    | Depois do plano                                                                 | Fase |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---- |
| `package.json:38`                                           | `"better-sqlite3": "11.10.0"`                                                           | `"13.2.0"`                                                                      | 1    |
| `package.json:54`                                           | `"electron": "^28.3.3"`                                                                 | `"45.5.0"` (pin exato recomendado)                                              | 1    |
| `package.json:55`                                           | `"electron-builder": "^24.13.3"`                                                        | `"26.18.0"`                                                                     | 1    |
| `package.json:56`                                           | `"electron-vite": "^2.3.0"`                                                             | `"5.0.0"` (opcional; ver 1.5)                                                   | 1    |
| `package.json:34`                                           | `postinstall: node scripts/postinstall-sqlite.cjs && electron-builder install-app-deps` | remover (ou só `electron-builder install-app-deps` até validar)                 | 1    |
| `package.json:63`                                           | `prebuild-install ^7.1.3` (dev)                                                         | remover                                                                         | 1    |
| `package.json:73`                                           | `allowScripts.better-sqlite3: false`                                                    | revisar (sem postinstall, a entrada perde função)                               | 1    |
| `electron-builder.yml:45-47`                                | comenta `build/Release/better_sqlite3.node` e exclui `deps,src`                         | comentar `prebuilds/win32-x64.node`; excluir `prebuilds` de outras plataformas  | 1    |
| `electron-builder.yml:65-67`                                | `asarUnpack` pega `better-sqlite3/**` e `**/*.node`                                     | restringir ao binário win32-x64 (evita descompactar ~17 MB)                     | 1    |
| `electron-builder.yml:69-70`                                | `npmRebuild: true` + comentário "ABI do Electron 28"                                    | avaliar `false` (N-API não precisa rebuild)                                     | 1    |
| `electron-builder.yml` (sem `electronVersion`)              | builder detecta de `node_modules/electron`                                              | opcional: pinar `electronVersion: 45.5.0` para build reprodutível               | 1    |
| `scripts/postinstall-sqlite.cjs:19-20`                      | `28.3.3` / `electron-v119`                                                              | script removido (ou no-op temporário)                                           | 1    |
| `scripts/afterPack.cjs:9-24`                                | comenta wire de 7 fuses e "só macOS na 28"                                              | atualizar para wire de 9 e Windows ≥ 30                                         | 3    |
| `scripts/afterPack.cjs:104-111`                             | 4 fuses, sem integridade                                                                | + `EnableEmbeddedAsarIntegrityValidation`, + `GrantFileProtocolExtraPrivileges` | 3    |
| `scripts/afterPack.cjs:137-143`                             | **falha o build** se integridade estiver ligada                                         | remover o guard (virou requisito)                                               | 3    |
| `scripts/smoke-bundle.mjs:233-250`                          | exige `build/Release/better_sqlite3.node` > 1 MB                                        | exige `prebuilds/win32-x64.node`                                                | 1    |
| `scripts/smoke-bundle.mjs:315-323`                          | assert `electron` começa com `28.`                                                      | assert `45.` (ou leitura dinâmica do `package.json`)                            | 1    |
| `scripts/smoke-bundle.mjs:32`                               | usa `node_modules/electron/dist/electron.exe`                                           | garantir download (`npx install-electron`) antes do smoke                       | 1    |
| `electron.vite.config.ts:26-31`                             | `linkedom` empacotado por causa do Node 18                                              | externalizar + `require` lazy no worker                                         | 2    |
| `electron.vite.config.ts:46-55`                             | `treeshake.moduleSideEffects` para o fallback síncrono                                  | simplificar/remover                                                             | 2    |
| `src/main/lifecycle.ts:74-76`                               | cast para `query-session-end` porque não havia tipagem na 28                            | remover o cast (a 45 tipa o evento)                                             | 1    |
| `README.md:23-26`                                           | "Node embutido do Electron 28 (Node 18.x)"                                              | Node 24.x                                                                       | 4    |
| `README.md:158-160`                                         | idem, seção de runtime                                                                  | idem                                                                            | 4    |
| `docs/perf-budget.md:21`                                    | `Electron 28.3.3`                                                                       | versão nova + data da nova medição                                              | 4    |
| `docs/perf-budget.md:33`                                    | "o Electron de runtime continua 28.3.3"                                                 | atualizar a frase                                                               | 4    |
| `docs/licenses.md:26-28`, `:108`                            | inventário cita `electron 28.3.3` / zip do runtime                                      | atualizar versão e arquivo                                                      | 4    |
| `docs/memory-encryption-plan.md:10,132-134,184-194,364-365` | documento histórico cita ABI 119 / `electron-v119`                                      | **não reescrever o histórico**; acrescentar nota "superado pelo upgrade"        | 4    |
| `.github/workflows/e2e.yml`                                 | `npm ci` + `npm run test:e2e`                                                           | + passo de download do binário (Electron ≥ 42)                                  | 4    |
| `.github/workflows/verify.yml`                              | `npm ci`, `npm run verify`, cobertura                                                   | idem (sem mudança esperada; validar postinstall vazio)                          | 4    |

Fora de escopo por restrição de concorrência: `src/main/actions/**`,
`src/renderer/src/settings/memory/**`, `src/main/voice/**`,
`src/renderer/src/overlay/**` e `src/main/store.ts` — o plano não propõe edições neles.

**Plano paralelo de privilégio:** existe `docs/asinvoker-migration-plan.md` propondo
trocar `requireAdministrator` por `asInvoker`. As duas mudanças são ortogonais (fuses e
integridade de asar não dependem do nível de execução). Se o `asInvoker` entrar antes
deste upgrade, a linha `electron-builder.yml:79` do inventário sai deste escopo e o
checklist de regressão "Elevação" passa a validar o comportamento novo.

---

## 3. Pontos de atenção de API (Electron 29 → 45)

Fonte: `docs/breaking-changes.md` do Electron (`main`), seções 29.0 a 45.0, cruzadas
com os arquivos do repo. Só entram os pontos que **atingem este código**.

### 3.1 P0 — captura de tela é negada pelo handler de permissões na 45

**Mudança (45.0):** pedidos de tela/janela/aba — inclusive os feitos com
`getUserMedia({ video: { mandatory: { chromeMediaSource: 'desktop', ... } } })` — passam
a chegar em `setPermissionRequestHandler` como **`display-capture`**, não mais como
`media`.

**No código:**

- `src/main/permissions.ts:45-51` — `allowsMedia()` só aceita `permission === 'media'`.
- `src/main/permissions.ts:70-71` — registra esse handler em `session.defaultSession`.
- `src/main/voice/instance.ts:263-267` — a sessão usada é `session.defaultSession`.
- `src/renderer/src/capture/grab.ts:116-117` — a captura usa `chromeMediaSource: 'desktop'`.

**Resultado se nada mudar:** toda captura de tela no Electron 45 é negada — a voz
continua (mic é `media`), a captura quebra.

**Correção planejada:** aceitar `display-capture` **com as mesmas travas** de hoje
(apenas o `webContents` do overlay e apenas com consentimento de captura), negando
todo o resto. O teste em `src/main/permissions.test.ts` ganha um caso
`display-capture` e um caso "origem errada continua negada".

### 3.2 P1 — `safeStorage` síncrono está depreciado (removido na 46)

**Mudança (44.0):** `safeStorage.isEncryptionAvailable()`, `encryptString()` e
`decryptString()` estão depreciados e **saem na 46**. Os substitutos são
`isAsyncEncryptionAvailable()`, `encryptStringAsync()` e `decryptStringAsync()` (este
devolve `{ result }`).

**No código:** `src/main/secrets.ts:33` (`isEncryptionAvailable`), `:50`
(`decryptString`), `:85` (`encryptString`).

**Correção planejada:** migrar `secrets.ts` para as APIs assíncronas no mesmo PR do
upgrade (o arquivo não está na lista de trabalho do outro agente). Compatibilidade de
dados: o documento afirma que a chave cifrada com a API síncrona é lida pela
assíncrona — validar com a chave já gravada em `%APPDATA%\absolem\secrets.bin` antes
de descartar a migração reversa.

### 3.3 P2 — binário do Electron não existe após `npm ci`

**Mudança (42.0):** ver 1.7. `scripts/smoke-bundle.mjs:32` monta o caminho
`node_modules/electron/dist/electron.exe` e, nas linhas `92-96`, usa `spawnSync` nele.

**Correção planejada:** adicionar `npx install-electron` (ou `npx electron --version`)
como passo explícito no smoke e no workflow E2E; falhar cedo com mensagem clara se
`electron.exe` não existir.

### 3.4 P2 — binário nativo velho sobrevive ao upgrade

`better-sqlite3@11.10.0` já gravou `build/Release/better_sqlite3.node` (ABI 119) e o
marcador `.absolem-abi`. Na 13.2.0, `lib/binding.js` prefere `build/Release` antes de
`prebuilds/`. Sem apagar `node_modules\better-sqlite3\build`, o app empacotado carrega
o binário antigo e falha com `NODE_MODULE_VERSION 119 ... 150`.

**Correção planejada:** remover `scripts/postinstall-sqlite.cjs` e documentar no PR que
o upgrade exige `npm ci` limpo (ou apagar `node_modules/better-sqlite3/build`).
`src/main/memory/db.ts:221` (`require('better-sqlite3')`) não muda.

### 3.5 P2 — `smoke-bundle.mjs` trava a versão antiga

`scripts/smoke-bundle.mjs:315-323` falha se `info.electron` não começar com `28.`. É o
gate que impede qualquer bump de passar. Atualizar junto com a Fase 1, junto do caminho
do binário nativo (`:233-250`).

### 3.6 P3 — preload sandbox: verificado, sem ação

**Mudança (45.0):** preloads sandboxed perdem `require('events'|'timers'|'url')` e os
globais `Buffer`, `setImmediate`, `clearImmediate`. `ipcRenderer`/`process` continuam
com métodos de `EventEmitter`.

**No código:** `src/preload/index.ts:1` importa apenas `contextBridge`/`ipcRenderer`;
`:47-56` usa `ipcRenderer.on`/`removeListener`; `:212` expõe a API via
`contextBridge.exposeInMainWorld`. **Nada a mudar** — só garantir cobertura no E2E
(`tests/e2e/helpers.ts:51` já sobe o app real).

### 3.7 P3 — `utilityProcess` (parser de busca)

**Mudanças (37.0):** rejeição não tratada em utility process passa a **avisar** em vez
de derrubar o processo; `process.exit()` mata o processo de forma síncrona.

**No código:** `src/main/search/extractClient.ts:90-96` (`utilityProcess.fork`),
`:153-161` (tratamento de `exit`), `src/main/search/extractWorker.ts:54-69` (loop de
mensagens). O worker já responde erro em vez de morrer; comportamento muda apenas para
rejeições fora do handler. **Ação:** opcional, registrar
`process.on('unhandledRejection')` no worker para manter o timeout de 8 s como única
fonte de falha (sem mudança obrigatória).

### 3.8 P3 — diálogos passam a abrir em Downloads

**Mudança (43.0):** `showOpenDialog`/`showSaveDialog` sem `defaultPath` abrem na pasta
Downloads e o SO deixa de lembrar o último diretório.

**No código:** `src/main/theme-io.ts:121` e `:141` (exportar/importar tema) não passam
`defaultPath`. **Ação:** nenhuma obrigatória; se a UX piorar, guardar o último
diretório no store e passar `defaultPath`.

### 3.9 P3 — `query-session-end` agora é tipado

`src/main/lifecycle.ts:74-76` faz cast porque o evento não existia nas typings da 28.
Na 45 ele é tipado; remover o cast (limpeza de 3 linhas, sem mudança de runtime).

### 3.10 P3 — regressão visual do Chromium 120 → 156 (teste manual)

Sem breaking change documentada, mas são 36 versões de Chromium (120 → 156) sobre uma
janela transparente com `setIgnoreMouseEvents(..., { forward: true })` e
`setAlwaysOnTop(true, 'screen-saver')`:

- `src/main/overlay/overlayWindow.ts:119-126` — `transparent`,
  `backgroundColor: '#00000000'`, `frame: false`, `focusable: false`.
- `src/main/overlay/overlayWindow.ts:150-159` — `alwaysOnTop('screen-saver')` e o
  toggle de `setIgnoreMouseEvents`.
- `src/main/capture/instance.ts:225-247` — janela de seleção de região (mesma receita).
- `src/renderer/src/overlay/OverlayApp.tsx:262-263` — `getUserMedia` injetado.

Cobertura: checklist manual da Fase 4 (item 4), não teste automatizado.

---

## 4. Fases

### Fase 0 — baseline (0,5 dia)

Objetivo: número de referência confiável **antes** de qualquer bump.

```powershell
cd "C:\Users\TiffoDi\desenv\Kolnd Hub\Absolem"
npm ci
npm run verify
npm run test:coverage
npm run build
npm run package:dir
npm run test:bundle
```

Registrar em anexo ao PR (ou no próprio plano, ao executar):

| Medida                      | Como obter                                                                                     | Baseline desta árvore (2026-12-01)            |
| --------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------- |
| versão instalada            | `node -e "console.log(require('electron/package.json').version)"`                              | `28.3.3`                                      |
| ABI do binário              | `Get-Content node_modules\better-sqlite3\build\Release\.absolem-abi` (marcador do postinstall) | `electron-v119-28.3.3-win32-x64`              |
| `out/main/index.js`         | `(Get-Item out\main\index.js).Length`                                                          | `707.344` B                                   |
| `out/main/extractWorker.js` | `(Get-Item out\main\extractWorker.js).Length`                                                  | `639.861` B                                   |
| `app.asar`                  | `(Get-Item dist\win-unpacked\resources\app.asar).Length`                                       | `19.773.782` B                                |
| cobertura                   | `npm run test:coverage` (limiares em `vitest.config.ts`: 80/70/85/80)                          | registrar statements/branches/functions/lines |
| fuses                       | log de `npm run package:dir` → `wire de fuses v1 com 7 posições`                               | 7 posições                                    |
| smoke do `.exe`             | abrir `dist\win-unpacked\Absolem.exe` (UAC) e conferir bandeja                                 | ok                                            |

**Aceite:** `verify`, `test:coverage`, `build`, `package:dir` e `test:bundle` verdes; os
números acima anotados.
**Rollback:** não se aplica (nada muda).

### Fase 1 — bump de runtime e do módulo nativo (2–3 dias)

#### 1A. Dependências

`package.json` (diff esperado):

```diff
-    "electron": "^28.3.3",
-    "electron-builder": "^24.13.3",
-    "electron-vite": "^2.3.0",
-    "prebuild-install": "^7.1.3",
+    "electron": "45.5.0",
+    "electron-builder": "26.18.0",
+    "electron-vite": "5.0.0",
```

```diff
-    "better-sqlite3": "11.10.0",
+    "better-sqlite3": "13.2.0",
```

```diff
-    "postinstall": "node scripts/postinstall-sqlite.cjs && electron-builder install-app-deps"
```

Não existe `@types/electron`: o pacote é um stub depreciado ("electron provides its own
type definitions"). O que muda é `@types/node`, que vem por dependência do Electron 45
(`^24.9.0`).

Procedimento seguro (módulo nativo):

```powershell
Remove-Item -Recurse -Force node_modules\better-sqlite3\build -ErrorAction SilentlyContinue
npm install --save-exact better-sqlite3@13.2.0
npm install --save-dev --save-exact electron@45.5.0 electron-builder@26.18.0 electron-vite@5.0.0
npm uninstall --save-dev prebuild-install
npm ci
```

> `npm install` altera `package-lock.json` — é esperado nesta fase (o plano não roda
> nada; o executor roda). Se a Fase 1 for só runtime + módulo nativo, pule a linha do
> `electron-vite` (o bump dele é opcional e pode ser um PR próprio).

#### 1B. `better-sqlite3` N-API: apagar a maquinaria de ABI

- Remover `scripts/postinstall-sqlite.cjs` (o script `electron-v119` deixa de existir).
- `electron-builder.yml:45-47` — trocar o comentário e excluir os prebuilds inúteis:

  ```yaml
  - '!**/node_modules/better-sqlite3/{deps,src}/**'
  - '!**/node_modules/better-sqlite3/prebuilds/{darwin,linux,linuxmusl,win32-arm64}*.node'
  ```

- `electron-builder.yml:65-67` — restringir o unpack ao binário usado:

  ```yaml
  asarUnpack:
    - '**/node_modules/better-sqlite3/prebuilds/win32-x64.node'
    - '**/*.node'
  ```

- `electron-builder.yml:69-70` — decidir `npmRebuild`. Recomendado `false`: a 13.2.0
  não precisa rebuild (N-API + `gypfile: false`). Se o log do primeiro
  `package:dir` mostrar tentativa de rebuild, manter `true` só até confirmar que o
  `@electron/rebuild` pula o pacote (**a confirmar**, seção 8).

#### 1C. Ajustes de código e de teste

- `src/main/lifecycle.ts:74-76` — remover o cast de `query-session-end`.
- `src/main/permissions.ts:45-51` — aceitar `display-capture` com as travas atuais (3.1).
- `src/main/secrets.ts:33,50,85` — APIs assíncronas de `safeStorage` (3.2).
- `scripts/smoke-bundle.mjs`:
  - `:233-250` → caminho `prebuilds/win32-x64.node`;
  - `:283` → texto do check;
  - `:315-323` → comparar com a versão de `package.json` em vez de `28.`;
  - `:32` → validar existência de `electron.exe` e orientar `npx install-electron`.

**Aceite da Fase 1**

1. `npm ci` termina sem rodar `postinstall-sqlite` e sem MSVC.
2. `npm run verify` verde **incluindo** o novo caso de `display-capture` em
   `src/main/permissions.test.ts`.
3. `npm run build` gera `out/main/{index,extractWorker}.js`.
4. `npm run package:dir` loga `wire de fuses v1 com 9 posições` e
   `updating asar integrity executable resource` (a 26.18.0 grava o recurso desde já,
   mesmo com o fuse ainda desligado — isso é esperado nesta fase).
5. `npm run test:bundle` verde, com `NATIVE_OK {"n":1}` carregando o `.node` de dentro
   do asar e `runtime é Electron 45`.
6. `npm run test:e2e` verde.
7. Boot manual do `Absolem.exe`: UAC, bandeja, overlay, memória (criar/editar/apagar
   uma memória) e captura de uma tela.
8. `app.asar` menor que o baseline (sai a cadeia `prebuild-install`/`bindings`).

**Rollback:** `git revert` do PR + `npm ci` + restaurar `scripts/postinstall-sqlite.cjs`
do histórico (ele está versionado) e rodar `npm run postinstall` para baixar o prebuild
`electron-v119` de novo. O app volta ao estado atual sem tocar em dados do usuário
(`%APPDATA%\absolem` é compatível — schema SQLite não muda).

### Fase 2 — remover o workaround do `linkedom` (0,5–1 dia)

**Por que dá para remover:** `electron.vite.config.ts:27-30` justifica o bundle porque
"o Node 18 do Electron 28 não consegue carregar `css-select` (ESM) com `require`". Com
Node 24 no runtime, `require()` de ESM sem top-level await funciona.

**O que fazer**

1. `electron.vite.config.ts:31` → `externalizeDepsPlugin()` (sem `exclude`).
2. Tirar o import estático de `extractReadable` do topo de `src/main/index.ts:21` e
   movê-lo para dentro do ramo `if (import.meta.env.DEV)` (junto do
   `import('./dev/smoke')` em `:154-177`). É isso que permite remover o
   `treeshake.moduleSideEffects` de `electron.vite.config.ts:46-55`: com o parser
   externo, o problema deixa de ser tamanho e passa a ser **não executar
   `require('linkedom')` na main em produção** — um import estático sobrevivente faria
   isso na inicialização.
3. `src/main/search/extractWorker.ts` — **não** trocar o `import { parseHTML } from
'linkedom'` de `src/main/search/extract.ts:1` por `require` dentro da função: o
   `extract.ts` também roda no vitest (ESM) e o `require` quebraria os testes. Com o
   pacote externalizado, o build CJS do worker emite `require('linkedom')` no topo do
   chunk, executado **quando o `utilityProcess` sobe** — que já é sob demanda
   (`extractClient.ts:163-174` só faz `fork` no primeiro pedido). Esse é o "lazy" que
   interessa: o custo fica no processo filho, nunca na main.
4. Manter o worker como CJS: é o que o `utilityProcess` carrega hoje e o caminho
   `extractWorker.js` é resolvido ao lado de `index.js` (`extractClient.ts:86-96`).

**Efeito esperado (medir, não presumir):**

- `out/main/extractWorker.js` cai de **639.861 B** para alguns kB (o parser sai do
  bundle e passa a vir de `node_modules/linkedom`, que **já está no asar** — conferido
  na listagem atual: `linkedom`, `css-select`, `htmlparser2`, `domutils` estão lá).
- `out/main/index.js` **não deve mudar**: o `grep` no `out/main/index.js` atual não
  encontra `linkedom`/`css-select`; o workaround já mantém o parser fora do main.
  Se mudar, é sinal de regressão no `treeshake` — comparar com o baseline da Fase 0.
- `app.asar` ~600 kB menor (deixa de duplicar o parser).

**Aceite:** `npm run build`; `Select-String out\main\index.js -Pattern "linkedom","css-select"`
sem resultado; `npm test`; `npm run package:dir`; `npm run test:bundle`; e um teste
manual de busca web (o caminho `extractWorker` é o de produção) confirmando que o
worker sobe, extrai e volta a responder — inclusive o timeout de 8 s
(`extractClient.ts:100`, `:176-183`).

**Rollback:** reverter só `electron.vite.config.ts` + `extractWorker.ts` + o import em
`index.ts` é um PR pequeno e independente.

### Fase 3 — fuses: integridade de asar no Windows (1–1,5 dia)

**Estado atual:** `scripts/afterPack.cjs:104-111` grava 4 fuses; `:137-143` **falha de
propósito** se `EnableEmbeddedAsarIntegrityValidation` estiver ligado (na 28 só havia
macOS). Com Electron 45 + electron-builder 26 o cenário mudou.

**O que fazer em `afterPack.cjs`:**

1. Ler o wire atual (`before`, já em `:94`) **sem espalhá-lo no config**. O
   `flipFuses` normaliza cada valor com a regra
   `b === undefined ? INHERIT : b ? ENABLE : DISABLE`
   (`node_modules/@electron/fuses/dist/index.js`); um `FuseState.DISABLE` (48) vindo de
   `before` é _truthy_ e viraria **ENABLE**. Converter com `FuseState.ENABLE`:

   ```js
   // before já foi lido em :94
   const isEnabled = (option) => before[option] === FuseState.ENABLE

   const config = {
     version: FuseVersion.V1,
     [FuseV1Options.RunAsNode]: false,
     [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
     [FuseV1Options.EnableNodeCliInspectArguments]: false,
     [FuseV1Options.OnlyLoadAppFromAsar]: true,
     [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
     [FuseV1Options.GrantFileProtocolExtraPrivileges]: true,
     // Preserva o que não é decisão do app (FuseState -> boolean):
     [FuseV1Options.EnableCookieEncryption]: isEnabled(FuseV1Options.EnableCookieEncryption),
     [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: isEnabled(
       FuseV1Options.LoadBrowserProcessSpecificV8Snapshot
     ),
     [FuseV1Options.WasmTrapHandlers]: isEnabled(FuseV1Options.WasmTrapHandlers)
   }
   ```

   Se o wire do 45.5.0 tiver menos de 9 posições, apagar as chaves `>= wireLength`
   antes do `flipFuses` (ele lança
   `"the fuse wire in this version of Electron is not long enough"`).

2. `GrantFileProtocolExtraPrivileges` **explicitamente ENABLE**: o renderer é carregado
   por `file://` (`src/main/lifecycle.ts:100`, `src/main/overlay/overlayWindow.ts:176`)
   e a CSP permite `'self'`; desligar esse fuse tende a quebrar assets carregados por
   `file://`. Não é para "endurecer" aqui.
3. Remover o guard de `:137-143` e atualizar o cabeçalho (`:9-24`).
4. Manter a releitura byte a byte (`:126-133`) e adicionar os dois fuses novos à lista
   `wanted` para que o build falhe se não pegarem.
5. Opcional, depois de confirmar o wire de 9: `strictlyRequireAllFuses: true` no
   `config` para que um fuse adicionado numa major futura falhe o build em vez de
   passar silenciosamente.

**De onde vem o `ElectronAsarIntegrity`:** o electron-builder 26.18.0 calcula o hash do
header do asar e grava o recurso PE `INTEGRITY/ELECTRONASAR`
(`app-builder-lib@26.18.0/out/electron/electronWin.js:9-37`) **antes** do `afterPack`.
Formato documentado:
`[{ "file": "resources\\app.asar", "alg": "sha256", "value": "<hash>" }]`.

**Ordem e assinatura:** o fluxo do builder é `copyAppFiles` → `afterPack` (nosso hook)
→ `doAddElectronFuses` (se `electronFuses` no YAML) → assinatura. Como já flipamos fuses
no `afterPack`, **não** configurar `electronFuses` no YAML (evita flip duplo). Não há
assinatura hoje (`electron-builder.yml:81-82`); se o Hub passar a assinar, a assinatura
continua depois dos fuses, como o builder já faz.

**Verificações (as três são obrigatórias):**

1. `npm run package:dir` → log `wire de fuses v1 com 9 posições` e
   `fuses verificados no exe: ... EnableEmbeddedAsarIntegrityValidation` e
   `GrantFileProtocolExtraPrivileges`.
2. Boot do `.exe`: abre, carrega overlay e configurações (prova que a integridade do
   asar bateu e que `file://` continua funcionando).
3. Teste de adulteração **numa cópia** de `dist/win-unpacked`:

   ```powershell
   Copy-Item -Recurse dist\win-unpacked "$env:TEMP\absolem-tamper"
   # alterar 1 byte dentro do app.asar mantendo o tamanho
   $p = "$env:TEMP\absolem-tamper\resources\app.asar"
   $b = [IO.File]::ReadAllBytes($p); $b[$b.Length - 10] = $b[$b.Length - 10] -bxor 0xFF
   [IO.File]::WriteAllBytes($p, $b)
   & "$env:TEMP\absolem-tamper\Absolem.exe"
   ```

   Esperado: o app encerra na inicialização (validação de integridade). Se abrir
   normalmente, o fuse não está ativo ou o recurso não foi gravado.

**Aceite:** os três acima + `test:bundle` verde.

**Rollback:** reverter `afterPack.cjs` e o `electron-builder` para 24.13.3 mantém o app
funcionando (sem integridade no Windows). Como o fuse é gravado no `.exe`, não há risco
de "meio aplicado": o build falha se a releitura não conferir.

### Fase 4 — CI, documentação e regressão manual (1–2 dias)

**CI**

- `.github/workflows/e2e.yml`: adicionar, depois de `npm ci` e antes do build:

  ```yaml
  - name: Ensure Electron binary (Electron >= 42 downloads on demand)
    run: npx install-electron --no
  ```

  (o bin `install-electron` existe em `electron@45.5.0`; `--no` evita o prompt).

- `.github/workflows/verify.yml`: nenhuma mudança de versão de Node é necessária
  (`node-version: 22` ≥ 22.12). Conferir que `npm ci` não depende mais de MSVC para o
  `better-sqlite3`.
- Cache do Electron (`~\AppData\Local\electron\Cache`) continua válido; o cache do
  `electron-builder` também.
- Opcional (fora deste PR): job que rode `npm run package:dir` + `test:bundle` no CI —
  hoje o repositório não tem job de packaging do Absolem.

**Documentação**

- `README.md:23-26` e `:158-160`: Node embutido passa de 18.x para 24.x; remover a
  menção a prebuild por ABI.
- `docs/perf-budget.md:21` e `:33`: nova versão de Electron + data da nova medição
  (não reaproveitar os números de CPU/RSS de 2026-11-26 como se fossem da build nova).
- `docs/licenses.md:26-28` e `:108`: versão e nome do zip do runtime.
- `docs/memory-encryption-plan.md`: **documento histórico**; adicionar uma nota no topo
  ("ABI 119/Electron 28 superados — ver `docs/electron-upgrade-plan.md`") em vez de
  reescrever as seções 2.2/7.2.

**Checklist de regressão manual** (Windows 10/11, conta elevada, um monitor 1920x1080
e, se possível, um segundo monitor):

| Área            | Passos                                                                             | Esperado                                                       |
| --------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Voz             | Configurações → Voz → consentir → atalho → falar uma frase curta                   | Áudio do mic chega, transcrição aparece, resposta em áudio     |
| Voz (negado)    | Revogar consentimento e tentar de novo                                             | `getUserMedia` negado com mensagem clara, sem crash            |
| Captura: tela   | Pedir "o que está na tela?"                                                        | Overlay some durante a captura e volta; imagem correta         |
| Captura: janela | Escolher uma janela específica                                                     | Captura só da janela, sem moldura do overlay                   |
| Captura: região | Abrir seleção de região em cada monitor                                            | Overlay de seleção cobre a tela, clique atravessa fora da área |
| Overlay         | Mostrar/ocultar pelo atalho; arrastar; passar o mouse sobre o avatar               | Transparente, sempre no topo, clique atravessa fora do avatar  |
| Overlay + jogo  | Abrir um jogo em janela cheia/borderless                                           | Overlay visível acima; auto-hide em fullscreen exclusivo       |
| Bandeja         | Clique direito → Abrir overlay/Configurações/Sair; balão de primeira execução      | Menu e balão funcionam                                         |
| Autostart       | Ligar/desligar em Configurações e conferir `shell:startup`/registro                | Alterna sem erro; `--hidden` sobe só na bandeja                |
| SQLite          | Criar/editar/apagar memória; exportar e importar JSON                              | Tudo persiste após fechar e reabrir o app                      |
| Atualização     | Rodar `kolnd-hub/scripts/build-absolem.ps1` e abrir o app a partir da pasta da Hub | `win-unpacked` copiado, app abre com os dados antigos          |
| Elevação        | Abrir o `.exe` sem "executar como admin"                                           | UAC pede elevação (mantém `requireAdministrator`)              |

---

## 5. Riscos

| #   | Risco                                                                                             | Impacto | Mitigação                                                                                  | Como verificar                                                      |
| --- | ------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| R1  | Prebuild do `better-sqlite3` não existe para a ABI 148/149/150 no Windows                         | P0      | Usar `better-sqlite3@13.2.0` (N-API, binário no npm)                                       | `test:bundle` → `NATIVE_OK`; `memory.stats` no app empacotado       |
| R2  | `build/Release` velho (ABI 119) tem precedência sobre `prebuilds/`                                | P0      | Apagar `node_modules/better-sqlite3/build` no upgrade; remover o postinstall antigo        | Log do app sem `NODE_MODULE_VERSION`; `test:bundle`                 |
| R3  | `display-capture` negado pelo handler de permissões (45.0)                                        | P0      | Aceitar `display-capture` só para o overlay e com consentimento                            | Caso novo em `permissions.test.ts` + captura manual                 |
| R4  | Integridade de asar ligada sem recurso `INTEGRITY/ELECTRONASAR` → app não inicia                  | P0      | Só ligar o fuse com `electron-builder >= 26`; validar boot do `win-unpacked`               | Boot do `.exe` + `npm run test:bundle`                              |
| R5  | `flipFuses` no `afterPack` apaga/reescreve o recurso de integridade                               | P0      | O fuse só patcheia os sentinelas; validar com o teste de adulteração da Fase 3             | Teste de 1 byte alterado → app deve encerrar                        |
| R6  | `safeStorage` síncrono removido na 46 (depreciado na 44)                                          | P1      | Migrar `secrets.ts` para `*Async` já neste upgrade                                         | Salvar chave, fechar, reabrir e testar a chave; `npm run typecheck` |
| R7  | Electron ≥ 42 sem binário após `npm ci` (smoke/CI usam `node_modules/electron/dist/electron.exe`) | P1      | `npx install-electron` explícito no smoke e no E2E; erro claro se faltar                   | `npm ci && npm run test:bundle` numa pasta limpa                    |
| R8  | `smoke-bundle.mjs` fixa `electron 28.*` e o caminho antigo do `.node`                             | P1      | Atualizar asserts (versão lida do `package.json`, `prebuilds/win32-x64.node`)              | `npm run test:bundle`                                               |
| R9  | `@types/node@24` (via Electron 45) quebra o typecheck (TS 5.7)                                    | P1      | Rodar `npm run typecheck` cedo; se necessário, subir TS na mesma fase                      | `npm run typecheck` limpo                                           |
| R10 | Chromium 156 muda composição de janela transparente / click-through / always-on-top               | P1      | Checklist manual do overlay e da seleção de região                                         | Item "Overlay" e "Captura: região" da Fase 4                        |
| R11 | `better-sqlite3@13` inclui 8 prebuilds (~17 MB) e infla o pacote                                  | P2      | Excluir `prebuilds` de outras plataformas em `electron-builder.yml`                        | `app.asar`/`win-unpacked` comparados ao baseline                    |
| R12 | Fuse novo (wire de 9) sem decisão explícita no build futuro                                       | P2      | Config com todas as posições (booleans, nunca `FuseState` cru) + `strictlyRequireAllFuses` | Build falha se a lista mudar                                        |
| R13 | `electron-builder 26` muda layout/schema (`win-unpacked`, `requestedExecutionLevel`)              | P2      | Rodar `package:dir` e abrir o `.exe` (UAC deve continuar)                                  | Checklist "Elevação" e `test:bundle`                                |
| R14 | `electron-vite 5` altera resolução de entrada dupla (`index` + `extractWorker`)                   | P2      | Bump isolado, com `test:bundle` e busca web manual                                         | `test:bundle` + captura de `out/main/extractWorker.js`              |
| R15 | Usuário em Windows 10 com Chromium 156                                                            | P2      | README da 45.5.0 declara Windows 10+; validar num host Win10 se houver no parque           | Boot em máquina Win10 (**a confirmar** se há host disponível)       |
| R16 | Assinatura aplicada **antes** dos fuses/integridade invalida o `.exe` assinado                    | P2      | Manter a ordem do builder (`afterPack` → fuses → sign); não assinar dentro do `afterPack`  | `signtool verify /pa` no `.exe` depois do build; abrir o app        |
| R17 | Node 18 → 24 no runtime: mudança em `fs`/`stream`/`crypto` usados no main                         | P2      | `npm run verify` + `test:bundle` + smoke manual cobrem os caminhos quentes                 | Suíte completa + memória, busca web e export/import manual          |

---

## 6. Esforço estimado

| Fase | Escopo                                                       | Dias (1 dev, Windows) |
| ---- | ------------------------------------------------------------ | --------------------- |
| 0    | Baseline, números, smoke                                     | 0,5                   |
| 1    | Electron 45 + better-sqlite3 13 + builder 26 + ajustes P0/P1 | 2–3                   |
| 2    | `linkedom` externo + worker lazy                             | 0,5–1                 |
| 3    | Fuses + integridade de asar + teste de adulteração           | 1–1,5                 |
| 4    | CI, docs, checklist manual (inclui tempo de UAC/boot real)   | 1–2                   |
| —    | **Total**                                                    | **5–8**               |

Premissas: um único desenvolvedor; sem bloqueio de rede; máquina de referência sem
MSVC (por isso a rota N-API). A Fase 3 pode rodar em paralelo com a 4; a 2 só depois da
1 (precisa do Node 24 no bundle para justificar a remoção).

---

## 7. Estratégia de rollback (resumo)

| Ponto de rollback      | Como                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Qualquer fase          | PRs separados por fase; `git revert` do PR + `npm ci`.                                                                                                |
| Fase 1 (runtime)       | Restaurar `scripts/postinstall-sqlite.cjs` do histórico, `npm ci`, `npm run postinstall` (baixa `electron-v119` de novo). Dados do usuário não mudam. |
| Fase 2 (`linkedom`)    | Reverter só `electron.vite.config.ts` + `extractWorker.ts`; o pacote antigo continua no asar.                                                         |
| Fase 3 (fuses)         | Reverter `afterPack.cjs` e `electron-builder`; o `.exe` é regerado no próximo build (o fuse vive no binário, não no app).                             |
| Emergência pós-release | O artefato é o `win-unpacked` copiado pela Hub (`kolnd-hub/scripts/build-absolem.ps1`); republicar o `win-unpacked` anterior restaura o app.          |

---

## 8. A confirmar (não inventar)

1. **`@electron/rebuild` com `better-sqlite3@13`**: se `npmRebuild: true` ainda tenta
   compilar com `gypfile: false`. Confirmar no log do primeiro `package:dir` numa máquina
   sem MSVC. Se tentar, `npmRebuild: false`.
2. **Wire de fuses do 45.5.0**: esperado **9 posições** (até `WasmTrapHandlers`). O hook
   já aborta se o wire for curto; confirmar no log `wire de fuses v1 com N posições`.
3. **`@electron/fuses@2.1.3` + Electron 45**: se o wire tem mesmo 9 posições e quais
   são os valores atuais de `WasmTrapHandlers`, `EnableCookieEncryption` e
   `LoadBrowserProcessSpecificV8Snapshot` (o script precisa converter `FuseState` para
   boolean; conferir que o valor preservado é o esperado, não o invertido).
4. **Ordem integridade × fuses**: se o `flipFuses` preserva byte a byte o recurso
   `INTEGRITY/ELECTRONASAR` gravado antes. Prova = teste de adulteração da Fase 3.
5. **`file://` + `GrantFileProtocolExtraPrivileges`**: confirmar que ENABLE é o valor
   necessário para o renderer carregar `out/renderer/index.html` e assets a partir do
   asar (o oposto — desligar — quebra).
6. **TypeScript 5.7 × `@types/node@24.9`**: se o `typecheck` fica limpo ou se é preciso
   subir o TS antes do bump.
7. **`electron-vite@5.0.0`** preservando o segundo input e o `entryFileNames` sem ajuste.
8. **Windows 10**: o README da 45.5.0 declara "Windows 10 and up"; se o parque ainda tem
   Win10, validar boot e overlay num host real (a matriz do Chromium 156 para Win10 não
   foi consultada neste plano).
9. **Tamanho final** de `app.asar`/`win-unpacked` depois de excluir os prebuilds de outras
   plataformas e o bundle do `linkedom` (as estimativas de −600 kB e −15 MB são
   aritmética dos artefatos, não medição).
10. **Primeiro download do Electron no CI** com o fluxo novo (`npx install-electron`):
    tempo e se o cache atual (`~\AppData\Local\electron\Cache`) é aproveitado.

---

## 9. PR checklist

Cada fase é um PR. Antes de abrir, rodar **exatamente** isto, nesta ordem, em
`C:\Users\TiffoDi\desenv\Kolnd Hub\Absolem` (PowerShell):

```powershell
# 0. Árvore limpa e dependências do lockfile
git status --short
npm ci

# 1. Gate rápido
npm run verify

# 2. Cobertura (limiares em vitest.config.ts: 80/70/85/80)
npm run test:coverage

# 3. Build do electron-vite
npm run build

# 4. Tamanhos que entram no relatório da fase
(Get-Item out\main\index.js).Length
(Get-Item out\main\extractWorker.js).Length

# 5. Dist do erro: nada de linkedom no main (Fase 2)
Select-String -Path out\main\index.js -Pattern "linkedom","css-select"

# 6. Pacote + fuses (ler o log: "wire de fuses v1 com N posições")
npm run package:dir

# 7. Tamanho do asar e presença do binário nativo
(Get-Item dist\win-unpacked\resources\app.asar).Length
Test-Path dist\win-unpacked\resources\app.asar.unpacked\node_modules\better-sqlite3\prebuilds\win32-x64.node

# 8. Smoke do bundle (Playwright + módulo nativo dentro do asar)
npm run test:bundle

# 9. E2E (build + Playwright)
npm run test:e2e

# 10. Formatação do próprio plano
npx prettier --check docs\electron-upgrade-plan.md
```

Checklist de revisão:

- [ ] A versão em `package.json` foi pinada e o `package-lock.json` foi commitado junto.
- [ ] Só os arquivos listados na seção 2 (para a fase em questão) foram alterados; nada
      em `src/**`, `scripts/**`, `electron-builder.yml` ou `electron.vite.config.ts` fora
      do escopo da fase.
- [ ] `dist/` e `out/` **não** foram commitados (gitignored).
- [ ] O PR descreve o rollback (seção 7) e anexa os números do baseline × novo.
- [ ] Se a fase mudou fuses, o PR traz a saída do teste de adulteração.
- [ ] Se a fase mudou `better-sqlite3`, o PR traz `NATIVE_OK` do `test:bundle`.
- [ ] `README.md`, `docs/perf-budget.md` e `docs/licenses.md` atualizados quando a
      versão do runtime mudou (Fase 1/4).
