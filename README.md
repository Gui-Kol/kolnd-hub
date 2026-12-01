<p align="center">
  <img src="kolnd-hub/resources/icon.png" width="132" alt="Ícone do Kolnd Hub" />
</p>

<h1 align="center">Kolnd Hub</h1>

<p align="center">
  <strong>Central de controle do ecossistema Kolnd.</strong><br />
  Um hub desktop para iniciar, monitorar e organizar seus programas, jogos e o próprio PC.
</p>

<p align="center">
  <a href="https://github.com/Gui-Kol/kolnd-hub/releases/latest">
    <img alt="Última release" src="https://img.shields.io/github/v/release/Gui-Kol/kolnd-hub?style=flat-square&label=release&color=38bdf8" />
  </a>
  <a href="https://github.com/Gui-Kol/kolnd-hub/actions/workflows/ci.yml">
    <img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Gui-Kol/kolnd-hub/ci.yml?branch=Dev&style=flat-square&label=CI" />
  </a>
  <a href="https://github.com/Gui-Kol/kolnd-hub/actions/workflows/codeql.yml">
    <img alt="CodeQL" src="https://img.shields.io/github/actions/workflow/status/Gui-Kol/kolnd-hub/codeql.yml?branch=Dev&style=flat-square&label=CodeQL" />
  </a>
  <img alt="Windows 10/11" src="https://img.shields.io/badge/Windows-10%2F11-0078D6?style=flat-square&logo=windows&logoColor=white" />
  <img alt="Electron 28" src="https://img.shields.io/badge/Electron-28-47848F?style=flat-square&logo=electron&logoColor=white" />
  <img alt="React 18" src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" />
  <img alt="TypeScript 5" src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="Licenças MIT e GPL-3.0" src="https://img.shields.io/badge/licen%C3%A7as-MIT%20%2B%20GPL--3.0-22c55e?style=flat-square" />
</p>

---

O **Kolnd Hub** é um aplicativo desktop para Windows que funciona como a central de controle de um ecossistema de programas. A partir de uma única interface, você abre e encerra ferramentas, acompanha logs ao vivo, organiza uma biblioteca de jogos, cuida do PC (inicialização, vídeo, energia, memória, atualizações e temperaturas) e mantém o Kloud Games e o Absolem instalados e atualizados.

Este repositório é um **monorepo** e contém o Hub, os programas que ele gerencia e todo o ferramental de build, testes e release.

## Índice

