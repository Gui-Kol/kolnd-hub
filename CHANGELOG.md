# Changelog

Todas as mudanças notáveis do **Kolnd Hub** são documentadas neste arquivo.

O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o versionamento [SemVer](https://semver.org/lang/pt-BR/). Datas no formato `AAAA-MM-DD` e correspondem à data do commit que bumpou a versão — as releases publicadas no GitHub vão da `v1.0` à `v1.3` (ver [Notas](#notas)); onde o git não permitir datar com precisão, consta `(a confirmar)`.

Repositório: <https://github.com/Gui-Kol/kolnd-hub>

## [Não lançado]

### Adicionado

- **Suspender o Hub durante o jogo**: em **Configurações → Desempenho**, um switch opt-in (padrão desligado) detecta um jogo da Biblioteca aberto por qualquer origem pelo **mesmo snapshot** do agendador de processos e pausa apenas trabalho automático de baixa prioridade — limpeza automática de RAM, coleta de histórico de saúde (quando existir) e a verificação automática de atualização da abertura. FPS/PresentMon, HUD, sensores/hwmon, tempo de jogo e ações do usuário continuam; desinstalação bloqueia a entrada e nunca é interrompida. Ao sair do jogo, retoma com uma coleta imediata e a atualização roda uma vez; contadores de trabalho evitado e a última sessão aparecem no card, com indicador discreto na topbar. A preferência vive em `gameSuspension` (default + normalizador, **sem migração**); sem timer novo (consumidor de 30 s só com opt-in), sem prioridade agressiva e nada sai da máquina

- **Atalhos globais configuráveis e modo foco**: **Configurações → Atalhos e modo foco** permite gravar, trocar e **desativar** os atalhos globais de HUD, abrir Big Picture e alternar o modo foco, com gravação acessível (Esc cancela), conflito detectado pela forma canônica e rollback do atalho anterior. O **modo foco** silencia as notificações do próprio Hub, oculta o badge de não lidas do Chat e os toasts, reduz animações decorativas e, opcionalmente (padrão ligado), encerra após o jogo terminar — só depois de um jogo ter sido visto, com confirmação de 10 s e cancelamento se outro jogo aparecer. Usa o agendador de processos existente, sem polling novo. Persistência em `hud.shortcut` (agora anulável), `atalhos` e `modoFoco` com default + normalizador e **sem migração**; o Focus Assist do Windows **não** é alterado nesta versão

- **Análise de espaço (treemap) em Meu PC → Saúde → Discos**: o botão **Analisar espaço** abre um modal para escolher um volume ou outra pasta e faz uma varredura **somente leitura** — sem abrir conteúdo de arquivo, sem UAC e sem apagar/mover/renomear nada. O resultado traz um treemap squarified das maiores pastas filhas (com tabela acessível equivalente), a lista dos maiores arquivos, o total, as contagens de itens sem acesso, pastas protegidas e links ignorados, além de navegação para analisar uma pasta filha ou a pasta acima. A análise é cancelável, com limites explícitos de profundidade (12 níveis), entradas (250.000) e tempo (60 s), progresso com throttle e resultado parcial honesto (**Parcial**/**Cancelada**); `Windows`, `$Recycle.Bin` e `System Volume Information` nunca são varridos, links/junctions não são seguidos e volumes removíveis/rede/UNC pedem confirmação. **Abrir no Explorer** é revalidado no main e restrito à última raiz analisada (pasta abre; arquivo só é revelado, nunca executado). Nada vai para o store, nenhum caminho/nome é logado e não há dependência nova
- **Relatório de hardware exportável**: em **Configurações → Diagnóstico**, os botões **Exportar TXT** e **Exportar JSON** gravam um relatório sanitizado com CPU, GPU (VRAM e driver), RAM, placa-mãe, discos (sem número de série), as últimas 5 execuções do benchmark (scores e perfis Games/IA/Geral) e o último resultado da Saúde do Windows. O arquivo é salvo apenas no caminho escolhido no diálogo nativo (cancelar não cria arquivo) e passa por duas camadas de redação — segredos e dados pessoais (nome do PC/usuário, caminhos, IP/MAC, e-mail, GUID, product key e tokens) —, com aviso no próprio arquivo. Discos são lidos sem UAC; desgaste/temperatura/horas ligado ficam como "não disponível (requer administrador)" e a BIOS como "não disponível nesta versão". Nenhum upload, clipboard, telemetria ou dependência nova

- **Caches de jogos em Meu PC → Saúde → Limpeza**: uma seção abaixo dos arquivos temporários pré-visualiza os caches de shader conhecidos — DirectX (`%LOCALAPPDATA%\D3DSCache`), NVIDIA (`DXCache`/`GLCache`), AMD (`DxCache`) e o shadercache das bibliotecas Steam — com caminho seguro, tamanho, quantidade de arquivos e estado de uso. A limpeza exige seleção explícita e um modal de confirmação próprio, só aceita **ids da allowlist** (o renderer nunca envia caminho) e preserva a pasta raiz, removendo apenas o conteúdo. Arquivos travados/sem permissão são pulados e contados; não há UAC. O Steam só é limpo quando nenhum jogo da biblioteca está rodando e a checagem de processos funcionou, com aviso de que o jogo pode engasgar na primeira execução enquanto recompila shaders. Saves, `Documents`, `Saved Games`, `steamapps\common`, `steamapps\workshop`, `userdata`, configurações de jogos, pastas do Windows, `Prefetch` e o registro nunca são tocados; sem dependência nova, telemetria ou persistência

- **WhatsApp Web no Chat**: a página **Chat** ganhou um segundo guest oficial (`https://web.whatsapp.com`) no menu **Mais opções**, com barra de abas **Go Live | WhatsApp**. As duas `<webview>` ficam montadas e vivas em partições separadas (`persist:golive` e `persist:whatsapp`), então trocar de aba não recarrega nem perde login; o WhatsApp é carregado só depois da primeira ativação e desligá-lo no menu remove apenas o guest dele. O Hub lê **apenas o contador do título** (`(N) WhatsApp`) para mostrar um badge **na aba** e tocar um som curto quando a contagem aumenta, com toggles persistidos **WhatsApp Web**, **Som de notificação** e **Silenciar WhatsApp** (`chatPrefs.whatsapp`, default + normalizador, **sem migração**). Permissões só na origem exata do WhatsApp (sem captura de tela), navegação/popup com allowlist e downloads com confirmação/teto de 200 MB (aceitando `blob:` só da origem do WhatsApp). Nenhum título, contato, número, QR ou conteúdo de mensagem é lido, logado ou persistido; nada de API não oficial, automação ou envio programático

- **Checklist pré-jogo no Dashboard**: um card abre um modal **somente leitura** que confere taxa de atualização do monitor, plano de energia, Game Mode, agendamento de GPU (HAGS), idade do driver de vídeo, espaço no disco do jogo escolhido e reinício pendente, com status `ok`/`atenção`/`desconhecido` e motivo curto. Nenhuma configuração é alterada: o botão **Abrir Configurações** apenas chama a tela nativa do Windows por uma chave fixa. VRR/G-Sync fica como `desconhecido` nesta versão (detecção a confirmar); os probes usam `powercfg`/`reg` assíncronos, sem UAC, sem rede e com cache em memória de 30 s — nenhuma chave nova no store

- **Inicialização completa com ativar/desativar reversível**: a aba **Meu PC → Inicialização** agora mostra **todos** os itens do Gerenciador de Tarefas — Run de 64 e 32 bits (HKCU/HKLM), pastas de Inicialização do usuário e do sistema e tarefas de apps da Store —, **inclusive os desativados**, com origem, escopo, comando/caminho, badge de status e interruptor. Ativar/desativar grava os 12 bytes no `StartupApproved` (0x02 liga, 0x03 desliga) sem remover o valor Run nem o atalho, então a ação é reversível; HKLM usa **um único UAC** e o main relê a lista para confirmar o novo status. Itens de sistema ou classificados como críticos pedem confirmação antes de desativar. Apps da Store aparecem como **somente leitura**, com a orientação de usar Configurações > Apps > Inicialização. A inclusão de Run32 também corrige a remoção desses itens, e os fluxos existentes de adicionar/remover continuam iguais

- **Compatibilidade de jogos na Biblioteca**: o novo botão **Compatibilidade** abre um modal onde você digita o nome de um jogo e o Hub informa se o PC roda e em qual qualidade recomendada — **não roda**, **mínimo** (720p baixo), **recomendado** (1080p médio) ou **ultra** (1440p alto) —, com preset, tabela requisitos × hardware (CPU, GPU, VRAM, RAM e armazenamento), situação de cada componente e **gargalo provável**. A base de requisitos é **local, versionada e aproximada** (~22 jogos populares, com aliases), não consulta a internet, não envia o nome do jogo e não persiste nada. O hardware vem do monitor (`hwmonSnapshot`/`ramInfo`, timeout de 15 s) e o último benchmark, quando existe, é apenas informativo; GPU/VRAM/RAM ausentes aparecem como **desconhecidos** e o nível fica conservador, sem inventar dados. Inclui aviso de que os números são indicativos e não substituem os requisitos oficiais

- **Programas (Meu PC)**: a nova aba **Programas** lista os apps desktop instalados a partir do registro Uninstall (HKLM/HKCU, 32 e 64 bits), com busca, filtro por situação (com desinstalador, sem desinstalador, não suportado) e seleção em lote. A desinstalação roda **sequencialmente**, com progresso X de Y e resultado por item; MSI usa `msiexec /x {GUID} /qn /norestart` elevado e EXE tenta sem elevação, com o botão **Executar como administrador** por item quando o Windows exigir (um UAC por vez). O renderer nunca envia comando ou argumentos: só um **id opaco** (SHA-1 do caminho da chave), e o main relê o registro antes de executar. Hub/Kloud Games, interpretadores de script (`cmd.exe`, PowerShell, WScript, CScript, MSHTA) e executáveis da pasta do Windows são bloqueados. A seção **Resíduos** procura pastas de cache/configuração em `%APPDATA%`, `%LOCALAPPDATA%`, `%LOCALAPPDATA%\Programs` e `%PROGRAMDATA%`, mostra caminhos e tamanho (com limite de medição) e só exclui o que for marcado e confirmado, dentro da allowlist (nunca a raiz, `Microsoft`, `Windows`, `Temp`, `Programs` ou `Common Files`, sem seguir symlinks/junctions). Chaves de registro, serviços e tarefas não são alterados; apps da Microsoft Store continuam sendo desinstalados pela Store

- **Histórico de limpezas de RAM**: a aba **Meu PC → Memória** agora lista as **últimas 5 limpezas** de RAM — automáticas e manuais — com data/hora, origem, modo (trim/standby), memória disponível antes e depois, espaço liberado em MB e percentual, além de sucesso ou erro curto. O histórico persiste no electron-store (`ramCleanupHistory`, cap 5, sem migração) e guarda só métricas agregadas: nunca nomes de processos, caminhos ou outros dados pessoais

- **Rede e DNS**: a nova aba **Rede e DNS** em Meu PC testa a conexão em três camadas — gateway padrão (latência, perda e jitter via `Test-Connection`), Internet (TCP neutro para 1.1.1.1 e 8.8.8.8 na porta 443) e resolução DNS — e monta um ranking de resolvedores com **Cloudflare**, **Google**, **Quad9**, **OpenDNS** e o **DNS atual do adaptador**, medindo mediana, p95 e taxa de sucesso em domínios neutros (`example.com`, `cloudflare.com` e `wikipedia.org`). O botão **Usar melhor DNS** aplica os servidores do primeiro colocado no adaptador físico escolhido com **um único UAC**, após salvar o DNS anterior localmente; **Desfazer** restaura o backup pelo mesmo caminho elevado. Adaptadores ZeroTier, Hyper-V, VPN, TAP e loopback são listados como ignorados e nunca recebem alteração, e nenhum domínio do usuário é lido ou logado. Speedtest de download e DoH ficam fora desta versão

- **Saúde**: o novo menu **Saúde** em Meu PC reúne três seções, e só a ativa é montada. **Visão geral** agrega o estado dos discos, da integridade do Windows, da memória, das temperaturas e das atualizações pendentes em um status único (bom, atenção, crítico ou desconhecido), com o motivo de cada item e um atalho para a seção ou aba correspondente; a leitura dos discos é a básica (sem UAC) e as atualizações usam o cache de 10 minutos. **Discos** mostra, por disco/volume, saúde operacional, tipo (SSD/HDD/NVMe), desgaste, horas ligado, temperatura, erros de leitura/escrita e espaço livre: a leitura básica não pede administrador e o botão **Detalhes com administrador** abre um único UAC para ler os contadores SMART; campos indisponíveis aparecem como "—" com o motivo, nada é persistido e nenhum número de série é exibido. **Integridade do Windows** executa, com **um único pedido de administrador**, a sequência recomendada pela Microsoft — `DISM /CheckHealth`, `DISM /ScanHealth`, `DISM /RestoreHealth` (só quando há corrupção) e `sfc /scannow` —, com progresso em tempo real, duração típica de 15–45 min, cancelamento entre etapas e último resultado guardado no Hub; o log completo fica em `%ProgramData%\Kolnd Hub\saude\ultimo.log`. Nada é enviado para fora da máquina

- **Benchmark de GPU (indicativo)**: o benchmark ganhou uma medição de placa de vídeo no renderer com WebGL2 — fill rate, texturas, triângulos e draw calls, com 1 aquecimento + 3 amostras e mediana. A nota de GPU é **separada e indicativa** (não é FPS de jogo) e entra no histórico junto da CPU; renderizador de software (SwiftShader/llvmpipe), ausência de WebGL2 ou janela oculta são recusados com motivo, sem inventar número. A nota de CPU existente não mudou

- **Pontuação final por perfil (Games, IA local e Geral)**: a mesma execução do benchmark agora deriva três notas indicativas de 0 a 1000 — **Games** prioriza GPU e single-thread, **IA local** prioriza multi-thread, memória e AES/SHA, e **Geral** é a média das duas. O seletor na aba Meu PC → Benchmark só muda a nota exibida (não dispara medições extras); o card mostra as três notas, barras por componente e aviso de componentes faltantes, com renormalização quando a GPU (ou memória/crypto) não foi medida. O histórico registra o perfil e a nota; entradas antigas continuam válidas e sem nota de perfil. As notas de CPU (single/multi) e de GPU não mudaram

- **Progresso das atualizações**: a fila da aba Atualizações ganhou uma barra por item (percentual quando o winget informa, indeterminada honesta quando não), com o item em andamento, a barra geral X de Y, tempo decorrido e `aria-valuetext` acessível. O percentual é parseado da saída do winget (ANSI/`\r`, último valor vence, clamp 0–100) e enviado por evento IPC com throttle; resumo, logs e cancelamento continuam iguais

- **Bloqueador de anúncios no Chat**: o menu **Mais opções** do Chat ganhou um interruptor **Bloqueador de anúncios** que cancela requisições para uma lista curada de domínios de anúncio/rastreamento **apenas na sessão do Go Live** (`persist:golive`). A allowlist cobre Go Live, login/OAuth, Discord, hCaptcha/reCAPTCHA e first-party, e `mainFrame`/websocket nunca são bloqueados. O toggle persiste em `chatPrefs.adBlock` (padrão ligado, sem migração) e o contador da sessão fica só em memória

- **Itens configuráveis no HUD**: o card **Sobreposição (HUD)** da aba Monitor ganhou o bloco **Itens exibidos**, com switches para as 24 informações (FPS, CPU, GPU, RAM, energia e hora da atualização) e o botão **Restaurar itens padrão**. A escolha é aplicada na hora no overlay e persiste em `hud.items` no electron-store, sem migração — configurações antigas abrem com o padrão atual da aba Monitor. É permitido desligar tudo (a janela fica vazia, respeitando o mínimo de 120 px)

- **Chave mestra por grupo no HUD**: cada grupo do bloco **Itens exibidos** (FPS, CPU, GPU, RAM, Energia e Rodapé) ganhou um switch que liga ou desliga todos os itens daquele grupo de uma só vez, com estado misto (`aria-checked="mixed"`) quando apenas parte está ligada. A alteração é enviada em um único patch ao backend já existente

- **Opacidade do fundo do HUD**: o painel ganhou um slider **Opacidade do fundo** (0–100%, passo de 5, padrão **60%**) na aba Monitor, com preview durante o arrasto e gravação ao soltar. O valor é aplicado na hora, persiste em `hud.backgroundOpacity` no electron-store sem migração e em 0% deixa só os textos visíveis

- **Modo Big Picture em tela cheia**: carrossel da Biblioteca com um jogo em foco por vez, transição cinematográfica de entrada/saída, navegação por controle (mapeamento padrão) ou teclado/mouse, escolha do monitor em Configurações e atalho de controle para o HUD (padrão R3, com `H` no teclado). Ao sair, a janela volta ao tamanho, posição e estado anteriores; o Chat continua montado atrás do overlay, preservando login e sala

- **Banner personalizado por jogo no Big Picture**: o menu de opções ganhou **Definir banner…** e **Remover banner** (este só quando o jogo em foco tem capa), usando o mesmo pipeline de capa da Biblioteca (`pick-cover` → `set-cover` → `games:update`). O fundo troca na hora e o menu documenta que o banner é a mesma capa da Biblioteca

- **Banner online por appid no fundo do Big Picture**: o novo canal `games:get-banner` devolve a arte horizontal da Steam (`library_hero.jpg`, com plano B em `header.jpg`) apenas para jogos com `steamAppId` inteiro > 0, reaproveitando a allowlist de hosts, o timeout de 6 s, o teto de 4 MB e o cache em memória já validados. Só o appid numérico sai na URL e o main entrega sempre um `data:` URL, então a CSP não muda

- **Desligar o PC pelo menu do Big Picture**: novo canal `power:shutdown-now`, sem argumentos, que chama `shutdown.exe /s /t 0` sem shell e **sem `/f`**, descarta best-effort um agendamento anterior (`/a`) e limpa `power.shutdownAt`. O item confirma dentro do próprio menu antes de chamar, recusa durante uma desinstalação em andamento e o Hub não encerra a si mesmo (o SO fecha tudo)

- **Fechar o Kolnd Hub pelo menu do Big Picture**: item com confirmação na própria UI do menu que reaproveita o `app:shutdown` existente; erro (ex.: desinstalação em andamento) vira toast pt-BR

- **Saúde da biblioteca**: a **Biblioteca** ganhou um card que resume problemas acionáveis dos jogos cadastrados — **executável ausente**, **pouco espaço no disco** (atenção abaixo de **10 GiB** livres **ou** **5%** do volume, só com leitura confiável), **capa ausente** (com aviso informativo quando há `steamAppId` para banner online, sem baixar nada) e **entradas duplicadas** (mesmo `steamAppId`, executável ou pasta normalizada; mesmo nome + origem vira "possível duplicata"). O painel lista o jogo/motivo e ações que reutilizam os modais existentes: **Corrigir** abre **Editar Game**, **Definir capa** abre o modal focado na seção de capa, e **Remover** — inclusive em duplicatas — passa pelo **modal de confirmação**, removendo apenas o jogo confirmado. **Verificar de novo** relê executáveis e discos **sem UAC e sem rede**; falha de disco é avisada e não vira falso positivo. Nada é alterado automaticamente, não há IPC/store/migração novos e nenhum histórico é persistido

### Alterado

- **Saúde reúne as ferramentas de manutenção**: **Rede e DNS**, **Benchmark**, **Atualizações**, **Memória** e **Limpeza** deixaram de ser abas soltas de Meu PC e agora vivem como seções do menu **Saúde**, ao lado de **Visão geral**, **Discos** e **Integridade do Windows**. Só a seção ativa é montada; **Atualizações** continua montada depois da primeira visita para não interromper uma fila de upgrades em andamento, e os atalhos da Visão geral levam às novas seções

- **Nova animação de entrada do Big Picture e fundo 15% menos desfocado**: a entrada virou uma coreografia em camadas (~1,18 s, pulável por qualquer tecla) — backdrop, letterbox com fio accent, feixe, dois anéis, foco e vizinhos — que termina na geometria exata do carrossel (264 px, vizinhos a ±356 px em 62,5%) e revela o item por baixo sem pulo de tamanho nem título duplicado. Com `prefers-reduced-motion` continua um fade de 150 ms. O fundo do carrossel ficou 15% menos desfocado: arte 8 → 6,8 px e ícone 40 → 34 px, mantendo a opacidade e a escala

- **Esc abre o menu de opções do Big Picture**: com o menu fechado, **Esc** (ou o Start/Menu do controle) abre as opções em vez de sair direto; com o menu aberto, **Esc/B** voltam um nível (cancelam a confirmação ou fecham o menu). **B** com o menu fechado continua saindo do modo, e durante a transição de entrada o Esc apenas a pula

- **Navegação do menu de opções do Big Picture**: além de ↑/↓, agora ←/→, as teclas **A**/**D** do teclado e o D-pad/analógico do controle movem entre os itens; **Enter/Espaço/A** confirmam. Com o menu fechado, A/D não fazem nada

- **Ícone em foco 10% maior no carrossel do Big Picture**: 240 → 264 px, com a distância entre centros (324 → 356 px), a altura da faixa (300 → 330 px), os esqueletos de carregamento e a caixa do ícone da transição sincronizados; os vizinhos continuam em 62,5%/50% e não sobrepõem o foco nem são cortados

- **Fundo do Big Picture usa o banner/capa com blur leve**: com capa ou banner online, o fundo aparece com blur leve e opacidade maior (em vez do blur forte do ícone); sem capa e sem banner, o visual permanece exatamente o anterior. A prioridade é capa → banner → ícone

- **Fundo do Big Picture com capa/banner mais visível**: o fundo com capa ou banner agora aparece com blur de 2 px e opacidade 85% (sem a ampliação 1,15×), em vez de blur 6,8 px/opacidade 60%; o ícone desfocado continua igual (34 px/opacidade 35%)

- **Menu de opções do Big Picture data-driven**: os itens passaram a ser identificados por `id` (sem `ITEM_COUNT` fixo nem `switch` por índice), o que permite a lista crescer/encolher conforme o jogo em foco tem ou não capa

- **Padrão dos itens do HUD**: a sobreposição agora nasce com **Consumo da CPU**, **Consumo da GPU**, **Consumo da plataforma**, **Ocupação da RAM**, **Clock da RAM**, **Tensão da RAM** e **Hora da atualização** desligados; as demais informações continuam ligadas. Vale para instalações novas, para o botão **Restaurar itens padrão** e para configurações antigas que ainda não tinham `hud.items` — escolhas já salvas pelo usuário são preservadas

- **HUD translúcido, colorido e com fonte maior**: a sobreposição usa um único fundo `rgba(8, 12, 17)` com a opacidade configurável, sem borda nem cartões internos. Rótulos, valores, unidades e rodapé têm contorno escuro (`text-shadow` nas 8 direções), com opacidades ajustadas para leitura sobre jogos claros ou escuros. A fonte foi ampliada (valores de 15/17/20 px nas escalas compacta/normal/grande) e cada seção ganhou cor própria — FPS verde, CPU laranja, GPU amarelo, RAM verde e energia ciano; a VRAM passou a ser exibida em GB (`2,2/8,0 GB`) para caber no layout de 300 px. Layout, posição fixa, largura/escala, atalho, click-through e always-on-top continuam iguais

### Corrigido

- **Fantasma de arrasto no Big Picture**: clicar e arrastar no overlay/carrossel não mostra mais a imagem sendo arrastada. Todas as `<img>` do modo têm `draggable={false}`, o `dragstart` é cancelado no overlay e no carrossel, e uma regra CSS (`-webkit-user-drag: none` + `user-select: none`) cobre o overlay e suas imagens

- **Configurações não travam mais o mouse**: o status de desinstalação do Kloud Games (zona de perigo) deixou de executar `powershell.exe`/`sc` de forma síncrona no main. A detecção agora é assíncrona, as três hives do registro rodam em paralelo, e o resultado é cacheado por 5 s com deduplicação de chamadas simultâneas. O status do desinstalador do Hub, a validação de comando, os ícones/capas da Biblioteca e o resumo/exportação do registro de uso também passaram a ler com `execFile`/`fs/promises`, sem congelar a janela. Um watchdog de event loop (ativo em dev ou com `KOLND_HUB_LOG_LEVEL=debug`) registra stalls futuros em `perf`

## [1.3.3] - 2026-12-02

### Adicionado

- **Novidades da versão após atualizar o Hub**: quando o app abre com uma versão mais nova do que a última exibida, o Hub consulta as releases do GitHub e mostra um modal central com a descrição da versão instalada (títulos, itens e parágrafos, sem HTML). A consulta acontece uma única vez por versão e a versão exibida fica em `whatsNewSeenVersion` no electron-store; numa instalação nova o valor é registrado em silêncio, e falha de rede não consome o aviso (tenta de novo na próxima abertura). O modal traz os botões **Ver no GitHub** e **Entendi**; `KOLND_HUB_FORCE_WHATS_NEW=1` força a exibição para teste manual

- **Botão Novidades na barra de título**: ao lado dos controles da janela, o botão **Novidades** (com o rótulo acessível "Ver as novidades da última versão") abre o mesmo modal com a descrição da release estável mais recente, consultada na hora. Sem rede ou sem release publicada, um toast avisa e a página atual continua intacta; abrir pelo botão não marca a versão instalada como vista

- **Chat (Go Live) com o fluxo completo**: o guest agora trata popups internos e OAuth navegando o próprio webview (sem janela), mantém a chamada viva com a aba inativa/bandeja/minimizada, recupera timeout, offline, travamento e crash com **Reiniciar Chat**, ocupa a janela em tela cheia HTML, pede confirmação antes de Recarregar/Início/Voltar/Avançar, oferece menu de contexto pt-BR, seletor de compartilhamento de tela (telas/janelas e áudio do sistema), notificações do site e badge de não lidas, downloads com confirmação, controles de voltar/avançar/zoom/mudo/copiar link/título, retorno à última sala e **Limpar sessão do Chat**. Inclui os ajustes de acessibilidade (nome do guest, regiões vivas, `inert`/`aria-hidden`, foco nos modais e nos controles)

- **Testes e documentação do Chat**: `shared/chat.test.ts` cobre as políticas puras (permissão, popup, sala, não lidas, erro, última sala, downloads, tela e redação de URL) com casos adversariais; o E2E `chat.spec.ts` passa a cobrir 16 comportamentos no Electron real; `docs/chat.md` centraliza arquitetura, matriz E2E × manual, limitações e checklist, e o README/architecture apontam para ele

### Alterado

- **Novo ícone do Absolem**: `resources/icon-source.png` e `resources/tray-source.png` passaram a usar a nova arte 500×500 com fundo transparente, e `icon.ico`, `icon.png`, `tray-icon.png` e `tray-icon@2x.png` foram regerados por `node scripts/generate-icons.cjs`. O card do Absolem no Hub passa a mostrar o novo ícone depois do próximo build do programa, porque o ícone é extraído do `.exe`

- **Segundo plano do Chat sem `visibility: hidden`**: a página inativa usa opacidade ~0, `pointer-events: none` e `inert`, e o guest recebe `backgroundThrottling: false`; a sessão, o scroll, os timers e o áudio continuam ativos ao trocar de aba, ocultar na bandeja ou minimizar

- **Permissões e logs do Chat mais restritos**: `notifications` entra na allowlist somente para a origem exata do Go Live; toda URL de log do Chat passa por `redactChatUrl`, que devolve esquema + host + caminho sem query/hash, e o `openExternal` bloqueado do shell registra só o esquema recusado

### Corrigido

- **Ícones legíveis na bandeja e na barra de tarefas do Hub e do Absolem**: os tamanhos pequenos (16, 24 e 32 px) agora têm composição própria — no Hub, o "K" sem o aro prateado; no Absolem, o rosto da lagarta (antenas, olhos e sorriso) — recortada e preenchida a 96% do quadrado, em vez de reduzir a arte detalhada. A arte completa continua a partir de 48 px, agora recortada sem a margem transparente. O `icon.ico` do Absolem ganhou a entrada de 24 px e o Hub passou a ter `tray-icon@2x.png`. A mudança só aparece no app instalado depois de reempacotar/reinstalar o Hub e de sincronizar o build do Absolem (`build-absolem.ps1`)

- **Links internos e OAuth do Chat**: `window.open`/`target="_blank"` para o site e para os hosts de login (`apigolive.nemtudo.me`, `discord.com`) navegam o guest em vez de serem negados; link externo continua no navegador padrão e esquema perigoso é bloqueado, sem nenhum popup no Hub

- **Falhas do Chat deixam de deixar o overlay eterno**: timeout de 45 s, tela de erro em pt-BR com **Tentar novamente**/**Abrir no navegador**, aviso offline sem cobrir a página e recriação do guest em crash/travamento

- **Ações destrutivas e downloads do Chat**: Recarregar/Início/Voltar/Avançar confirmam quando há sala/áudio ativo e downloads só são salvos após confirmação explícita (com nome sanitizado, limite de 200 MB e caminho escolhido pelo usuário); cancelar não grava nada

## [1.3.2] - 2026-11-30

### Alterado

- **Avatar do Absolem menor por padrão e mais solto na tela**: o frame padrão passou de 320x360 para **120x120** (90x90 a 180x180 no controle de tamanho e 90–480 × 90–560 nos campos de largura/altura). Segurar e arrastar agora permite deixar até **metade** do avatar fora da área de trabalho do monitor, desde que ele nunca suma por completo; a posição continua no mesmo formato `position` + `offsetX`/`offsetY`, sem migração
- **Voz do Absolem sem entrada de texto nem rótulos de estado**: o overlay perdeu o campo de texto e os rótulos que descreviam o estado da voz; o uso fica exclusivamente por voz e pelos atalhos/ícones existentes

### Corrigido

- **Scripts de build dos programas voltam a sair com código 0**: `build-absolem.ps1` e `build-kloud-games.ps1` terminam com `exit 0`, então o `build-all.ps1` e o CI não marcam falha depois de um build bem-sucedido

## [1.3.1] - 2026-11-30

### Adicionado

- **Desligamento programado em Vídeo e energia**: a aba **Tela** de Meu PC virou **Vídeo e energia** e ganhou o card **Desligamento programado**, que agenda o PC para desligar em 1 minuto a 24 horas, mostra a contagem regressiva e permite cancelar. O timer é do próprio Windows (`shutdown.exe`), então continua valendo com o Hub fechado; a deadline fica no electron-store (chave `power`, sem migração) e o reset/cancelamento é feito pelo próprio card
- **Tabelas personalizadas na página Ferramentas**: o dashboard ganhou o botão **Nova tabela** e até **20** tabelas por usuário, cada uma com nome de até 32 caracteres e ícone escolhido entre 30 chaves do conjunto fixo (lucide). Cada tabela agrupa programas da categoria `custom-…`, mostra o nome no selo do card e oferece **editar** (renomear/trocar ícone/excluir) e **adicionar programa** (modal com seletor de `.exe` absoluto, nome derivado do arquivo e ícone extraído do próprio executável pelo mesmo pipeline da Biblioteca). O detalhe do programa permite removê-lo do Hub em dois cliques, e programas de tabelas apagadas ou vindos de backup antigo aparecem no grupo **Programas personalizados** em vez de sumirem. As tabelas vivem na chave `sections` do electron-store (migração **1.13.0**, cap de 20), entram no backup de configuração (`export`/`import` — aplicadas antes dos apps para não deixar programas órfãos) e a categoria aceita só grupos fixos ou ids `custom-…` (qualquer outro valor cai em `dev`)
- **Ícones reais do Absolem e do Kloud Games no dashboard**: os cards desses dois programas deixam de mostrar o emoji e passam a exibir o ícone extraído do próprio `.exe` pelo novo IPC `app:preview-icon`, resolvido no main com as mesmas regras de caminho do lançamento (relativo do Absolem e `%ProgramFiles%` do Kloud Games). O componente `AppIcon` passou a renderizar os ícones também no detalhe do app, em Configurações e na aba de inicialização; sem ícone extraível, o emoji padrão continua. A extração só roda depois de a config carregar e nunca re-extrai um ícone já resolvido
- **Novo ícone do Absolem a partir de artes-mestras**: `resources/icon-source.png` e `resources/tray-source.png` (PNG RGBA 256×256, obra do autor) passaram a ser a fonte dos ícones; o `scripts/generate-icons.cjs` deriva `icon.ico` (256 a 16), `icon.png` (256), `tray-icon.png` (32) e `tray-icon@2x.png` (64) das artes por reamostragem por área, sem dependências novas. `CREDITS.md` e o README de recursos documentam a origem e a regra de nunca editar os derivados à mão
- **Tamanho e arrasto do Absolem**: a aba **Aparência → Posição e tamanho** do Absolem ganhou o controle **Tamanho do Absolem** (75% a 150%, de 240x270 a 480x540), que ajusta largura e altura juntas sem perder a proporção. Na tela, segurar e arrastar o avatar agora move a janela para qualquer ponto da área de trabalho; um clique curto continua alternando a voz. O main limita o retângulo à área de trabalho do monitor do cursor, então o avatar nunca sai da tela. A posição final é persistida no mesmo formato `position` + `offsetX`/`offsetY` do store, sem migração
- **Atalho da API Key do Gemini no card do Absolem**: a página Ferramentas ganhou o botão **Obter API Key** no card do Absolem, que abre `https://aistudio.google.com/api-keys` no navegador sem iniciar o programa. O modal **Sobre a ferramenta** (? do card) agora tem a seção **Chave do Gemini**, com o mesmo atalho e o passo a passo para criar a chave no Google AI Studio, colá-la em Configurações → Chave e custo do Absolem e entender a cota gratuita. A URL e os passos vivem em `lib/geminiKey.ts`; o link passa pela allowlist do `shell:openExternal` e cada usuário usa a própria conta Google

### Alterado

- **Rótulo da categoria nos cards de Configurações**: programas de tabelas personalizadas mostram o nome da tabela (em vez do id `custom-…`) e os grupos fixos usam os mesmos nomes longos da página Ferramentas (Inteligência Artificial, Gaming, Streaming e Development)
- **Cards da página Ferramentas redesenhados**: os cards agora seguem o visual da Biblioteca — ícone grande centralizado, nome abaixo, categoria no canto superior esquerdo e status/descrição/tags centralizados. Cada card ganhou o botão **?**, que abre o modal **Sobre a ferramenta** com a descrição completa e dicas de uso (inclusive dicas específicas do Absolem e do Kloud Games). O aviso "ainda em desenvolvimento" do Absolem foi removido — o programa está funcional
- **Chat mantém a sessão ao trocar de aba**: a página **Chat** deixa de ser destruída ao sair e volta ao mesmo lugar do site, sem perder login nem a sala em andamento. Com a página montada, links `target="_blank"`/`window.open` passam a chegar ao handler do main e abrem no navegador padrão; nenhuma janela nova abre dentro do Hub

### Corrigido

- **Botão Parar dos cards de Ferramentas volta a fechar na hora**: o card ficava "Executando" por até 15 s depois de a ferramenta ser encerrada, porque o retrato de processos em segundo plano (atualizado a cada 15 s) ainda listava o processo antigo e vencia o estado recém-gravado; clicar de novo em **Parar** exibia "Processo não está em execução". Agora o card entra em **Parando…** no clique, o retrato local é limpo assim que o main confirma a saída e o botão é liberado só no estado final (o detalhe da ferramenta usa o mesmo estado). A resolução do estado do card virou `lib/appState.ts`, com testes
- **Desinstalação do Kloud Games agora apaga as configurações de verdade**: a limpeza de `config\` (incluindo `credentials` — usuário, senha e dispositivos pareados) rodava no PowerShell **não elevado** do Hub enquanto só o `msiexec` era elevado; em `Program Files` o `Remove-Item` falhava com acesso negado (escondido por `-ErrorAction SilentlyContinue`) e as credenciais/pareamentos sobreviviam. Agora um único UAC eleva o script inteiro (via `-EncodedCommand`, sem `.ps1` em pasta gravável): ele para o serviço `KLOUD_GAMESsvc`, encerra o app, roda o `msiexec /x` e apaga `config\` e as pastas por usuário com novas tentativas. Se algo de configuração sobrar, o laudo falha com instrução de reiniciar o PC — e uma versão mais nova (1638) continua preservando as configurações

### Removido

- **Modo Big Picture removido por completo**: a interface em tela cheia, o gate/configuração de controle, os efeitos sonoros, o atalho PS/Guide, a navegação espacial e a grade virtualizada saíram do app. Também foram removidos os IPCs `gamepad:*`/`bigpicture:*`/`window:set-fullscreen`, o deep link `kolnd-hub://big-picture` (e o registro do protocolo no instalador), o atalho **Kolnd Hub Big Picture** dos `apps.json` do Kloud Games e as seções correspondentes em Configurações, backup de configuração e diagnóstico. No store, a migração **1.14.0** apaga as chaves `gamepad` e `bigPicture`; o schema não as declara mais. A base de conhecimento do Absolem foi atualizada (12 seções)

## [1.3.0] - 2026-11-29

### Adicionado

- **FPS do app em foco no HUD (zero configuração)**: o overlay ganhou uma faixa com FPS, frametime e nome do processo do app em primeiro plano, medida pelo **PresentMon 2.6.0** embarcado (licença **MIT**, texto em `resources/fps/COPYING`). O primeiro `Shift+Insert` com o Hub aberto pede **um único UAC** para instalar a tarefa elevada `KolndHubFpsCapture`; depois ela fica idle e só captura com o Hub aberto. Hub, Explorer ou launcher em foco mostram "—" com instrução curta; o motor nunca é baixado em runtime e nada é injetado no jogo. A sessão ETW legada `KolndHubFps` é encerrada antes de capturar e o diretório novo `%ProgramData%\Kolnd Hub\capture` não é confundido com as sobras antigas
- **Chat com o Go Live embutido**: nova página **Chat** (topbar e mega menu) carrega `https://golive.nemtudo.me/groups` em um `<webview>` de sessão própria (`partition="persist:golive"`), com barra de título pt-BR (Voltar/Recarregar/Início) e estados de carregamento/erro. Microfone, câmera, compartilhamento de tela (tela primária na v1) e tela cheia só são permitidos para a origem do site; o login pelo Discord roda dentro do próprio Chat (hosts do OAuth liberados na navegação), links externos abrem no navegador padrão e downloads são cancelados. O site é de terceiros (pode mudar ou exigir anti-bot) e sair da página encerra a sala em andamento — limitações conhecidas desta versão
- **Aba Memória em Meu PC**: monitoramento local da RAM com uso, total, disponível, cache/standby, commit e os 10 programas que mais consomem memória, atualizado a cada ~3 s apenas enquanto a aba está aberta. Duas otimizações por clique, sempre explícitas: **Liberar memória dos programas** devolve os working sets ao sistema sem UAC (nunca fecha nada e preserva o Hub e processos essenciais) e **Otimização avançada (UAC)** limpa a memória standby com elevação por `-EncodedCommand` (sem gravar scripts em pasta do usuário). A recusa do UAC vira mensagem amigável. Nada roda automaticamente e nada sai da máquina
- **Otimização automática de RAM opcional**: a aba Memória ganhou um card para ligar a liberação de working sets em intervalos de 1 a 60 minutos (padrão 10), com a preferência `ramAuto` no electron-store (migração 1.12.0). Roda **somente o trim, sem UAC**, nunca fecha programas e nunca dispara a limpeza standby; desligada por padrão, e nada roda com o Hub fechado
- **Vídeo explicativo do modo remoto**: o tutorial **Como conectar no Moonlight** do card do Kloud Games ganhou o botão **Assistir ao vídeo explicativo** e o botão **Baixar ZeroTier**, que abrem, respectivamente, o vídeo e a página oficial de download do ZeroTier no navegador externo e só no clique do usuário
- **Absolem em Ferramentas de IA**: novo card default `absolem` no dashboard (categoria `ai`, ícone 🐛), com o build Electron embutido em `resources/programs/Absolem` e implantado na primeira execução (produção usa o bundle do instalador; em dev copia `Absolem/dist/win-unpacked`). O assistente conversa por **voz em tempo real** (Gemini Live, com barge-in), tem **avatar holográfico** no overlay, **memória de longo prazo local** (SQLite), **visão de tela**, **controle do computador** e **pesquisa na web com fontes** — os três últimos sempre opt-in e sob permissões explícitas, com pausa por `Control+Alt+P`. A chave do Gemini é cifrada com DPAPI em `%APPDATA%\absolem` e nada sai da máquina sem a chave do usuário. Sai junto com a pasta do Hub na desinstalação; os dados em `%APPDATA%\absolem` seguem a escolha de dados do desinstalador (por padrão preservados). Inclui o script `scripts/build-absolem.ps1` (`-SkipBuild` reaproveita o build existente) e o `build-all.ps1` agora com 3 etapas

### Removido

- **Mark LVII (JARVIS) removido do Hub**: o card `mark-lvi` saiu do dashboard e o app não é mais implantado nem empacotado. Foram removidos o deployer do programa, o script `build-mark-lvii.ps1`, o job e os placeholders de CI, o submódulo `Mark-LVII` e as referências em build/documentação. Configurações salvas com o id `mark-lvi` são descartadas no merge (o card não reaparece em instalações antigas) e a pasta `resources/programs/MarkLVII` continua saindo junto com o diretório de instalação na desinstalação

### Corrigido

- **Desinstalação apaga as configurações do Absolem e do Kloud Games**: a opção **"Apagar também meus dados e configurações"** do Kolnd Hub agora remove também `%APPDATA%\absolem` (config, memória SQLite, chave cifrada, logs e Crashpad), depois de encerrar os programas abertos pelo Hub. A desinstalação do Kloud Games passou a remover todas as pastas de configuração que o MSI não conhece: `config\` (incluindo `credentials`) dentro de `C:\Program Files\KLOUD_GAMES` — no mesmo processo elevado, sem segundo UAC —, `%LOCALAPPDATA%\LizardByte\KLOUD_GAMES` e `%ProgramData%\KLOUD_GAMES`. O laudo final ganhou a verificação "Configurações" e uma versão mais nova já instalada (código 1638) preserva as configurações existentes
- **Potência da CPU no Monitor e no HUD**: os watts do RAPL passam a usar o `timestamp` da amostra do agente elevado (que grava a 1 Hz) em vez do instante da leitura (o Monitor pode ler a 2 Hz). A mesma amostra lida duas vezes devolve a média vigente — não "—" — e não sobrescreve a referência do delta seguinte, acabando com a oscilação de ~2× o valor real. O card CPU do Monitor mostra medido ou estimado (selo discreto de origem) e o texto do card Energia deixa de chamar de estimada uma CPU medida; a plataforma continua estimada

## [1.2.2] - 2026-11-25

### Adicionado

- **Registro de uso detalhado, local e opcional**: o Hub passa a gravar eventos reais de uso (`session-start`/`session-end`, `page-view`, `app-launch`/`app-stop`, `game-launch` e exportar/importar configuração) em JSONL por dia em `%APPDATA%\kolnd-hub\logs\usage-AAAA-MM-DD.jsonl`, com retenção configurável (7/30/90 dias, padrão 30) e guarda de 2 MB por arquivo. A nova seção **Configurações → Registro de uso** mostra o resumo e a lista de eventos, permite filtrar por tipo/período, exportar JSON/CSV e limpar o histórico; a preferência `usageLog` vive no electron-store (migração 1.11.0). Nada sai da máquina: só ids, nomes exibidos, página e duração são gravados — nunca comandos, caminhos de executáveis, IPs ou tokens
- **PR automático de `Dev` para `main`** (`.github/workflows/dev-to-main-pr.yml`): todo push em `Dev` garante um PR aberto para `main`; se ele ainda não existe, é criado, e nos pushes seguintes apenas a descrição é atualizada (os commits novos entram sozinhos, porque o head do PR é a própria `Dev`). O bloco automático fica entre os marcadores `dev-to-main:auto` e o texto manual fora deles é preservado
- **Modo remoto do Kloud Games virou um fluxo completo de ZeroTier**: o clique instala a última versão pelo winget quando o ZeroTier está ausente e re-tenta ligar o modo; o tutorial do card ganhou abas **No PC (este computador)** e **No celular**, com passos simples e botões de copiar (IP do ZeroTier, ID da rede, IP local e "Copiar tudo"). O ZeroTier agora pode ser **aberto/fechado** pelo Hub com selo **Aberto / Aberto em segundo plano / Fechado** (serviço lido por `sc.exe` + GUI por `tasklist`; abrir/fechar o serviço usa UAC e relê o estado) e o card mostra o IP do ZeroTier em destaque com botão de copiar
- **Remoção de jogos em lote na Biblioteca**: modo de seleção com barra de ações (contador, selecionar todos/visíveis, limpar seleção e sair do modo), cards com `aria-pressed` e indicador de check, confirmação destrutiva em `RemoveGamesModal` (avisa que os arquivos do jogo **não** são apagados e que remover não encerra o processo em execução) e um único IPC `games:remove-many` que valida tudo-ou-nada (lista de 1 a 500 ids), grava o store **uma vez** e só então apaga ícone/capa dos removidos

### Removido

- **Dependabot**: `.github/dependabot.yml` removido do projeto; atualizações de dependências voltam a ser manuais
- **FPS e frametime removidos do app**: saíram o bloco de FPS do HUD, o card "Desempenho" do Monitor, os IPCs `fps:*`/`fps:auto-*`, o preload/tipos correspondentes e o módulo `src/main/fps/`. As sobras de instalações antigas (tarefa `KolndHubFpsAgent`, processo `KolndFpsEtw.exe` e `%ProgramData%\Kolnd Hub\fps`) são limpas no re-estágio do agente elevado de sensores (install e remove) e a presença delas marca o agente como desatualizado na UI

## [1.2.1] - 2026-11-24

### Alterado

- **JARVIS atualizado para o Mark LVII**: o Mark LVI saiu do monorepo e o Hub passou a apontar para o novo projeto em `Mark-LVII/` — bundle `resources/programs/MarkLVII/MarkLVII.exe`, script `kolnd-hub/scripts/build-mark-lvii.ps1` (PyInstaller) e migração automática das configurações salvas do Mark LVI (`MarkLVI.exe` em `resources/programs/MarkLVI` e `py main.py` em `../Mark-LVI`) para o novo executável
- **Dados do assistente sem espelho**: o Mark LVII grava `config/` (chave de API) e `memory/` ao lado do executável; o Hub não define mais `MARK_LVI_HOME`, não semeia `%APPDATA%\kolnd-hub\mark-lvi` e não lista essa pasta na desinstalação (os dados vão junto com a instalação, como antes do patch de migração)

### Removido

- Vestígios do Mark LVI: pasta do bundle antigo, referências em CI/release/`build-all.ps1`/`verify-release.ps1`, textos de desinstalação e o seed `seedMarkLviData`/`getMarkLviDataDir`

## [1.2.0] - 2026-11-24

### Adicionado

- **"Buscar jogos" na Biblioteca (Steam + Epic Games + Minecraft Launcher)**: o antigo "Importar jogos da Steam" virou uma ação única (`games:import-all`) que varre as três fontes instaladas, adiciona automaticamente o que encontra e mostra um relatório por fonte — novos, já na biblioteca, "não encontrado neste PC" e erros. A origem nova (`epic`/`minecraft`) aparece no badge do card e nos filtros, e uma fonte ausente não é erro
- **Big Picture pelo botão PS/Guide do controle**: com a janela do Hub em foco, apertar o botão PS (Xbox Guide, índice 16 da Gamepad API) abre o modo Big Picture pelo mesmo gate de configuração da topbar; sem foco nada acontece. Só a borda de pressão dispara (segurar não repete) e o estado já pressionado ao (re)armar é ignorado — sair do modo com o PS segurado não o reabre. O mapeamento das 12 ações continua proibindo o índice 16, e controles cujo driver não expõe esse índice mantêm a entrada pelo botão da topbar
- **Tensão do núcleo (Vcore) na sobreposição**: a seção **CPU** do HUD ganhou a métrica **Vcore** (`hud-cpu-voltage`, 3 casas, unidade V), lida do agente elevado de sensores (SVI2 no AMD, `IA32_PERF_STATUS` no Intel); sem leitura o valor é "—", nunca uma estimativa
- **FPS no HUD sem tarefa separada**: o coletor ETW (`KolndFpsEtw.exe --sink`) passou a rodar **dentro do agente elevado de sensores** (`KolndHubSensorsAgent`), com cópia protegida em `%ProgramData%` (ACL de Usuários: RX, SHA-256 conferido) e sink `%ProgramData%\Kolnd Hub\fps` legível por Usuários. Um único UAC instala/atualiza o agente e o FPS passa a funcionar sozinho a cada logon, sem pedir permissão por uso
- **Tempo de jogo na Biblioteca**: os cards mostram o total acumulado, o total da semana (desde segunda-feira 00:00 local) e a última vez que o jogo foi aberto; a contagem considera só jogos abertos pelo Hub (tick de 20 s, clamp de 60 s por tick) e o pendente é salvo a cada ~5 min de sessão e na saída do app
- **Favoritos e coleções de jogos**: estrela no card da Biblioteca, filtros Todos/Favoritos e seletor de coleção, seção de coleções no modal de edição (chips das existentes + criar nova, até 8 por jogo) e barra de filtros focável no Big Picture (Todos · Favoritos · Recentes + coleções), com estado vazio próprio
- **Busca, filtros e ordenação inline na Biblioteca**: busca por nome sem acento e sem diferenciar caixa, filtros de origem e coleção, alternador "Sem executável", ordenação por Nome A–Z/Z–A, Tempo de jogo e Mais recentes, contador de resultados e "Limpar filtros" — tudo em memória
- **"Continuar jogando" no Dashboard**: faixa até 6 jogos recentes (capa 2:3 quando houver, senão o ícone), com tempo relativo ("há 2 h") e clique que lança o jogo pelo Hub; some por completo quando não há histórico
- **Capa por jogo**: escolha manual de PNG/JPG/WebP (até 8 MB) no modal de edição, gravação em `%APPDATA%/kolnd-hub/game-covers/` e exibição em proporção 2:3 na grade da Biblioteca, no Big Picture e na faixa "Continuar jogando"; sem capa, o card mantém o ícone/fallback atual. Nada é baixado da internet
- **Ícones da Biblioteca recarregados ao abrir a aba**: o main revisa todos os jogos e re-extrai do executável apenas os ícones que não estão legíveis (arquivo ausente, vazio ou corrompido), garantindo que os cards fiquem preenchidos; ícones válidos — inclusive os escolhidos à mão no modal de edição — nunca são sobrescritos (IPC `games:reload-icons`)
- **Botão "Atualizar ícones" na Biblioteca**: no cabeçalho da página, re-extrai o ícone de **todos** os jogos a partir dos executáveis — o mesmo efeito de abrir cada jogo e clicar em "Restaurar ícone". Por ser ação explícita, sobrescreve também ícones escolhidos à mão; o main grava os arquivos, persiste os caminhos novos numa única escrita do store, apaga as sobras dos ícones antigos e o renderer descarta o cache para buscar as imagens novas; o toast resume atualizados/total e quantos ficaram sem ícone utilizável (IPC `games:refresh-icons`)

### Alterado

- **Aba Monitor com uma única fonte de FPS**: o card **Desempenho** lê apenas a publicação elevada (o caminho manual e a tarefa `KolndHubFpsAgent` saíram da UI); o estado e o motivo do "—" (fonte parada, amostra velha, sem alvo, sem presents) aparecem no card e no rodapé do HUD. Os IPCs `fps:*` e `fps:auto-*` e o preload continuam compatíveis
- **Agente de sensores marcado como desatualizado também sem o coletor de FPS**: `DriverStatusInfo.outdated` passa a considerar a ausência/divergência do `KolndFpsEtw.exe` estagiado, então o botão **"Atualizar leitura elevada"** reaparece mesmo com o sink de sensores fresco
- **Benchmark e teste de estresse de CPU usam 100% da CPU**: o benchmark mantém as cinco cargas, as três repetições e a escala, mas agora os processos de cada fase aquecem as cargas e começam a medir juntos (barreira de início), eliminando a cauda em que o multi rodava com menos núcleos no fim; o teste de estresse deixou de limitar a carga a ~80% de cada núcleo e passou a rodar carga contínua em um processo por núcleo lógico, com a mesma mecânica do CPU-Z. A interface continua respondendo porque os processos de carga rodam em prioridade abaixo da normal, e a aba Meu PC → Benchmark explica isso no texto
- **Kloud Games atualizado para o Sunshine v2026.1123.40502**: mantendo a identidade visual e o frontend do Kolnd Hub, o fork recebeu os encoders legados **MPEG-2/H.263+**, a opção **resolução máxima de stream**, captura **ScreenCaptureKit** e **VideoToolbox v2** no macOS, correções de input/portal/multiseat no Linux, a migração das dependências para **CPM** e a atualização de libvirtualhid/moonlight-common-c/nvapi; a opção de doações continua removida
- **Suíte unitária elevada a toda a lógica testável**: Vitest passou a cobrir `src/main` (incl. os 16 módulos de `ipc/`), `src/shared`, o contrato de `src/preload`, `renderer/src/lib` e `renderer/src/hooks` — 1.893 testes passando, com `src/main` em 93,8% de linhas, `src/shared` 98,1%, `preload` 100%, `renderer/lib` 99,0% e `renderer/hooks` 99,6%; `jsdom` entrou como devDependency só para os hooks de DOM e os limiares do `vitest.config.ts` subiram para os números reais (≥90% no main, ≥95% em shared/preload/lib, ≥96% em hooks)
- **Acesso remoto passou a usar ZeroTier no lugar do Tailscale**: a seção **Configurações → Acesso remoto** e o **Modo remoto** do card do Kloud Games detectam o CLI oficial (`zerotier-cli -j info`/`-j listnetworks`), mostram o endereço atribuído pela rede, separam os IPs da VPN dos da LAN pelo adapter/`assignedAddresses` e instalam/abrem o ZeroTier por ação explícita (`winget` e GUI oficial); ingressar na rede continua sendo feito no app/painel do ZeroTier (IPCs `remote:install-zerotier`/`remote:open-zerotier`, motivos `zerotier-missing`/`zerotier-disconnected`)

### Removido

- **OpenOffice removido por completo**: saíram a página do escritório isométrico, o card do grupo Inteligência Artificial, o item da topbar e do mega menu, a seção **Configurações → OpenOffice**, todos os canais IPC `office:*`, o instalador/ponte do plugin do OpenCode, os contratos compartilhados (`src/shared/office*`), as chaves `officeDepartments`/`officeAvatars` do electron-store (a migração 1.10.0 virou no-op) e os testes unitários/e2e correspondentes

### Corrigido

- **FPS não aparecia no overlay**: nesta máquina não existia tarefa de FPS nem sink `%ProgramData%\Kolnd Hub\fps`, então o HUD só tinha o caminho manual (que nunca rodou). O coletor agora é filho do agente de sensores, encerra junto com ele (stop-file + kill por linha de comando) e o instalador apaga a tarefa legada se ela existir
- **Falha do coletor de FPS não impede mais instalar os sensores**: a preparação do `KolndFpsEtw.exe` é best-effort; se ela falhar, o agente é instalado sem FPS, a UI mostra um aviso não fatal (não marca erro) e o botão "Atualizar leitura elevada" continua disponível para tentar de novo. O `--stop` do modo sink foi coberto por teste de processo real, saindo com `reason=stop-file`
- **Teste de estresse sem travar o Hub e sem deixar processos para trás**: a carga saiu das threads internas do app e passou a usar processos separados; parar, cancelar, a vigilância da interface (10 s sem resposta) e o fechamento do Hub encerram todos os processos na hora, e o checksum de integridade continua verificando a computação a cada meio segundo
- **Travamento do mouse/PC ao abrir o Hub** (pior com jogo em fullscreen, ex.: Valorant): a listagem de processos do sistema virou **assíncrona** e roda num **único** processo PowerShell persistente por sessão (com cache de 5 s e uma consulta em voo) — antes cada consulta levava ~5 s **bloqueando o event loop** e um `powershell.exe` novo era criado a cada 5 s. A lista de inicialização também saiu do caminho da tela de loading, o seed do Mark LVI e o reparo de ícones passaram a rodar **depois** da janela abrir e as páginas/painéis do renderer entram por **code splitting** (chunk inicial de 1.334 KB → 649 KB)

## [1.1.0] - 2026-11-18

Primeira versão com a numeração alinhada às tags (`v1.1.0`). Reúne o que estava em `[Não lançado]` e o que foi bumpado internamente como `1.2.0`, `1.3.0` e `1.4.0` — numeração que nunca teve tag nem release própria (ver [Notas](#notas)). Conteúdo acumulado desde a 1.0.0 (`c110ca62`), passando pelos bumps internos `1ec3dffe`, `67f654c9` e `3454e458`.

### Adicionado

- **Intervalo de atualização do monitor**: seletor na aba **Meu PC → Monitor** (0,1 s a 2,0 s, padrão 0,5 s) aplicado ao polling único de sensores que alimenta a aba e o **HUD**; o valor é persistido em `hwmonIntervalMs` no electron-store e normalizado no main (IPC `hwmon:get-interval`/`hwmon:set-interval`). Abaixo de ~0,6 s a coleta completa não cabe no período — o Hub atualiza o mais rápido que consegue, sem sobrepor leituras
- **Atualização pelo próprio app**: a cada abertura o Hub consulta a release estável mais recente no GitHub (`/releases/latest`) e mostra o banner **"Nova atualização disponível"** quando a tag `vX.Y.Z` é mais nova que `app.getVersion()` (comparação **SemVer**; tag fora do formato é ignorada); o download do Setup tem progresso e cancelamento, **exige o digest SHA-256 publicado na Release** (release sem hash só oferece a página) e confere a assinatura Authenticode antes de executar — `NotSigned` é aceito porque o projeto não assina código, mas assinatura quebrada/ilegível é recusada; o hash é recalculado imediatamente antes do `spawn` (proteção contra troca do arquivo em disco); ao final o instalador é aberto e o Hub encerra (IPC `updates:check`/`install`/`cancel` + evento `update:progress`)
- **Acesso remoto (Tailscale)** em Configurações: status do Tailscale e das interfaces, IP público consultado só por clique (com classificação NAT/CGNAT), teste das portas TCP do Moonlight, instalação via `winget` e abertura do painel para parear o PIN — tudo validado no renderer; nova chave `remoteAccess` no electron-store (migração 1.8.0)
- **Desinstalação pelo app**: botões "Desinstalar Kloud Games" (via `msiexec /x {ProductCode}`, elevado por UAC) e "Desinstalar Kolnd Hub" (desinstalador NSIS per-user) em Configurações → "Zona de perigo", com confirmação digitada, saídas honestas para instalação quebrada, matriz de erros e casos de borda dos fluxos (`15f6d9ab`, `b665ad5a`, `7e4f9898`)
- **Modo Big Picture** (interface fullscreen para gamepad/TV, estilo Steam Big Picture):
  - Detecção e identificação de controles (Vendor/Product) com perfis Xbox/PlayStation/Switch/genérico (`src/renderer/src/lib/gamepad/`)
  - Persistência no electron-store (chaves `gamepad` e `bigPicture`, esquema versionado com migração `'1.4.0'`) e IPCs `gamepad:*` / `bigpicture:*`
  - Shell fullscreen (`window:set-fullscreen`) com botão Big Picture na barra lateral e home em trilho (Jogos / Ferramentas / Controle / Sair)
  - Navegação por gamepad (foco espacial 2D, repetição de tecla, SFX via Web Audio, teclado de cortesia)
  - Seção Configurações → Big Picture com auto-mapeamento ("pressione qualquer botão") e ajuste manual com detecção de conflito
  - Gate de primeira execução: sem controle configurado, o setup abre antes da home
  - Transição cinematográfica de entrada (com skip por qualquer input e `prefers-reduced-motion`)
  - Hot connect/disconnect em tempo real, responsividade de 1280 px a 4K e acessibilidade (roles/aria/foco visível/reduced-motion)
  - Encerrar processo de jogo a partir do painel e `useGamesRunning`
- **Jogo personalizado**: adicionar jogo via seletor de `.exe` (nome formatado a partir do arquivo, ícone extraído do executável, IPC `games:add-custom` com id determinístico) (T8)
- **Edição de jogos** na Biblioteca: renomear, trocar/restaurar ícone (PNG/JPG/WebP), trocar `.exe`, selo ".exe não encontrado" (IPC `games:check-exes`) e remoção com confirmação (T9)
- **Autostart do Kloud Games**: preferência "Iniciar Kloud Games junto com o Hub" nas Configurações (electron-store, migração `'1.3.0'`, IPCs `prefs:get`/`prefs:set`); avaliada uma única vez por sessão, nunca na primeira execução (T10)
- IPC `dialog:pick-path` passa a aceitar título opcional
- **Manutenção do PC** na UI: atualização de programas via `winget` (listagem com parsing posicional/JSON, seleção em lote com estado indeterminado, fila sequencial, cancelamento e erro por item que não aborta a fila) (T3/T4)
- **Limpeza de arquivos temporários**: apenas `%TEMP%`, `%LOCALAPPDATA%\Temp` e `C:\Windows\Temp`, mais antigos que 24h, ignorando symlinks (T5)
- **Biblioteca de jogos**: IPC `games:*` com persistência no electron-store (migração `'1.2.0'`) e página própria (T6)
- **Importação de jogos da Steam**: detecção via registro/layout padrão, parsing de `libraryfolders.vdf`/`appmanifest`, filtro de ferramentas/redistribuíveis, localização do executável, ícone extraído, deduplicação por `steamAppId` e id determinístico (T7)
- **Instalação do Kloud Games endurecida**: pula reinstalação, `/norestart`, log, verificação pós-instalação e erros claros (T1)
- **Hub detecta/instala o Kloud Games automaticamente ao abrir** (via MSI embutido, silencioso) (`88d3393c`)
- Infraestrutura de qualidade: Vitest, ESLint, Prettier e CI (GitHub Actions em `windows-latest`), helper `commandLine`
- **Log persistente do Hub** com rotação (5 MB × 2) e redação mínima de comandos/segredos, em `%APPDATA%\kolnd-hub\logs\kolnd-hub.log` (`b1b697b3`)
- **Crash reporting local** — minidumps em `%APPDATA%\kolnd-hub\Crashpad` e handlers de exceção não capturada / rejeição não tratada; nada é enviado para fora da máquina (`a95ff463`)
- **Exportação de diagnóstico sanitizado** para a área de transferência (Configurações) (`a00117cd`)
- **Validação de comandos**: IPC `command:validate` com avisos inline nas Configurações (`cbe46979`)
- `npm run verify` (typecheck → lint → format:check → testes) como gate pré-commit único, e `npm run verify:build` (verify + build) (`7e01ef36`)
- **Testes do electron-store**: config corrompido, migração de schema e store indisponível (`1f0b1f9f`); relatório e limiar de cobertura Vitest+V8 (informativo) (`a7dc582b`)
- Documentação: `docs/RELEASE.md` (checklist de release passo a passo), seção "Desinstalação" nos READMEs, `AGENTS.md` do Hub e `docs/architecture.md` (`730f27d3`, `6bccba45`, `317d4400`, `702bec45`)

### Alterado

- **Versão unificada**: `kolnd-hub/package.json` é a fonte única — o rodapé da UI renderiza `__APP_VERSION__` (via `define` no `electron.vite.config.ts`), o instalador passa a ter nome explícito `Kolnd Hub Setup ${version}.exe` (`artifactName` em `electron-builder.yml`) e o CI falha se `v1.0.0` reaparecer em `src/` (`cd433115`)
- `build-installer.bat` lê a versão de `package.json` em runtime (fallback genérico, sem versão fixa) (`e7e9bf3b`)
- `kloud-games.paths.json` movido para `%APPDATA%\kolnd-hub` (userData) com migração automática da cópia antiga (`1e06b5d7`)
- Status do Kloud Games sem escrita a cada chamada e `tasklist` assíncrono com cache TTL (`6004979c`)
- CI passa a disparar também na branch `Dev` (`54f205bb`); repositório agora **público** (CodeQL gratuito e verde) (`a6554b94`); audit informativo, Dependabot e CodeQL no CI (`7608e74e`)
- Código formatado com Prettier e LF forçado via `.gitattributes` (`a9e58081`)
- Estrutura de orquestração de tarefas para desenvolvimento assistido (pasta `gerente/`, `edb86085`)
- Store passa a ser a fonte da configuração do controle e do modo Big Picture (migração `'1.4.0'`; clientes antigos aplicam as migrações pendentes em ordem)
- Página "Biblioteca" renomeada para **Ferramentas** (T2)
- Defaults genéricos em `apps.ts` (`cdd2a597`); READMEs com nota sobre a branch `Dev` (`6b332af2`)

### Removido

- Diretório `Sunshine/` e snapshots do `deepseek-harness` do repositório (projeto consolidado no repo pessoal) (`9538de6b`, `156b113a`)

### Corrigido

- `build-installer.bat` garante o Node.js no PATH antes de invocar `npm` (`280fadfc`)

### Segurança

- **Helper de FPS protegido**: a tarefa `KolndHubFpsAgent` (`ONLOGON`/`HIGHEST`) passou a executar o binário em `%ProgramData%\Kolnd Hub\fps\bin`, criado pelo processo elevado com ACL explícita (SYSTEM/Administradores `F`, Usuários só `RX`, sem herança) e **SHA-256 conferido no destino** — antes o `.exe` ficava em `%APPDATA%`, onde qualquer processo do usuário podia substituí-lo e ganhar Administrador no próximo logon
- **Elevação sem arquivo em `%APPDATA%`**: os scripts elevados (instalar/remover o agent e iniciar a medição) vão por `powershell.exe -EncodedCommand` (UTF-16LE/base64); não existe mais `.ps1` gravado em diretório gravável pelo usuário entre a gravação e o clique no UAC
- **FPS automático é opt-in**: a tarefa no logon deixou de ser instalada na primeira execução — a ativação (1 UAC explícito) fica na aba **Monitor**
- Janela principal bloqueia navegação externa (`will-navigate`) (`620858c1`)
- `requestSingleInstanceLock`: a segunda instância restaura a janela existente em vez de subir outro processo/tocar no disco (`3751ca35`)

## [1.0.0] - 2026-11-11

Commit: `c110ca62`. Versão inicial registrada neste repositório. Sem tags git — hash citado como referência.

### Adicionado

- **Kolnd Hub** — aplicativo desktop (Electron) para iniciar, parar e monitorar os programas do ecossistema Kolnd: dashboard, bandeja do sistema, configurações e primeira execução guiada
- Instalador único **NSIS per-user** (`Kolnd Hub Setup <versao>.exe`), sem exigir administrador, com Python (winget) e MSI do Kloud Games instalados de forma elevada na primeira execução
- Monorepo: `kolnd-hub/` (o app), `Mark-LVI/` (assistente JARVIS), `kloud-games/` (servidor Sunshine-like), `build-installer.bat` (build completo: MSI → instalador) e `.github/workflows/ci.yml`
- READMEs gerais e notas sobre a branch `Dev`

**Nota honesta:** a 1.0.0 é uma importação de um projeto que já existia fora deste git — o histórico anterior (antes de `c110ca62`) não está disponível para reconstrução.

## Notas

- **Tags e releases**: o repositório tem as tags `v1.0`, `v1.1`, `v1.2`, `v1.2.1`, `v1.2.2` e `v1.3` — todas com GitHub Release publicada e o instalador `Kolnd Hub Setup <versao>.exe` anexado — e a pré-release `v1.1.0-beta`. As seções históricas continuam citando **hashes de commit** em vez de links de comparação; a partir da `v1.3` o link `compare` pode ser adicionado.
- **Numeração interna (1.2.0–1.4.0)**: antes de existirem tags, o `package.json` foi bumpado internamente para `1.2.0`, `1.3.0` e `1.4.0` (a `1.1.0` foi pulada). Nenhuma dessas versões teve tag ou release própria; todo o conteúdo foi consolidado na `1.1.0` para alinhar a versão do app à tag. Instaladores gerados nessa fase se identificam como `1.4.0` e, pela comparação **SemVer** do updater, não recebem a oferta da `1.1.0` — é preciso instalar o Setup `1.1.0` manualmente.
- **Datas**: correspondem ao commit de bump no `package.json`, não a uma publicação de instalador; a geração e a publicação do artefato são passos separados (ver `docs/RELEASE.md`).
- **Licenças**: o código do Kolnd Hub (`kolnd-hub/`) é MIT (ver `kolnd-hub/package.json`) e o Absolem (`Absolem/`) também é MIT (ver `Absolem/LICENSE`). Os demais componentes têm licenças próprias: `kloud-games/` é GPL-3.0 (fork do Sunshine da LizardByte) e os binários de terceiros embarcados em `resources/` mantêm suas licenças originais (PresentMon 2.6.0 em `resources/fps/COPYING`, PawnIO em `resources/pawnio/COPYING`). Veja a seção **Licenças** do README raiz. A tarefa 11-11.5 (NOTICE no instalador) está pendente.
- **Conteúdo reconstruído de archaeologia de git** (`git log` + diffs de `package.json`); as versões antigas não tinham notas oficiais para confrontar — por isso **a revisão do usuário é etapa obrigatória** (T4) antes de tratar este arquivo como fonte definitiva das release notes.

## Como manter

Toda PR/commit relevante adiciona uma entrada em **[Não lançado]**, agrupada pelo tipo (Adicionado / Alterado / Corrigido / Removido / Segurança). No bump de versão, a seção vira `## [X.Y.Z] - AAAA-MM-DD` e **[Não lançado]** recomeça vazio. Versionamento segue SemVer: quebra de compatibilidade → MAJOR; recurso novo compatível → MINOR; correção → PATCH.
