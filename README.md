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
  - [Chat (Go Live + WhatsApp Web)](#chat-go-live--whatsapp-web)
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
- **Checklist pré-jogo** no dashboard: confere taxa de atualização do monitor, plano de energia, Game Mode, agendamento de GPU (HAGS), idade do driver de vídeo, espaço no disco do jogo escolhido e reinício pendente. É **somente leitura** — o Hub não altera nada; quando existe tela nativa, o botão apenas abre as Configurações do Windows. VRR/G-Sync aparece como desconhecido nesta versão.
- **Prontidão para streaming (Kloud Games)** no card do Kloud em Ferramentas: um modal **somente leitura** confere o serviço `KLOUD_GAMESsvc` (por código), o processo `KLOUD_GAMES.exe`, as portas TCP 47984/47989/48010 em `127.0.0.1`, resolução/refresh do monitor primário, espaço no disco do sistema e temperatura de CPU/GPU. A rede é medida até o **gateway local** ou um **IPv4 manual** (o IP fica só no modal: não é salvo, logado nem enviado) e o encoder é **inferido** pelo fabricante da GPU (NVENC/AMF/QSV), com geração/capacidade **A CONFIRMAR**. UDP 47998–48002 é sempre declarado **não verificável** — o Hub nunca exibe “UDP ok” — e a tabela de bitrate é só referência. Nada é alterado: sem firewall, serviço, resolução, UAC ou persistência.

### Biblioteca de jogos

- Busca e importação automática de jogos instalados na **Steam**, **Epic Games** e **Minecraft Launcher**, além de qualquer `.exe` adicionado manualmente.
- Ícone extraído do executável e capa própria em PNG/JPG/WebP (até 8 MB, proporção 2:3).
- **Tempo de jogo** acumulado, total da semana e último acesso.
- **Favoritos**, **coleções** (até 8 por jogo) e filtros por origem, coleção e presença de executável.
- Busca sem acento e sem diferenciar maiúsculas, ordenação por nome, tempo de jogo ou recentes.
- **Continuar jogando** no dashboard com os jogos mais recentes.
- Inicia o jogo ou foca a janela se ele já estiver aberto; **encerra a árvore de processos** ao parar.
- Remoção em lote com confirmação destrutiva (os arquivos do jogo não são apagados).
- **I CAN RUN?**: o botão **I CAN RUN?** abre um modal para digitar o nome de um jogo e ver se o PC roda, em qual preset (não roda / mínimo 720p baixo / recomendado 1080p alto / ultra 1440p-4K alto), a comparação requisitos × hardware (CPU, GPU, VRAM, RAM e armazenamento) e o gargalo provável. A avaliação usa os **núcleos reais** da CPU (não depende de já ter rodado benchmark) e, quando o modelo é desconhecido, usa o **último benchmark** (CPU single/multi e nota da GPU) apenas como inferência, com nível de confiança e a data do benchmark exibidos. A base é local, versionada e aproximada (~22 jogos populares): nada é consultado na internet e o nome digitado não é enviado nem persistido. Hardware não identificado aparece como **não verificado** em vez de virar palpite e nunca rebaixa sozinho para “não roda”.

### Big Picture

- Modo **tela cheia** para jogar, aberto pelo botão da topbar, pelo mega menu **Mais** ou pelo card em Configurações. A janela principal é usada como está — o Chat, se aberto, continua montado atrás do overlay com login e sala preservados.
- **Carrossel da Biblioteca** com um jogo em foco por vez (ícone em foco 10% maior), transição cinematográfica de entrada/saída e estado vazio amigável (com dica para adicionar jogos). A entrada captura a janela uma vez e **reconstrói a tela do Big Picture** em tela cheia com **32.400 partículas em 1080p** (célula 8 px, teto de 48.000; 1080p = 240×135; ~10,5k no tier `low`, célula 14 px/teto 14.000) em WebGL2: foco (140 ms), desintegração (680 ms), vórtice (660 ms) e selo/crossfade (220 ms), terminando na própria composição do BP — sem moldura nem miniatura. A **saída** faz o caminho inverso em **~1,1 s**: a composição do BP se desintegra e remonta a captura da tela do app (`direction: exit`), sem fade para o BP. O guard de FPS rebaixa para `low` abaixo de 48 fps e faz um fade de 250 ms abaixo de 30 fps (ou sem WebGL/alvo), sem passar do tempo; captura falhando usa a coreografia anterior (1,18 s na entrada e 500 ms na saída). A captura é feita uma vez no main com orçamento de 220 ms, JPEG 92 e teto de 4 MB, e o App a mantém até a saída terminar. O áudio sintetizado tem riser + shimmer + impacto na entrada (ganho somado ≤ 0,35) e whoosh reverso + fechamento na saída (≤ 0,30), respeita o botão **Sons**, e `prefers-reduced-motion` mantém um fade de 150 ms nas duas direções, com só o impacto a 40%.
- Navegação por **D-pad/analógico/teclado/setas/roda do mouse**; **A/Enter** joga, **B** sai e **Esc/Menu/Start** abrem o **menu de opções** (Continuar, HUD, Configurações do Big Picture, Definir/Remover capa/banner, Sair do Big Picture, **Desligar o PC** e **Fechar o Kolnd Hub** — as duas últimas com confirmação dentro do menu).
- No menu, as setas **↑/↓/←/→** e as teclas **A/D** movem o item ativo; **Esc/B** voltam um nível.
- **Fundo com banner**: a capa do jogo em foco aparece com blur leve; sem capa e sem banner online, o ícone desfocado de sempre. O banner é a mesma capa da Biblioteca, trocada pelo próprio menu, e o fundo atualiza na hora. Sem capa escolhida, jogos com `steamAppId` usam a arte horizontal da Steam por appid.
- Nada no overlay pode ser arrastado nem selecionado (sem "fantasma" de imagem ao clicar e arrastar).
- **Escolha do monitor** e captura do **atalho de HUD** (padrão R3, tecla `H` sem controle) em **Configurações → Big Picture** ou no submenu interno **Configurações do Big Picture** do menu (mesmo no modo, por gamepad/teclado); os efeitos sonoros podem ser desligados.
- **Atalhos globais** de HUD, abrir Big Picture e alternar modo foco em **Configurações → Atalhos e modo foco**, com gravação, conflito detectado e opção **Desativar**.
- **Aplicação padrão do Kloud Games**: o `apps.json` que o Kloud distribui agora abre o **Kolnd Hub em Big Picture** como primeira opção (seguida de Desktop e Steam Big Picture, mantida para Steam Deck/Link). O Hub grava `config\hub-path.txt` com o caminho real do seu executável na mesma elevação que abre o Kloud — um único UAC — e o Kloud resolve o token `{{KOLND_HUB}}` por esse arquivo (fallback para `Program Files`), sem caminho fixo. Atualizações só trocam o `apps.json` quando ele ainda é o padrão antigo; configuração editada é preservada. A linha de comando `Kolnd Hub.exe --bigpicture` abre direto no modo, e uma segunda instância com a flag entra no Big Picture da janela já aberta.
- **Modo foco** silencia as notificações do próprio Hub, oculta badge de não lidas/toasts e reduz animações decorativas; a auto-saída no fim do jogo espera 10 s e cancela se outro jogo aparecer. O Focus Assist do Windows **não** é alterado nesta versão.
- Ao sair, a janela volta ao tamanho, posição e estado anteriores. Controles fora do mapeamento **standard** da Gamepad API podem não responder.

### Chat (Go Live + WhatsApp Web)

> Documento central — arquitetura do guest, permissões, matriz E2E × manual,
> limitações conhecidas e checklist de validação: [`docs/chat.md`](docs/chat.md).

- Página **Chat** com o Go Live embutido em um `<webview>` de sessão própria (`persist:golive`).
- Microfone, câmera, compartilhamento de tela, tela cheia e **notificações** liberados **apenas** para a origem exata do site (`https://golive.nemtudo.me`). Login/OAuth (`apigolive.nemtudo.me`, `discord.com`) e qualquer outro host são negados e logados; o usuário ainda pode negar notificações no próprio Go Live. O Hub não replica notificações, não toca som próprio e nunca registra o título/conteúdo delas.
- **Notificações nativas** do Go Live usam o suporte do Chromium/Windows no próprio guest. O Hub não intercepta o clique: se o Windows não trouxer a janela para frente, use a barra de tarefas ou Alt+Tab.
- Login pelo Discord concluído dentro do próprio Chat.
- A sessão, o login e a posição do site continuam intactos ao trocar de aba. A página inativa fica com opacidade ~0, `pointer-events: none` e `inert` (sem `visibility: hidden`): o site continua vendo o guest visível, com áudio, Page Visibility e timers ativos. Com o Hub oculto na bandeja ou minimizado, o guest usa `backgroundThrottling: false` e a chamada não é estrangulada.
- **WhatsApp Web** no menu **Mais opções**: liga um segundo guest oficial (`https://web.whatsapp.com`) em partição **separada** (`persist:whatsapp`, sem compartilhar cookies com `persist:golive`). Depois da primeira ativação aparece a barra de abas **Go Live | WhatsApp**; as duas `<webview>` ficam montadas e vivas, e trocar de aba não recarrega nem perde login. O WhatsApp é **lazy** (nada carrega enquanto desativado) e desligá-lo remove só o guest dele.
- **Não lidas do WhatsApp**: o main lê apenas o **contador do título** (`(N) WhatsApp`) e emite `{ count, hasUnread, increased, focused }`. O badge fica **na aba** (`N`, `9+` ou ponto); o primeiro título é baseline e o som curto só toca quando o contador **aumenta**, respeitando **Som de notificação** e **Silenciar WhatsApp** e sem tocar com a aba visível e o guest focado. O contador do WhatsApp não entra no badge do Go Live, e o Hub não cria notificação nativa própria (o site já notifica).
- Permissões do WhatsApp: **só** `https://web.whatsapp.com`, com `media`, `fullscreen`, `clipboard-sanitized-write` e `notifications` (sem captura de tela). Navegação interna só no host do WhatsApp; links externos abrem no navegador padrão e nenhum popup cria janela. Downloads aceitam `blob:` apenas da origem exata do WhatsApp, com confirmação e teto de **200 MB**; o nome do arquivo não é logado.
- Custo medido no guest ocioso por 30 s com a aba inativa: ~0% de CPU e ~155 MB RSS, praticamente igual à técnica anterior de `visibility: hidden` (156,7 MB → 154,7 MB, dentro da variação de GC); o custo real aparece só quando há vídeo/tela sendo transmitidos, que é o comportamento desejado.
- Links internos do site e do login/OAuth — incluindo `target="_blank"` e `window.open` — navegam o próprio Chat; links externos abrem no navegador padrão e esquemas perigosos são bloqueados. Nenhum popup é criado dentro do Hub.
- **Bloqueador de anúncios** no menu **Mais opções**: bloqueia domínios de anúncio/rastreamento **só na sessão do Chat** (lista curada embutida), com allowlist para Go Live, Discord, OAuth e captcha. O contador fica apenas em memória; o toggle persiste (padrão ligado) e nunca bloqueia a página principal ou o websocket.
- Falhas de carregamento (offline, DNS, timeout, recusa, certificado e bloqueio) mostram uma tela de erro em pt-BR com **Tentar novamente** e **Abrir no navegador**, em vez do overlay de “Carregando…” eterno.
- Timeout de 45 s por navegação e no máximo **2 recargas automáticas** (1,5 s de intervalo) em falhas repetíveis; o contador zera quando a página carrega, então não existe loop de recarga.
- Sem rede, uma faixa `role="status"` avisa que o Chat está offline sem cobrir a página; ao voltar a conexão, um carregamento preso é retomado uma única vez.
- Se o guest travar ou o processo da página cair, o Chat avisa e oferece **Reiniciar Chat**, que recria o `<webview>` na mesma sessão (`persist:golive`) — não é só um `reload()`. O main registra o motivo/código do crash no log, sem conteúdo da página.
- Logs de navegação mostram só origem (esquema + host) e caminho, sem convite/token (query e hash); título, nome de janela e conteúdo nunca são logados.
- Vídeo/chamada em **tela cheia HTML** ocupa a janela inteira: o cabeçalho e as faixas do Hub somem e o guest preenche 100% da viewport. A saída é pelo **Esc** (tratado no main quando o foco está no guest), pelo controle nativo do próprio site ou por `document.exitFullscreen()`; ao sair, o layout/`fullBleed` do Hub e o scroll do guest são restaurados. O estado não é persistido. O Electron já entra/sai do **fullscreen nativo** da janela sozinho no ciclo do guest e devolve a janela ao estado anterior (maximizado/bounds): o **main acompanha o ciclo** para forçar o repaint do frame na saída e só desligar o fullscreen (fallback de 1 s, uma única vez) se a janela tiver ficado presa, e o renderer **não chama mais a API de fullscreen da janela** nesse fluxo — a chamada duplicada deixava os cliques ~40 px acima do elemento após sair da tela cheia. Como o Electron 28 desenha a superfície do `<webview>` em fullscreen acima do HTML do Hub, não existe botão flutuante do Hub sobre o vídeo — o controle visível de saída é o do site.
- **Recarregar**, **Início**, **Voltar** e **Avançar** pedem confirmação antes de derrubar uma sala: o Hub considera sala os caminhos `/rooms/<id>`, `/room/<id>`, `/watch/<id>`, `/stream/<id>` e `/cam/<id>` e também áudio ativo no guest (`isCurrentlyAudible`). O diálogo em pt-BR tem **Cancelar** como foco inicial, fecha com Esc e devolve o foco ao botão de origem; **Cancelar** não altera URL/estado e a ação só roda ao confirmar. O checkbox **Não perguntar nesta sessão** fica só em memória (não vai para o store) e some ao fechar o Hub. A heurística não bloqueia a navegação do próprio site e pode não detectar uma sala muda/silenciosa.
- O cabeçalho do Chat tem **Voltar/Avançar** sincronizados com o histórico do site (inclusive navegação SPA), **zoom** de 50% a 200% em passos de 10% (o percentual também reseta para 100%), **mudo** de todo o áudio do guest (não é o microfone do site) e **Copiar link da sala**. Zoom, mudo e título são só de sessão (não vão para o store). O link é copiado pelo main (`clipboard:write`, string de até 8 KB) e o log registra só o tamanho, nunca a URL/convite. O título do site (`page-title-updated`) aparece no subtítulo sem o sufixo `| Go Live`, limitado a 80 caracteres, com fallback **Grupos e salas do Go Live**. Em 900 px os primários ficam só com ícone + `aria-label`; em 1280 px mostram texto, sem overflow horizontal; em tela cheia o cabeçalho continua oculto.
- Clique direito no Chat abre um menu de contexto nativo em pt-BR: **Copiar**, **Colar** e **Selecionar tudo** conforme o contexto; **Copiar link** (feito no main, limite de 4 KB) e, só para link externo, **Abrir link no navegador**. Link do site/login nunca é aberto no navegador externo e não existe download, execução nem “abrir no sistema”; o menu não executa JavaScript vindo da página.
- Ortografia em **pt-BR** é aplicada à sessão do Chat quando o dicionário já vem com o Electron (nada é baixado em runtime). Palavras erradas mostram sugestões no menu e **Adicionar ao dicionário**; se o idioma não estiver disponível, o padrão é mantido e o main registra um aviso.
- **Inspecionar elemento** só aparece em build não empacotado com `KOLND_HUB_LOG_LEVEL=debug`; no app instalado, não existe.
- **Compartilhar tela** abre um seletor próprio em pt-BR com as seções **Telas** e **Janelas** (miniaturas 320×180, nomes e até 50 fontes), seleção única e foco inicial na primeira tela. Nada é capturado antes de **Compartilhar**; **Cancelar**/Esc responde `sourceId: null` e nega a captura (`callback({})`).
- O checkbox **Compartilhar áudio do sistema** (loopback) vem ligado por padrão no Windows e fica oculto nas demais plataformas; se o loopback falhar, a captura continua sem áudio. Um pedido sem resposta do seletor expira em **30 s**, para o site não ficar esperando indefinidamente.
- A lista de fontes é montada no main com `desktopCapturer` (`screen` + `window`), normalizada e limitada no próprio pedido; o renderer devolve só o id escolhido e o main revalida contra a lista atual. Nomes/títulos de janela não vão para o log — só a contagem por tipo.
- Validação manual (não substituível por E2E): compartilhar a tela primária, um monitor secundário e uma janela, com e sem áudio do sistema; cancelar; testar em DPI 100% e 150%, com dois monitores se possível. O E2E cobre o seletor com fontes reais, o cancelamento e a escolha com captura iniciada, mas não prova o áudio do sistema.
- Logs de links copiados/abertos mostram só origem e caminho, sem query/hash.
- O item **Chat** da topbar e do mega menu mostra **não lidas** a partir do título do site (`(N) …`, `[N] …`, `•`/`*` no início, “N mensagens” ou “nova mensagem”). Sem número, aparece um ponto; acima de 9, `9+`. Abrir o Chat limpa o indicador, com o Chat ativo ele nunca aparece e um título comum como `Grupos | Go Live` não conta como não lida. O estado é só da sessão (não vai para o store) e o título completo do site nunca é repassado ao Hub nem logado.
- **Downloads** do Chat só são salvos com confirmação explícita por arquivo: o main pausa o item, valida o esquema (só `http`/`https`; `blob:`, `data:` e `file:` cancelam), o nome (sem diretório, caracteres inválidos ou nomes reservados do Windows) e o tamanho (até **200 MB**), e pergunta **“O Chat quer salvar este arquivo. Confiar?”** antes de abrir o diálogo **Salvar…** do sistema. Cancelar não grava nada; o destino é sempre o caminho escolhido pelo usuário (nunca Downloads automático) e ao concluir aparece **“Arquivo salvo”** — o Hub não abre o arquivo. Nome sanitizado e tamanho podem ir para o log; URL e caminho completo nunca. O guest não recebe acesso ao `window.api`.
- **Última sala**: ao fechar e reabrir o Hub, o Chat volta para a última sala usada. Só o **pathname** é salvo no `config.json` local (`chatPrefs.lastPath`), sem query/hash; fluxos de login/OAuth/convite e hosts fora do site nunca são gravados. O caminho pode identificar uma sala privada, mas fica só na sua máquina. **Início** continua levando a `/groups`, e um valor inválido/ausente cai na URL inicial do site.
- **Mais opções** no cabeçalho do Chat: **Abrir no navegador** abre `https://golive.nemtudo.me/groups` no navegador padrão (sem perder a sessão do guest) e **Limpar sessão do Chat** pede confirmação em pt-BR antes de apagar cookies, cache e dados locais **apenas** da partição `persist:golive` — as outras sessões do Hub não são tocadas. É a saída para login do Discord quebrado ou troca de conta; o Chat volta a `/groups` e a última sala é zerada. Durante a limpeza aparece **Limpando…** e o botão não aceita duplo clique.
- **Acessibilidade**: o `<webview>` tem nome acessível **Chat do Go Live** (sem `role="application"`), o `<h1>` nomeia a região do guest e o estado de carregamento usa `role="status"`/`aria-live`; erros usam `role="alert"` e levam o foco à ação de recuperação; offline/travamento também anunciam por `role="status"`. Zoom, mudo e “Link copiado” usam uma região viva curta. Com a página inativa, `inert` + `aria-hidden` mantêm o guest fora do Tab; ao voltar, o foco vai ao cabeçalho, nunca ao site. Os controles têm `aria-label`/`title`, o mudo expõe `aria-pressed`, o zoom anuncia o valor atual, “Mais opções” expõe `aria-haspopup`/`aria-expanded` e o badge de não lidas vira “Chat, N não lidas” no próprio botão (ponto/número decorativo com `aria-hidden`). Os modais reutilizam `Modal`/`useFocusTrap`: título e descrição vinculados, foco inicial em Cancelar (no seletor de tela, na primeira fonte), Esc fecha e devolve o foco, checkbox com label associado e radiogroup navegável por setas/Home/End, com seleção por Enter/Espaço.
- **Checklist manual de teclado/leitor de tela**: percorra a topbar/mega menu e o cabeçalho do Chat com Tab (ordem Voltar → Avançar → Recarregar → Início → zoom → mudo → link → opções), confirme o anel de foco visível, alterne de aba e verifique que o Tab não entra no guest inativo; abra **Mais opções** → **Limpar sessão**, confirme foco em Cancelar, feche com Esc e confira o retorno do foco; no seletor de tela, navegue com setas e selecione com Enter/Espaço. Com um leitor de tela (NVDA/Narrator), confirme o nome “Chat do Go Live”, os anúncios de carregando/erro/offline, “Link copiado”, “Zoom N%” e “Áudio silenciado/ativado”, além de “Chat, N não lidas” no item da topbar.

### Meu PC

- **Inicialização**: lista os itens **gerenciáveis** que o Gerenciador de Tarefas mostra (apps da Store e entradas somente leitura ficam ocultos por padrão, com o switch “Mostrar itens somente leitura”) — Run de 64 e 32 bits (HKCU/HKLM), pastas de Inicialização do usuário e do sistema, inclusive os **desativados** —, com origem, escopo, comando/caminho, classificação de importância (crítico, recomendado, opcional, inútil) e um interruptor para **ativar/desativar** de forma reversível. O status vem do `StartupApproved` (nada é apagado do Run ou da pasta); ao desativar, itens de sistema ou críticos pedem confirmação, e a gravação em HKLM usa um único UAC. Apps da Store aparecem como **somente leitura**, com a orientação de usar Configurações > Apps > Inicialização. Adicionar e remover continuam disponíveis.
- **Vídeo e energia**:
  - alteração de resolução e escala de tela, com confirmação e reversão automática;
  - **desligamento programado** de 1 minuto a 24 horas, com contagem regressiva e cancelamento. O timer é do Windows (`shutdown.exe`) e continua valendo com o Hub fechado.
- **Atualizações**: lista de pacotes atualizáveis via `winget`, atualização individual e cache de 10 minutos para não consultar o winget a cada abertura da aba. Durante a fila, uma barra por item mostra o percentual quando o winget informa (e fica indeterminada quando não), com barra geral X de Y e tempo decorrido.
- **Rede e DNS**: teste do gateway (latência, perda e jitter), da conectividade TCP neutra (1.1.1.1 e 8.8.8.8) e de resolução DNS, com ranking de **Cloudflare**, **Google**, **Quad9**, **OpenDNS** e do **DNS atual** por mediana, p95 e taxa de sucesso em domínios neutros. **Usar melhor DNS** aplica no adaptador físico escolhido com **um único UAC**, guarda o DNS anterior localmente e oferece **Desfazer**; adaptadores ZeroTier, Hyper-V e VPN são listados como ignorados e nunca recebem alteração. Nenhum domínio do usuário é lido ou logado. O botão **Testar velocidade** mede **download e upload em Mbps** após confirmação (envia bytes anônimos a endpoints neutros da Cloudflare Speed, sem guardar IP/host e sem persistir), com progresso e cancelamento. A medição roda por **~5 s de download e ~4 s de upload**, repetindo blocos na mesma conexão e descartando o primeiro **~20% do tempo** como aquecimento, para não encerrar em menos de 1 s em links rápidos; DoH ainda não existe nesta versão.
- **Limpeza**: remoção de arquivos temporários.
- **Programas**: lista os apps desktop instalados a partir do registro Uninstall (HKLM/HKCU, 32 e 64 bits), com busca, filtro e seleção em lote. A desinstalação é **sequencial**, com progresso X de Y e resultado individual; MSI usa `msiexec /x {GUID} /qn /norestart` elevado e EXE tenta sem elevação, oferecendo **Executar como administrador** quando o Windows pedir. O renderer só envia um **id opaco** — o main relê o registro antes de executar e bloqueia Hub/Kloud Games, interpretadores de script e executáveis da pasta do Windows. Depois (ou pelo botão **Resíduos** de cada programa), o Hub procura pastas de cache/configuração em `%APPDATA%`, `%LOCALAPPDATA%`, `%LOCALAPPDATA%\Programs` e `%PROGRAMDATA%`, mostra caminhos e tamanho e só apaga o que for marcado e confirmado, dentro da allowlist. Chaves de registro, serviços e tarefas não são alterados; apps da Microsoft Store ficam de fora (desinstale pela Store).
- **Saúde**: um único menu com três seções, e só a ativa é carregada. **Visão geral** agrega discos, integridade do Windows, memória, temperaturas e atualizações pendentes em um status único (bom, atenção, crítico ou desconhecido), mostra o motivo de cada item e leva à seção/aba correspondente; usa a leitura básica dos discos (sem UAC) e o cache de 10 minutos das atualizações. **Discos** mostra, por disco/volume, saúde operacional, tipo (SSD/HDD/NVMe), desgaste, horas ligado, temperatura, erros e espaço livre, com leitura básica sem UAC e detalhes SMART com um UAC explícito; **Integridade do Windows** executa `DISM` (CheckHealth, ScanHealth e RestoreHealth somente quando há corrupção) e `sfc /scannow` na ordem recomendada pela Microsoft, com um único UAC, progresso em tempo real, cancelamento entre etapas e log em `%ProgramData%\Kolnd Hub\saude\ultimo.log`.
- **Memória**:
  - uso, total, disponível, cache/standby, commit e os 10 processos que mais consomem RAM;
  - **Liberar memória dos programas** (devolve working sets sem UAC, sem fechar nada);
  - **Otimização avançada** (limpa memória standby com um UAC explícito);
  - otimização automática opcional a cada 1–60 minutos, sem UAC, desligada por padrão e só enquanto o Hub está aberto;
  - histórico das últimas 5 limpezas (automáticas e manuais), com data/hora, origem, modo, disponível antes/depois, liberado em MB e percentual, além de sucesso ou erro curto — só métricas agregadas, sem nomes de processos.
- **Benchmark de CPU e teste de estresse**, com cargas separadas por processo e prioridade abaixo da normal para a interface continuar respondendo. Os perfis **Games**, **IA local** e **Geral** derivam da mesma execução uma pontuação final indicativa de 0 a 1000; componentes ausentes (como GPU não medida) renormalizam a nota sem zerá-la.
- **Benchmark de GPU (indicativo)**: mede fill rate, texturas, triângulos e draw calls com WebGL2 e mostra uma nota separada da CPU. Renderizador de software (SwiftShader) ou janela oculta são recusados com motivo; a nota não é FPS de jogo.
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
- O **relatório de hardware** (Configurações → Diagnóstico) é salvo em TXT/JSON apenas no caminho escolhido, passa por redação de segredos e dados pessoais e não é enviado para servidores.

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
- `<webview>` do Chat validado por allowlist, com preload removido e permissões de mídia, tela, tela cheia e notificações restritas à origem exata do site.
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
- Versão atual do app: **1.4.0** (fonte única: `kolnd-hub/package.json`).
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
| [`docs/chat.md`](docs/chat.md)                                                        | Chat (Go Live): guest, permissões, matriz de testes e checklist manual   |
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