- [Destaques](#destaques)
- [Ecossistema](#ecossistema)
- [Funcionalidades](#funcionalidades)
  - [Ferramentas e dashboard](#ferramentas-e-dashboard)
  - [Biblioteca de jogos](#biblioteca-de-jogos)
  - [Chat (Go Live)](#chat-go-live)
  - [Meu PC](#meu-pc)
  - [Acesso remoto](#acesso-remoto)
  - [Atualizações do Hub](#atualizações-do-hub)
  - [Bandeja, janela e primeira execução](#bandeja-janela-e-primeira-execução)
  - [Registro de uso e privacidade](#registro-de-uso-e-privacidade)
  - [Desinstalação e dados](#desinstalação-e-dados)
- [Arquitetura](#arquitetura)
  - [Stack](#stack)
  - [Processos e IPC](#processos-e-ipc)
  - [Configuração persistente](#configuração-persistente)
  - [Modelo de segurança](#modelo-de-segurança)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Instalação para o usuário final](#instalação-para-o-usuário-final)
- [Desenvolvimento](#desenvolvimento)
  - [Pré-requisitos](#pré-requisitos)
  - [Primeiros passos](#primeiros-passos)
  - [Scripts do Hub](#scripts-do-hub)
  - [Testes de todo o monorepo](#testes-de-todo-o-monorepo)
  - [Build do instalador](#build-do-instalador)
- [Qualidade e CI](#qualidade-e-ci)
- [Segurança e privacidade](#segurança-e-privacidade)
- [Status do projeto](#status-do-projeto)
- [Documentação](#documentação)
- [Licença](#licença)
- [Créditos](#créditos)

## Destaques

- **Um lugar para tudo**: ferramentas do dia a dia, jogos, chat, manutenção do PC e acesso remoto.
- **Instalador único**: o `Kolnd Hub Setup <versão>.exe` embute o Absolem e o MSI do Kloud Games.
- **Configuração sobrevive a atualizações e desinstalações** (por padrão, os dados ficam em `%APPDATA%\kolnd-hub`).
- **Nada de telemetria**: logs, diagnóstico, crash reports e registro de uso são locais.
- **Atualização segura pelo próprio app**: release do GitHub, SHA-256 publicado e verificação de assinatura antes de executar.
- **Interface moderna** em Electron + React, com bandeja do sistema, título customizado e transições suaves.
- **Qualidade automatizada**: TypeScript strict, ESLint, Prettier, Vitest, Playwright, CodeQL e CI no Windows.

## Ecossistema

| Componente      | O que é                                                                                                                                                 | Stack                                                              | Distribuição                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| **Kolnd Hub**   | O aplicativo principal: dashboard, biblioteca, chat, Meu PC, configurações e bandeja.                                                                   | Electron 28 + electron-vite + React 18 + TypeScript + Tailwind CSS | Instalador NSIS `per-user`                                |
| **Absolem**     | Assistente de IA na área de trabalho: avatar holográfico, voz em tempo real, memória local, catálogo de apps (Menu Iniciar e Microsoft Store) e Gemini. | Electron 28 + React 18 + TypeScript + Canvas2D + SQLite            | Embutido em `resources/programs/Absolem`                  |
| **Kloud Games** | Servidor self-hosted de streaming de jogos para Moonlight (fork do Sunshine, da LizardByte).                                                            | C++ / CMake / MSYS2 (UCRT64) / WiX                                 | MSI embutido, instalado em `C:\Program Files\KLOUD_GAMES` |

```mermaid
flowchart LR
  U[Usuário] --> H[Kolnd Hub]
  H -->|inicia, monitora e encerra| A[Absolem]
  H -->|instala, inicia e monitora| K[Kloud Games]
  K -->|streaming de jogos| M[Moonlight]
  A -->|voz e texto| G[Gemini API]
  H -->|diagnóstico e acesso remoto| Z[ZeroTier]
```

> O **Mark LVII** foi removido do ecossistema e não é mais distribuído. O **OpenOffice** e o **Modo Big Picture** também saíram; o histórico completo está no [`CHANGELOG.md`](CHANGELOG.md).

## Funcionalidades

### Ferramentas e dashboard

- Status de cada programa (rodando/parado), **PID**, logs ao vivo e ações individuais de iniciar/parar.
- Ações em lote para abrir ou fechar grupos de ferramentas.
- **Ícone real** extraído do `.exe` de cada programa.
- **Tabelas personalizadas**: até 20 grupos com nome (até 32 caracteres) e ícone próprio. Cada tabela aceita programas adicionados por caminho absoluto de `.exe`, com ícone lido do executável.
- Cards redesenhados com nome, categoria, status, descrição e tags.
- Botão **?** em cada card com o modal **Sobre a ferramenta**, incluindo dicas de uso e atalhos.
- Busca global e página de detalhes com pasta, comando, logs e opção de remover programas personalizados.

### Biblioteca de jogos

- Busca e importação automática de jogos instalados na **Steam**, **Epic Games** e **Minecraft Launcher**, além de qualquer `.exe` adicionado manualmente.
- Ícone extraído do executável e capa própria em PNG/JPG/WebP (até 8 MB, proporção 2:3).
- **Tempo de jogo** acumulado, total da semana e último acesso.
- **Favoritos**, **coleções** (até 8 por jogo) e filtros por origem, coleção e presença de executável.
- Busca sem acento e sem diferenciar maiúsculas, ordenação por nome, tempo de jogo ou recentes.
- **Continuar jogando** no dashboard com os jogos mais recentes.
- Inicia o jogo ou foca a janela se ele já estiver aberto; **encerra a árvore de processos** ao parar.
- Remoção em lote com confirmação destrutiva (os arquivos do jogo não são apagados).

### Chat (Go Live)

- Página **Chat** com o Go Live embutido em um `<webview>` de sessão própria (`persist:golive`).
- Microfone, câmera, compartilhamento de tela e tela cheia liberados **apenas** para a origem do site.
- Login pelo Discord concluído dentro do próprio Chat.
- A sessão, o login e a posição do site continuam intactos ao trocar de aba.
- Links externos — incluindo `target="_blank"` e `window.open` — abrem no navegador padrão; nenhum popup é criado dentro do Hub.
- Downloads são cancelados e o guest não recebe acesso ao `window.api`.

### Meu PC

- **Inicialização**: lista de programas que iniciam com o Windows, classificação de importância (crítico, recomendado, opcional, inútil) e remoção.
- **Vídeo e energia**:
  - alteração de resolução e escala de tela, com confirmação e reversão automática;
  - **desligamento programado** de 1 minuto a 24 horas, com contagem regressiva e cancelamento. O timer é do Windows (`shutdown.exe`) e continua valendo com o Hub fechado.
- **Atualizações**: lista de pacotes atualizáveis via `winget`, atualização individual e cache de 10 minutos para não consultar o winget a cada abertura da aba.
- **Limpeza**: remoção de arquivos temporários.
- **Memória**:
  - uso, total, disponível, cache/standby, commit e os 10 processos que mais consomem RAM;
  - **Liberar memória dos programas** (devolve working sets sem UAC, sem fechar nada);
  - **Otimização avançada** (limpa memória standby com um UAC explícito);
  - otimização automática opcional a cada 1–60 minutos, sem UAC, desligada por padrão e só enquanto o Hub está aberto.
- **Benchmark e teste de estresse de CPU**, com cargas separadas por processo e prioridade abaixo da normal para a interface continuar respondendo.
- **Monitor de hardware**: CPU/GPU, temperaturas, potência, tensão do núcleo (Vcore), ventoinhas e plataforma.
- **HUD sobreposto ao jogo** com métricas do sistema e **FPS do app em primeiro plano**, medido pelo PresentMon 2.6.0 embarcado.
- Os sensores elevados rodam em um agente protegido em `%ProgramData%`, com ACL restrita e SHA-256 conferido; a captura de FPS só funciona com o Hub aberto.

### Acesso remoto

- Diagnóstico de **ZeroTier** em **Configurações → Acesso remoto**: instalado, serviço on-line, endereço IPv4/IPv6 atribuído pela VPN e botão de copiar.
- Instalação via `winget` e abertura do app oficial apenas por ação explícita, com UAC.
- Abrir/fechar o serviço e a GUI do ZeroTier pelo Hub, com selo de estado.
- Verificação das portas TCP do Moonlight (`47984`, `47989`, `48010`) em localhost e no IP da VPN.
- Consulta do IP público **somente no clique**, para indicar IPv4 direta, NAT ou CGNAT.
- Tutorial de pareamento: o PIN exibido no Moonlight é digitado no painel do Kloud Games (`http://localhost:47990`).
- O Hub não guarda credenciais do ZeroTier; o `config.json` recebe apenas o último IP público consultado.

> **Por que ZeroTier e não Cloudflare Tunnel/ngrok?** Proxies HTTP/TCP não carregam o tráfego UDP do Moonlight (vídeo, áudio e controle vão por `47998`–`48002`). O túnel serve para o painel, não para jogar.

### Atualizações do Hub

- A cada abertura, o Hub consulta a release estável mais recente do GitHub e compara a tag `vX.Y.Z` com a versão instalada por **SemVer**.
- O banner **“Nova atualização disponível”** pode ser adiado (“Depois”) até a próxima sessão.
- O download tem progresso e cancelamento.
- O instalador só é executado quando a release publica o **digest SHA-256** do `.exe`; o hash é conferido novamente imediatamente antes de abrir.
- A assinatura Authenticode é verificada (`NotSigned` é aceito porque o projeto ainda não assina código; assinaturas quebradas ou ilegíveis são recusadas).
- Release sem `.exe` ou sem digest apenas oferece abrir a página da release.
- Depois de atualizar para uma versão mais nova, o Hub mostra **uma vez** o modal **Novidades** com a descrição da versão instalada, lida das releases do GitHub (a versão vista fica em `whatsNewSeenVersion`). Numa instalação nova o aviso é registrado em silêncio e uma falha de rede não consome a exibição.
- O botão **Novidades** na barra de título reabre as notas da release estável mais recente a qualquer momento, sem marcar a versão instalada como vista.
- Atualizar por cima preserva `%APPDATA%\kolnd-hub` (config, biblioteca, logs, ícones e capas).

### Bandeja, janela e primeira execução

- Fechar a janela (X, Alt+F4 ou close do sistema) **oculta para a bandeja**, sem diálogo e sem encerrar o app.
- O menu da bandeja oferece **Abrir Kolnd Hub** e **Sair**; o encerramento real encerra todos os processos gerenciados.
- **Ícones próprios nos tamanhos pequenos**: bandeja e barra de tarefas usam uma composição simplificada em 16, 24 e 32 px (o “K” do Hub e a cabeça do Absolem), enquanto a arte completa aparece a partir de 48 px — o detalhe não vira borrão no tamanho mínimo.
- Instância única: uma segunda execução restaura e foca a janela existente.
- Autostart opcional e configuração persistente.
- Na **primeira execução**, o Hub mostra uma tela de progresso e executa:
  1. verificação de Python e pip;
  2. instalação do Python via `winget`, se necessário;
  3. instalação do Kloud Games pelo MSI embutido (UAC, assistente visível; falha não bloqueia o Hub);
  4. implantação do Kloud Games e do Absolem;
  5. gravação do marcador `%APPDATA%\kolnd-hub\first-run-complete.flag`.

### Registro de uso e privacidade

- Registro **local e opcional** em JSONL, um arquivo por dia: `%APPDATA%\kolnd-hub\logs\usage-AAAA-MM-DD.jsonl`.
- Eventos fechados: início/fim de sessão, visualização de página, abrir/parar programa, abrir jogo e exportar/importar configuração.
- Nunca registra linha de comando, caminho de executável, IP, URL, token ou título de janela.
- Retenção configurável em **7, 30 ou 90 dias** (padrão 30) e limite de 2 MB por arquivo.
- Visualização, filtros, exportação em JSON/CSV e limpeza em **Configurações → Registro de uso**.
- O diagnóstico exportado é copiado para a área de transferência; nada é enviado para servidores.

### Desinstalação e dados

Em **Configurações → Zona de perigo** existem dois fluxos, ambos com confirmação digitada:

- **Desinstalar Kloud Games** — remove o programa, o serviço `KLOUD_GAMESsvc`, as regras de firewall, o `PATH`, os atalhos e as pastas de configuração (`config\`, `%LOCALAPPDATA%\LizardByte\KLOUD_GAMES` e `%ProgramData%\KLOUD_GAMES`).
- **Desinstalar Kolnd Hub** — desinstala o Kloud Games primeiro (se existir), pergunta se deve manter ou apagar seus dados e então abre o desinstalador NSIS oficial.

Por padrão:

- **Preservado**: `%APPDATA%\kolnd-hub` inteiro (`config.json`, flag de first-run, logs, `kloud-games.paths.json`, `game-icons\`, `game-covers\`) e `%APPDATA%\absolem` (config, memória, chave cifrada e logs).
- **Removido**: o diretório de instalação inteiro, incluindo `resources\programs\Absolem\`.

A opção **“Apagar também meus dados e configurações”** é irreversível e apaga os dois diretórios de dados. O botão **“Fazer backup dos meus dados”** copia apenas `%APPDATA%\kolnd-hub` para `Documentos\KolndHub-Backup-AAAAMMDD-HHmmss`; as configurações do Absolem não entram nesse backup.

## Arquitetura

### Stack

| Camada             | Tecnologias                                                                      |
| ------------------ | -------------------------------------------------------------------------------- |
| Shell desktop      | Electron 28 + electron-vite 2 + electron-builder (NSIS)                          |
| Interface          | React 18 + TypeScript 5 (strict) + Tailwind CSS 3 + Framer Motion + lucide-react |
| Processo principal | Node.js/Electron, `electron-store` 8, `tree-kill`                                |
| Sensores e FPS     | PawnIO + CIM/WMI + NVML + PresentMon 2.6.0                                       |
| Qualidade          | Vitest, Playwright, ESLint 10 (flat config), Prettier, CodeQL                    |
| Kloud Games        | C++ / CMake / MSYS2 UCRT64 / WiX / Moonlight protocol                            |

### Processos e IPC

```text
┌─────────────────────────────── Windows ───────────────────────────────┐
│                                                                       │
│  Renderer (React)                                                     │
│    window.api.*                                                       │
│         │  contextBridge                                              │
│         ▼                                                             │
│  Preload (sandbox, contextIsolation, nodeIntegration: false)          │
│         │  ipcRenderer.invoke / eventos                               │
│         ▼                                                             │
│  Main (Node/Electron)                                                 │
│    janela · bandeja · processManager · store · first-run · IPC        │
│    updater · desinstalação · sensores · jogos · Kloud Games           │
│                                                                       │
│  Disco: %APPDATA%\kolnd-hub\  (config.json, logs, ícones, capas)       │
│         %APPDATA%\absolem\    (dados do assistente)                   │
└───────────────────────────────────────────────────────────────────────┘
```

- O renderer **nunca** acessa Node, `require` ou `ipcRenderer`: só existe a superfície tipada `window.api`.
- Todos os canais IPC validam tipo, tamanho, formato e whitelists antes de usar qualquer argumento. O renderer também trata o que vem do main como não confiável.
- Canais são registrados por módulos (`registerConfigIpc`, `registerGamesIpc`, `registerUpdatesIpc`, `registerUninstallIpc`, etc.).
- O main mantém **um único agendador de consultas de processos** (`processWatch`), com cache e um timer no menor intervalo ativo, evitando `powershell.exe` periódico descontrolado.
- A listagem de processos usa um `powershell.exe` persistente por sessão e é assíncrona, para não bloquear o event loop.

### Configuração persistente

- Electron-store em `%APPDATA%\kolnd-hub\config.json`, com **schema ajv** e **migrações versionadas**.
- Migração mais recente: **`1.15.0`** (garante a chave `whatsNewSeenVersion`, que marca as novidades já exibidas); a `1.14.0` removeu as chaves do antigo Modo Big Picture.
- Toda leitura passa por normalizadores; config corrompida não derruba o app.
- Se o store falhar, o renderer cai para `localStorage` e o app continua funcionando.
- Configurações antigas em `localStorage` são migradas automaticamente na primeira abertura.

### Modelo de segurança

- `sandbox: true`, `contextIsolation: true` e `nodeIntegration: false` em todas as janelas.
- CSP restritiva no renderer, bloqueio de `will-navigate` e `window.open` negado por padrão.
- `<webview>` do Chat validado por allowlist, com preload removido e permissões de mídia restritas à origem do site.
- Crash reporter **local** (`uploadToServer: false`), minidumps em `%APPDATA%\kolnd-hub\Crashpad`.
- Logger com rotação de 5 MB, nível `info` e **redação automática** de comandos e segredos.
- Artefatos elevados ficam em `%ProgramData%` com ACL explícita e SHA-256 conferido antes de executar.
- A chave do Gemini do Absolem é cifrada com `safeStorage` (DPAPI) em `%APPDATA%\absolem\secrets.bin`, nunca em texto plano.
- `.env*`, chaves, certificados e bancos de dados de usuário estão no `.gitignore` e são verificados por `scripts/check-secrets.mjs` no CI.

## Estrutura do repositório

```text
kolnd-hub/                      # raiz do monorepo
├── .github/workflows/          # CI, CodeQL, release, build do Kloud Games, PR Dev→main
├── Absolem/                    # assistente de IA (Electron + React + SQLite)
├── docs/                       # arquitetura, release, checklists, performance, a11y
├── gerente/                    # planejamento e tarefas internas do projeto
├── kloud-games/                # fork do Sunshine (C++/CMake) — streaming via Moonlight
├── kolnd-hub/                  # aplicativo principal
│   ├── resources/              # ícones, fontes, PresentMon, PawnIO e programas embutidos
│   ├── scripts/                # builds, hashes, ícones e patches
│   ├── src/main/               # processo principal (Node/Electron)
│   ├── src/preload/            # bridge segura para o renderer
│   ├── src/renderer/           # interface React
│   ├── src/shared/             # contratos e lógica compartilhada
│   └── tests/e2e/              # Playwright no Electron real
├── scripts/                    # run-all-tests.ps1 e check-secrets.mjs
├── build-installer.bat         # build completo em um comando
├── CHANGELOG.md                # histórico de mudanças (Keep a Changelog + SemVer)
└── README.md
```

O Kloud Games usa **11 submódulos** (moonlight-common-c, libvirtualhid, nvapi, tray, build-deps etc.), declarados no `.gitmodules`. Clone com `--recurse-submodules` ou rode `git submodule update --init --recursive` depois.

## Instalação para o usuário final

1. Baixe o **`Kolnd Hub Setup <versão>.exe`** na página de [releases](https://github.com/Gui-Kol/kolnd-hub/releases).
2. Execute o instalador. A instalação é **por usuário** (`%LOCALAPPDATA%\Programs\Kolnd Hub`) e não exige administrador.
3. Na primeira execução, o Hub pode solicitar **UAC** para instalar o Kloud Games (serviço + firewall). O Python é instalado via `winget` somente se estiver faltando.
4. Depois da primeira execução, o app abre direto no dashboard.

> O projeto ainda **não assina código**. Por isso, o SmartScreen/Defender pode alertar sobre o `.exe`; releases publicam `SHA256SUMS.txt` para conferência manual:
>
> ```powershell
> Get-FileHash -Algorithm SHA256 "Kolnd Hub Setup <versao>.exe"
> ```
>
> Compare o hash com a linha correspondente no `SHA256SUMS.txt` anexado à release.

**Requisitos:** Windows 10/11 x64, conexão com a internet para atualizações e recursos opcionais (Gemini, winget, ZeroTier).

## Desenvolvimento

### Pré-requisitos

| Ferramenta       | Versão         | Necessário para                                               |
| ---------------- | -------------- | ------------------------------------------------------------- |
| Windows          | 10/11 x64      | Tudo (o Hub usa `tree-kill`/`taskkill` e recursos do Windows) |
| Node.js          | 22 LTS         | Hub e Absolem                                                 |
| npm              | 10+            | Dependências e scripts                                        |
| Git              | recente        | Clone e submódulos                                            |
| MSYS2 (UCRT64)   | em `C:\msys64` | Compilar o Kloud Games                                        |
| .NET SDK 8       | —              | WiX/cpack do instalador do Kloud Games                        |
| Python 3.14 + uv | —              | Tooling Python do Kloud Games (opcional)                      |

O `.npmrc` usa `engine-strict=true`: versões antigas de Node falham cedo, com erro claro.
Node 22 + npm 10+ são requisitos de **build/desenvolvimento**. Os apps empacotados rodam no
**Node embutido do Electron 28** (Node 18.x), não no Node do sistema.

### Primeiros passos

```powershell
# 1. Clone com os submódulos do Kloud Games
git clone --recurse-submodules https://github.com/Gui-Kol/kolnd-hub.git
cd kolnd-hub

# 2. Hub em modo desenvolvimento (HMR)
cd kolnd-hub
npm ci
npm run dev
```

Se o clone foi feito sem submódulos:

```powershell
git submodule update --init --recursive
```

Para desenvolver o Absolem isoladamente:

```powershell
cd Absolem
npm ci
npm run dev
```

Em produção, o Absolem é embutido no Hub em `resources/programs/Absolem`; o script `kolnd-hub/scripts/build-absolem.ps1` gera esse bundle (use `-SkipBuild` para reaproveitar `Absolem/dist/win-unpacked`).

A matriz de scripts do Absolem (`verify`, `test:coverage`, `test:e2e`, `test:bundle`, ...) está em [`Absolem/README.md`](Absolem/README.md#comandos-desenvolvimento-e-build). No CI, `.github/workflows/verify.yml` roda `verify` + `test:coverage` em push/PR para `Dev`/`main`, e `.github/workflows/e2e.yml` roda `test:e2e` no nightly (06:00 UTC) e sob demanda.

### Scripts do Hub

Execute em `kolnd-hub/`:

| Comando                 | O que faz                                    |
| ----------------------- | -------------------------------------------- |
| `npm run dev`           | Abre o app em modo desenvolvimento com HMR   |
| `npm run build`         | Gera os bundles em `out/`                    |
| `npm run package`       | Gera bundles + instalador NSIS em `dist/`    |
| `npm run typecheck`     | `tsc --noEmit` nos projetos main e renderer  |
| `npm test`              | Testes unitários (Vitest)                    |
| `npm run test:coverage` | Testes + cobertura V8 em `coverage/`         |
| `npm run test:e2e`      | Build + Playwright no Electron real          |
| `npm run lint`          | ESLint (flat config)                         |
| `npm run format`        | Prettier `--write`                           |
| `npm run format:check`  | Prettier em modo verificação                 |
| `npm run verify`        | typecheck → lint → format:check → testes     |
| `npm run verify:build`  | `verify` + `build` (gate antes de empacotar) |

> **Gate de commit:** rode `npm run verify` antes de qualquer commit e `npm run verify:build` se mexeu em build, empacotamento ou dependências.

### Testes de todo o monorepo

O script `scripts/run-all-tests.ps1` executa, em sequência:

1. testes unitários do Hub;
2. e2e do Hub (Playwright/Electron);
3. testes web do Kloud Games (Vitest + cobertura);
4. testes Pester do Kloud Games (se houver Pester 5+);
5. binário C++ `test_KLOUD_GAMES.exe` do build existente (não recompila).

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-all-tests.ps1

# Variações
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-all-tests.ps1 -SkipE2e
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-all-tests.ps1 -SkipKloudGames
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-all-tests.ps1 -SkipKloudNative
```

Logs em `%TEMP%\kolnd-hub-testes`. Requer `node_modules` em `kolnd-hub/` e `kloud-games/`; para o binário C++, `MSYS2` em `C:\msys64`.

### Build do instalador

Na raiz do repositório:

```bat
build-installer.bat
```

O script:

1. garante Node.js no `PATH` e instala pré-requisitos via `winget` (Git, MSYS2 e .NET SDK 8);
2. compila o Kloud Games, gera o MSI com WiX/cpack e copia para `kolnd-hub/resources/programs/kloud-games/`;
3. empacota o Hub e gera `kolnd-hub/dist/Kolnd Hub Setup <versão>.exe`;
4. gera `kolnd-hub/dist/SHA256SUMS.txt` (best-effort).

Se o Kloud Games já estiver compilado:

```powershell
cd kolnd-hub
npm install
npm run package
```

Build completo com Absolem e Kloud Games:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-all.ps1
# Opções: -SkipKloudGames, -SkipAbsolem, -SkipPackage
```

Verificações úteis:

```powershell
# Confere o payload real do instalador
powershell -NoProfile -File scripts\verify-release.ps1

# Regera o SHA256SUMS.txt
powershell -NoProfile -File scripts\gen-sha256sums.ps1
```

O processo oficial de release — bump de versão, teste em máquina limpa, build, verificação da desinstalação e publicação com checksum — está em [`docs/RELEASE.md`](docs/RELEASE.md).

## Qualidade e CI

| Workflow                                                           | Gatilho                             | O que faz                                                                                                         |
| ------------------------------------------------------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [`ci.yml`](.github/workflows/ci.yml)                               | push em `main`/`master`/`Dev` e PRs | secret guard, `npm ci`, typecheck, lint, format, testes, cobertura informativa, build e empacotamento NSIS        |
| [`codeql.yml`](.github/workflows/codeql.yml)                       | push, PR e semanal                  | análise estática JavaScript/TypeScript                                                                            |
| [`dev-to-main-pr.yml`](.github/workflows/dev-to-main-pr.yml)       | push em `Dev`                       | mantém um único PR automático de `Dev` para `main`                                                                |
| [`release.yml`](.github/workflows/release.yml)                     | manual (`workflow_dispatch`)        | build de release com versão e confirmação explícitas; sobe artefato com retenção de 30 dias, sem publicar release |
| [`build-kloud-games.yml`](.github/workflows/build-kloud-games.yml) | manual e semanal                    | compila o MSI do Kloud Games (~30–60 min) e publica o artefato                                                    |
| [`kloud-games.yml`](.github/workflows/kloud-games.yml)             | manual e semanal                    | verificação barata da árvore do fork, submódulo obrigatório e patch                                               |

- **Vitest**: testes co-localizados (`src/**/*.test.ts(x)`), com cobertura V8 e limites por área (`main`, `shared`, `preload`, `renderer/lib`, `renderer/hooks`).
- **Playwright**: smoke no Electron real, com `userData` temporário e stubs de `winget`/`msiexec` para garantir que nenhum instalador seja chamado.
- **ESLint 10 + Prettier** e `eslint-plugin-jsx-a11y` no renderer.
- **CodeQL** na aba Security do GitHub.
- **Secret guard** (`scripts/check-secrets.mjs`) barra caminhos proibidos e padrões de chave Google/PEM em arquivos rastreados.

## Segurança e privacidade

- **Sem telemetria, analytics ou upload automático.** Crash reports, logs, diagnóstico e registro de uso são estritamente locais.
- **Segredos fora do instalador**: o filtro de `extraResources` exclui dados de usuário dos programas embutidos.
- **Chave do Gemini** cifrada por DPAPI e fora do repositório; nunca entra em `config.json` ou nos logs.
- **IPC valida tudo** e o renderer não confia no formato dos dados recebidos.
- **Navegação restrita** por allowlist de URLs e esquemas; o Chat não expõe `window.api`.
- **Elevação controlada**: sensores, captura de FPS e desinstalações usam UAC explícito e artefatos protegidos por ACL + SHA-256.
- **Sem assinatura de código ainda**: releases publicam SHA-256, mas o SmartScreen pode alertar. Assinar é uma pendência conhecida.
- **Se uma chave vazar**, revogue e rotacione imediatamente no Google AI Studio. O guard impede novas inclusões, mas não reescreve o histórico do git.

## Status do projeto

- Desenvolvimento ativo na branch **`Dev`**; a **`main`** é mantida estável e recebe mudanças por PR.
- Versão atual do app: **1.3.2** (fonte única: `kolnd-hub/package.json`).
- O `CHANGELOG.md` segue Keep a Changelog + SemVer e é a base das release notes.
- Itens ainda pendentes de validação real:
  - execução do checklist de primeira execução em VM/máquina limpa;
  - fluxo completo de desinstalação em VM com snapshot;
  - assinatura de código dos binários.
- O MSI real do Kloud Games não é versionado no git; o CI valida o pipeline de empacotamento e o workflow dedicado gera o MSI sob demanda.

## Documentação

| Documento                                                                             | Conteúdo                                                                 |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`CHANGELOG.md`](CHANGELOG.md)                                                        | Histórico de mudanças por versão                                         |
| [`docs/architecture.md`](docs/architecture.md)                                        | Arquitetura técnica do Hub: processos, IPC, store, first-run e segurança |
| [`docs/RELEASE.md`](docs/RELEASE.md)                                                  | Guia e checklist de release                                              |
| [`docs/FIRST-RUN-CHECKLIST.md`](docs/FIRST-RUN-CHECKLIST.md)                          | Validação da primeira execução em máquina limpa                          |
| [`docs/perf.md`](docs/perf.md) · [`docs/bundle-baseline.md`](docs/bundle-baseline.md) | Performance e baseline do bundle                                         |
| [`docs/patches.md`](docs/patches.md)                                                  | Patches aplicados ao Kloud Games                                         |
| [`docs/a11y-contrast-audit.md`](docs/a11y-contrast-audit.md)                          | Auditoria de contraste e acessibilidade                                  |
| [`kolnd-hub/README.md`](kolnd-hub/README.md)                                          | Comandos, qualidade/CI, primeira execução e solução de problemas do Hub  |
| [`kolnd-hub/AGENTS.md`](kolnd-hub/AGENTS.md)                                          | Regras operacionais para agentes e contribuidores                        |
| [`Absolem/README.md`](Absolem/README.md) · [`Absolem/docs/`](Absolem/docs)            | Assistente, voz, memória, permissões, custo e segurança                  |
| [`kloud-games/docs/`](kloud-games/docs)                                               | Build, configuração, troubleshooting e API do fork                       |

## Licença

| Componente     | Licença                                |
| -------------- | -------------------------------------- |
| `kolnd-hub/`   | MIT                                    |
| `Absolem/`     | MIT (ver `Absolem/LICENSE`)            |
| `kloud-games/` | GPL-3.0 (fork do Sunshine, LizardByte) |

Binários de terceiros embarcados mantêm suas licenças originais, incluindo **PresentMon 2.6.0** (MIT, ver `kolnd-hub/resources/fps/COPYING`) e **PawnIO** (ver `kolnd-hub/resources/pawnio/COPYING`).

## Créditos

- **Sunshine / LizardByte** — base do Kloud Games e diversas bibliotecas de terceiros.
- **Moonlight** — protocolo e cliente de streaming.
- **PresentMon** — medição de FPS e frametime.
- **PawnIO** — leitura de sensores de hardware.
- **ZeroTier** — acesso remoto sem abrir portas no roteador.
- **Gemini API / Google AI Studio** — voz e texto do Absolem.
- Artes e identidade visual do ecossistema Kolnd.

---

<p align="center">
  Feito com <strong>Electron</strong>, <strong>React</strong> e <strong>TypeScript</strong> para Windows.<br />
  Dúvidas, bugs e sugestões: <a href="https://github.com/Gui-Kol/kolnd-hub/issues">abra uma issue</a>.
</p>
