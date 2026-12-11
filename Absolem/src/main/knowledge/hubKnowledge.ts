/**
 * Base de conhecimento do Kolnd Hub para o Absolem (task 35).
 *
 * Fonte da verdade: README raiz, `kolnd-hub/README.md`, `docs/architecture.md`,
 * `CHANGELOG.md` e as telas reais do Hub. Nada aqui é deduzido: recurso que não
 * está documentado deve ser respondido como "não documentado". Cada seção tem
 * `body` curto (≤ 600 caracteres) para caber no orçamento de resposta do
 * `hub_help`; o bloco compacto do prompt vem de `buildHubOverview()`.
 */

export const HUB_KNOWLEDGE_VERSION = '1.5.0'
export const HUB_KNOWLEDGE_LAST_UPDATED = '2026-12-10'

export interface HubKnowledgeSection {
  readonly id: string
  readonly title: string
  readonly body: string
  /** Termos de busca (não vão para o modelo). */
  readonly keywords: readonly string[]
}

export interface HubKnowledgeTopic {
  readonly id: string
  readonly title: string
}

export interface HubKnowledgeSearchResult {
  /** Seções que casaram com a busca (até `limit`), sem `keywords`. */
  readonly sections: HubKnowledgeTopicBody[]
  /** Bloco compacto sempre presente no prompt. */
  readonly overview: string
  /** Todos os tópicos disponíveis — usado quando não há resultado. */
  readonly topics: readonly HubKnowledgeTopic[]
}

export interface HubKnowledgeTopicBody extends HubKnowledgeTopic {
  readonly body: string
}

export interface HubKnowledgeSearchOptions {
  /** Quantidade máxima de seções devolvidas (padrão 2). */
  readonly limit?: number
}

/** Ordem fixa das 20 seções. */
export const HUB_KNOWLEDGE_SECTIONS: readonly HubKnowledgeSection[] = [
  {
    id: 'visao-geral',
    title: 'Visão geral',
    body:
      'O Kolnd Hub é a central de controle do ecossistema Kolnd no Windows. ' +
      'A barra superior inclui Ferramentas, Biblioteca, Chat, Meu PC, Absolem (com o Organizador) e Configurações. ' +
      'Em Ferramentas ficam os cards dos programas (Absolem e Kloud Games), com iniciar, parar, detalhes e logs. ' +
      'O X da janela esconde o Hub na bandeja; para encerrar de verdade use Mais > Encerrar Hub ou Sair na bandeja. ' +
      'O Absolem é distribuído junto com o Hub e o Kloud Games é instalado pelo MSI embutido.',
    keywords: ['kolnd hub', 'o que é o hub', 'visão geral', 'páginas', 'bandeja', 'tray', 'começar']
  },
  {
    id: 'ferramentas',
    title: 'Ferramentas',
    body:
      'Página Ferramentas: cards dos programas gerenciados — Absolem (assistente de IA embutido em ' +
      'resources/programs/Absolem) e Kloud Games (servidor de streaming em %ProgramFiles%\\KLOUD_GAMES). ' +
      'Cada card tem Iniciar/Parar, status, PID e logs ao vivo; clique no card para ver detalhes e abrir a pasta. ' +
      'O botão de logs mostra a saída do processo. Abrir o Kloud Games sempre pede UAC. ' +
      'O Mark LVII foi removido e não é mais distribuído; instalações antigas podem manter a pasta até reinstalar.',
    keywords: [
      'ferramentas',
      'dashboard',
      'absolem',
      'kloud games',
      'card',
      'iniciar',
      'parar',
      'logs',
      'pid',
      'programas',
      'mark lvii'
    ]
  },
  {
    id: 'biblioteca',
    title: 'Biblioteca',
    body:
      'Página Biblioteca: reúne jogos da Steam, Epic Games e Minecraft Launcher (ou qualquer .exe), ' +
      'com ícone extraído do executável e capa opcional. Dá para buscar por nome sem acento, filtrar por origem, ' +
      'favoritos e coleções, ordenar por nome, tempo de jogo ou mais recentes, e ver tempo total, da semana e ' +
      'última abertura. A remoção em lote pede confirmação e não apaga os arquivos do jogo nem encerra o processo. ' +
      '"Buscar jogos" varre as três lojas e mostra um relatório por fonte.',
    keywords: [
      'biblioteca',
      'jogos',
      'steam',
      'epic',
      'minecraft',
      'capa',
      'favoritos',
      'coleções',
      'tempo de jogo',
      'remover jogos',
      'buscar jogos'
    ]
  },
  {
    id: 'meu-pc',
    title: 'Meu PC',
    body:
      'Página Meu PC: abas Inicialização (programas que abrem com o Windows, com importância e remoção), ' +
      'Tela (resolução e escala), Atualizações de apps do Windows via winget (cache de 10 min; não é a ' +
      'atualização do próprio Hub), ' +
      'Limpeza (temporários com mais de 24 h), Memória (uso, cache/standby, top processos, liberar RAM e ' +
      'otimização automática opcional), Benchmark de CPU e Monitor de hardware (CPU/GPU, temperaturas, energia e HUD). ' +
      'A parte de energia aparece como card dentro do Monitor, não como aba separada.',
    keywords: [
      'meu pc',
      'inicialização',
      'startup',
      'tela',
      'resolução',
      'escala',
      'atualizações',
      'winget',
      'limpeza',
      'memória',
      'ram',
      'benchmark',
      'monitor',
      'energia'
    ]
  },
  {
    id: 'hud',
    title: 'HUD',
    body:
      'O HUD é uma sobreposição sempre visível sobre o jogo, ligada e desligada pelo atalho global padrão ' +
      'Shift+Insert (pode ser trocado na aba Monitor). Mostra CPU/GPU, temperaturas, energia e FPS do app em ' +
      'primeiro plano; a captura de FPS usa o PresentMon embutido e pede um UAC na primeira vez. ' +
      'A posição fica no canto superior esquerdo, com largura (180–560 px) e escala (compacta, normal, grande) ' +
      'ajustáveis. Sem leitura, o valor aparece como "--", nunca estimado.',
    keywords: [
      'hud',
      'overlay',
      'sobreposição',
      'atalho',
      'shift+insert',
      'fps',
      'temperatura',
      'posição',
      'escala',
      'largura'
    ]
  },
  {
    id: 'acesso-remoto',
    title: 'Acesso remoto',
    body:
      'Acesso remoto: o caminho recomendado é Kloud Games + ZeroTier + Moonlight, para jogar fora de casa sem ' +
      'abrir portas no roteador. Em Configurações > Acesso remoto o Hub detecta o ZeroTier, mostra o endereço da ' +
      'rede, instala pelo winget por ação explícita, checa as portas TCP do Moonlight (47984, 47989, 48010) e ' +
      'consulta o IP público só no clique. O pareamento é feito digitando o PIN do Moonlight no painel do ' +
      'Kloud Games. É Windows-only e o Hub não guarda credenciais do ZeroTier.',
    keywords: [
      'acesso remoto',
      'remoto',
      'zerotier',
      'moonlight',
      'streaming',
      'jogar fora',
      'vpn',
      'pareamento',
      'pin',
      'portas'
    ]
  },
  {
    id: 'primeira-execucao',
    title: 'Primeira execução',
    body:
      'Primeira execução: sem o marcador %APPDATA%\\kolnd-hub\\first-run-complete.flag, o Hub mostra a tela de ' +
      'instalação com as etapas Verificação de dependências, Python, Kloud Games, Programas e Finalização. ' +
      'Python é instalado via winget se faltar. O Kloud Games vem do MSI embutido e a instalação é elevada via UAC, ' +
      'com assistente visível; se você negar ou falhar, o Hub continua funcionando e o MSI fica disponível para ' +
      'instalação manual. Nas próximas aberturas o app vai direto para Ferramentas.',
    keywords: [
      'primeira execução',
      'first run',
      'instalar kloud games',
      'instalação kloud games',
      'instalo',
      'instalei',
      'instalou',
      'instalar',
      'python',
      'winget',
      'msi',
      'uac',
      'dependências'
    ]
  },
  {
    id: 'configuracoes',
    title: 'Configurações',
    body:
      'Página Configurações: seções Ao abrir o Hub (iniciar Kloud Games junto, iniciar o Hub com o Windows), ' +
      'Notificações, Acesso remoto, Gerenciador de títulos (comando, diretório de trabalho, executar ' +
      'via shell, reiniciar se cair e logs por app), Diagnóstico, Registro de uso, Backup e restauração e Zona de ' +
      'perigo. "Salvar alterações" grava no config.json; "Resetar tudo" volta aos valores atuais. Caminhos aceitam ' +
      '%VAR%, valores absolutos e relativos à instalação do Hub.',
    keywords: [
      'configurações',
      'settings',
      'comandos',
      'diretório',
      'shell',
      'backup',
      'importar',
      'exportar',
      'resetar'
    ]
  },
  {
    id: 'desinstalacao',
    title: 'Desinstalação',
    body:
      'Desinstalação: em Configurações > Zona de perigo há "Desinstalar Kloud Games" e "Desinstalar Kolnd Hub"; ' +
      'as duas exigem confirmação digitada. Por padrão, %APPDATA%\\kolnd-hub e %APPDATA%\\absolem são preservados ' +
      'e o diretório de instalação é removido. A opção "Apagar também meus dados e configurações" é irreversível e ' +
      'apaga as duas pastas. O backup é manual, opcional e cobre só %APPDATA%\\kolnd-hub; copie %APPDATA%\\absolem ' +
      'à parte. Em npm run dev o botão do Hub fica desabilitado.',
    keywords: [
      'desinstalar',
      'desinstalo',
      'desinstalação',
      'remover',
      'apagar dados',
      'backup',
      'zona de perigo',
      'irreversível',
      'preservar dados'
    ]
  },
  {
    id: 'privacidade-seguranca',
    title: 'Privacidade e segurança',
    body:
      'Privacidade e segurança: o Hub não tem telemetria e nada é enviado para fora da máquina. Configuração, ' +
      'biblioteca, logs e ícones ficam em %APPDATA%\\kolnd-hub; o Absolem guarda dados em %APPDATA%\\absolem e a ' +
      'chave do Gemini é cifrada no PC com DPAPI (safeStorage) em secrets.bin. O registro de uso é local e opcional ' +
      '(só ids, nomes, página e duração). O diagnóstico copiado é sanitizado. O instalador e o MSI podem disparar ' +
      'UAC; sem assinatura de código o SmartScreen pode alertar.',
    keywords: [
      'privacidade',
      'segurança',
      'telemetria',
      'dados',
      'dpapi',
      'chave',
      'gemini',
      'secrets',
      'logs',
      'local'
    ]
  },
  {
    id: 'problemas-comuns',
    title: 'Problemas comuns',
    body:
      'Problemas comuns: se o app não abre, confira o card e os logs; "Diretório não encontrado" pede revisar o ' +
      'Diretório de trabalho em Configurações; jogo que não aparece na Biblioteca pode ser buscado por "Buscar jogos" ' +
      'ou adicionado pelo .exe; HUD ausente costuma ser atalho em uso (troque na aba Monitor) ou captura de FPS sem ' +
      'permissão; Kloud Games sem Moonlight pede conferir o MSI, o UAC e as portas; UAC negado não bloqueia o Hub. ' +
      'Os logs ficam em %APPDATA%\\kolnd-hub\\logs.',
    keywords: [
      'problema',
      'erro',
      'não abre',
      'nao abre',
      'não aparece',
      'hud ausente',
      'uac',
      'moonlight',
      'portas',
      'logs',
      'solução',
      'diretório não encontrado',
      'diretorio nao encontrado',
      'comando não encontrado',
      'não foi possível iniciar'
    ]
  },
  {
    id: 'limites',
    title: 'Limites',
    body:
      'Limites e capacidades no Hub: sob pedido, o Absolem opera o Hub pelo controle local — ' +
      'status; updates.check e instalação com confirmação; apps e jogos; ' +
      'páginas e Configurações; Big Picture, HUD, foco, RAM, sensores e tela; biblioteca; energia ' +
      'agendada; Organizador completo (tarefas, frentes, marcos, plano, revisões). ' +
      'Destrutivas pedem confirmação; Chat, desinstalação e comando arbitrário nunca. Sem o controle ' +
      '(canal ausente neste processo), oriente iniciar pelo Hub com instâncias fora dele fechadas; ' +
      'a elevação UAC pode descartar o env do lançamento (logs [hubControl]/[control]).',
    keywords: [
      'limites',
      'limitações',
      'limitacoes',
      'não faz',
      'não pode',
      'confirmação',
      'inventar',
      'documentado',
      'segurança',
      'controle do hub',
      'hub_control',
      'o que você pode fazer',
      'capacidades',
      'updates.check'
    ]
  },
  {
    id: 'chat',
    title: 'Chat (Go Live)',
    body:
      'Chat (Go Live): a página Chat carrega golive.nemtudo.me/groups num webview de sessão própria ' +
      '(persist:golive), com Voltar/Recarregar/Início e estados de carregamento/erro. Microfone, câmera, ' +
      'compartilhamento de tela (tela primária) e tela cheia só valem para a origem do site; o login pelo Discord ' +
      'roda dentro do Chat. A sessão e a posição do site sobrevivem à troca de aba; sair da página encerra a sala. ' +
      'Links externos e target=_blank abrem no navegador padrão; downloads são cancelados e o site não acessa ' +
      'window.api. Site de terceiros: pode mudar ou exigir anti-bot.',
    keywords: [
      'chat',
      'go live',
      'golive',
      'discord',
      'webview',
      'ao vivo',
      'transmissão',
      'transmissao',
      'live',
      'sala',
      'câmera',
      'camera',
      'compartilhar tela',
      'stream',
      'chat não carrega',
      'login do discord'
    ]
  },
  {
    id: 'notificacoes-titulos',
    title: 'Notificações e Gerenciador de títulos',
    body:
      'Notificações e Gerenciador de títulos: em Configurações, "Notificar quando um programa parar ' +
      'inesperadamente" usa a notificação do Windows; o clique traz o Hub de volta. No Gerenciador de títulos, ' +
      'cada app tem Comando, Diretório de trabalho (aceita %VAR%, caminho absoluto ou relativo), "Executar via ' +
      'shell (cmd.exe)", "Reiniciar automaticamente se cair" (máx. 3 tentativas a cada 10 min) e "Gravar logs em ' +
      'arquivo para este app" (%APPDATA%\\kolnd-hub\\logs\\<appId>.log, rotação em 1 MB e 2 arquivos). "Abrir ' +
      'pasta de logs" fica no detalhe do app.',
    keywords: [
      'notificação',
      'notificacao',
      'notificações',
      'notification',
      'aviso',
      'programa parou',
      'parou inesperadamente',
      'gerenciador de títulos',
      'gerenciador de titulos',
      'título',
      'titulo',
      'reiniciar se cair',
      'auto restart',
      'logs do app',
      'gravar logs',
      'pasta de logs',
      'shell',
      'diretório de trabalho',
      'diretorio de trabalho'
    ]
  },
  {
    id: 'registro-diagnostico',
    title: 'Registro de uso e Diagnóstico',
    body:
      'Registro de uso e Diagnóstico: o registro é local e opcional, um JSONL por dia em ' +
      '%APPDATA%\\kolnd-hub\\logs\\usage-AAAA-MM-DD.jsonl, com sessões, páginas, programas/jogos abertos, ' +
      'exportar/importar config e duração. Retenção de 7, 30 (padrão) ou 90 dias, limite de 2 MB; ver, filtrar, ' +
      'exportar JSON/CSV e limpar em Configurações > Registro de uso. Nunca grava comandos, caminhos, IPs, URL, ' +
      'token ou título de janela. O Diagnóstico copia para a área de transferência um relatório sanitizado ' +
      '(versões, contagens e últimas linhas de log), sem comandos, caminhos ou nomes de jogos.',
    keywords: [
      'registro de uso',
      'usage',
      'histórico',
      'historico',
      'eventos',
      'diagnóstico',
      'diagnostico',
      'diagnostic',
      'copiar diagnóstico',
      'copiar diagnostico',
      'suporte',
      'jsonl',
      'csv',
      'retenção',
      'retencao',
      'limpar histórico',
      'sem resumo disponível',
      'não foi possível salvar'
    ]
  },
  {
    id: 'backup-restauracao',
    title: 'Backup e restauração',
    body:
      'Backup e restauração: em Configurações, "Exportar configuração" gera um JSON com apps, biblioteca, ' +
      'importâncias e preferências; "Importar configuração" mostra a prévia (apps/jogos e seções recusadas), ' +
      'substitui a configuração atual após confirmação e faz um backup automático antes, indicando o caminho. O ' +
      'arquivo contém comandos e caminhos: não compartilhe. Na desinstalação, "Fazer backup dos meus dados" copia ' +
      '%APPDATA%\\kolnd-hub para Documentos\\KolndHub-Backup-AAAAMMDD-HHmmss, sem sobrescrever backups antigos, e ' +
      'não inclui %APPDATA%\\absolem. Os dados são preservados por padrão.',
    keywords: [
      'backup',
      'restauração',
      'restauracao',
      'restaurar',
      'exportar configuração',
      'exportar configuracao',
      'importar configuração',
      'importar configuracao',
      'json',
      'migrar pc',
      'copiar dados',
      'backup automático',
      'seções recusadas',
      'secoes recusadas',
      'backup dos dados',
      'kolndhub-backup'
    ]
  },
  {
    id: 'temas',
    title: 'Temas',
    body:
      'Temas: o Kolnd Hub não tem seletor de tema documentado; a personalização visual documentada é a do ' +
      'Absolem, na aba Aparência (presets, estilo, roupa, acessórios, partículas, posição e tamanho do overlay). ' +
      'Lá, "Exportar tema…" gera o JSON do tema vigente e a importação valida o arquivo. A v1 do Absolem não tem ' +
      'temas claros. Se a pergunta for sobre mudar as cores do Hub, responda que isso não está documentado.',
    keywords: [
      'tema',
      'temas',
      'aparência',
      'aparencia',
      'theme',
      'cores',
      'personalizar',
      'claro',
      'escuro',
      'dark',
      'light',
      'estilo',
      'preset',
      'avatar'
    ]
  },
  {
    id: 'atalhos-requisitos',
    title: 'Atalhos e requisitos',
    body:
      'Atalhos e requisitos: Shift+Insert liga/desliga o HUD do Hub (trocável na aba Monitor); no Absolem, ' +
      'Control+Alt+A mostra/oculta o overlay, Control+Alt+Space inicia a voz e Control+Alt+P pausa/retoma ações. O ' +
      'clique esquerdo na bandeja do Absolem alterna o overlay; o menu dela tem Abrir Overlay, Configurações e ' +
      'Sair. Na bandeja do Hub, o menu tem Abrir Kolnd Hub e Sair. Requisitos: Windows 10/11 x64, internet para ' +
      'atualizações e recursos opcionais (Gemini, winget, ZeroTier); não há build ARM64, Linux ou macOS. O Kloud ' +
      'Games pede UAC a cada abertura e o Hub pode pedir UAC na primeira execução.',
    keywords: [
      'atalho',
      'atalhos',
      'teclado',
      'shortcut',
      'shift+insert',
      'hud',
      'control+alt+a',
      'control+alt+space',
      'control+alt+p',
      'requisitos',
      'requirements',
      'windows 10',
      'windows 11',
      '64 bits',
      'arm64',
      'linux',
      'macos',
      'internet',
      'atalho em uso',
      'bandeja'
    ]
  },
  {
    id: 'instalacao-atualizacao',
    title: 'Instalação e atualização',
    body:
      'Instalação e atualização: o instalador NSIS "Kolnd Hub Setup <versão>.exe" é por usuário e não exige ' +
      'administrador; o Absolem vai embutido, sem instalador próprio. A cada abertura o Hub consulta a release ' +
      'estável do GitHub, compara por SemVer e pode mostrar "Nova atualização disponível". Pelo Absolem, dá ' +
      'para verificar com hub_control updates.check e instalar com confirmação (hub_control_destructive). ' +
      'Isso é diferente da aba Meu PC > Atualizações (winget de apps do Windows). Atualizar preserva ' +
      '%APPDATA%\\kolnd-hub; sem assinatura de código, o SmartScreen pode alertar.',
    keywords: [
      'instalar',
      'instalação',
      'instalacao',
      'instalador',
      'setup',
      'atualizar',
      'atualização',
      'atualizacao',
      'update',
      'upgrade',
      'versão',
      'versao',
      'nsis',
      'sha256',
      'smartscreen',
      'falso positivo',
      'nova atualização disponível',
      'nova atualizacao disponivel',
      'release',
      'github',
      'falha na atualização',
      'hash inválido',
      'ver atualizações',
      'verificar atualização',
      'updates.check',
      'há atualização nova'
    ]
  },
  {
    id: 'organizador',
    title: 'Organizador',
    body:
      'O Organizador fica na página Absolem (aba Tarefas) e reúne Kanban (backlog, executando, pronto, finalizado), ' +
      'frentes (backlog, trabalho, projeto, pessoal, lazer) com limite WIP e marcos (aberto, concluido, congelado). ' +
      'Criar tarefa exige titulo e frenteId; sem frenteId, organizer_task_create usa a primeira frente ativa e a ' +
      'lista backlog por padrão. Cada tarefa tem prioridade e campo versao para editar ou mover. Também gera ' +
      'plano do dia com blocos de tempo e MIT, verifica regras anti-dispersão e salva revisões diária e semanal. ' +
      'Remoções e conclusão/congelamento de marcos pedem confirmação.',
    keywords: [
      'organizador',
      'kanban',
      'tarefas',
      'frentes',
      'marcos',
      'milestones',
      'wip',
      'plano do dia',
      'time blocking',
      'mit',
      'revisao diaria',
      'revisao semanal',
      'anti-dispersao',
      'versao',
      'backlog',
      'executando',
      'criar tarefa',
      'criar tarefa no backlog',
      'nova tarefa',
      'adicionar tarefa',
      'organizer_task_create'
    ]
  }
]

const STOPWORDS = new Set([
  'como',
  'onde',
  'que',
  'qual',
  'quais',
  'para',
  'por',
  'com',
  'sem',
  'uma',
  'um',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'o',
  'a',
  'os',
  'as',
  'e',
  'em',
  'no',
  'na',
  'ao',
  'aos',
  'eh',
  'faz',
  'sobre'
])

/**
 * Normaliza para busca: minúsculas, sem acentos e só letras/números/espaços.
 * A mesma função vale para a consulta e para o texto indexado.
 */
export function normalizeHubText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Tokens úteis da consulta (sem artigos/preposições comuns). */
export function hubQueryTokens(query: string): string[] {
  return normalizeHubText(query)
    .split(' ')
    .filter((token) => token.length > 1 && !STOPWORDS.has(token))
}

/** Bloco compacto do Hub sempre presente no prompt de sistema. */
export function buildHubOverview(): string {
  return [
    'Kolnd Hub (Windows): central de controle do ecossistema Kolnd.',
    'Páginas: Ferramentas (cards de Absolem e Kloud Games: iniciar, parar, detalhes e logs), Biblioteca (jogos de Steam, Epic e Minecraft, mais .exe: capas, favoritos, coleções e tempo de jogo), Chat (Go Live embutido), Meu PC (abas Inicialização, Tela, Atualizações, Limpeza, Memória, Benchmark e Monitor com HUD), Absolem (com o Organizador: Kanban por frentes, marcos, plano do dia e revisões) e Configurações (programas, acesso remoto, backup, diagnóstico, registro de uso e Zona de perigo).',
    'Extras: HUD sobreposto ao jogo (Shift+Insert); acesso remoto com Kloud Games + ZeroTier + Moonlight.',
    'Suas capacidades no Hub (com pedido do usuário, via hub_control/organizer_*): status; verificar a atualização do Hub (updates.check) e instalar com confirmação; apps e jogos; páginas e Configurações; Big Picture, HUD, foco, RAM, sensores e tela; biblioteca; energia agendada; Organizador completo, incl. criar tarefa no backlog. Nunca Chat, desinstalação nem comando arbitrário.',
    'Dados: configuração, biblioteca, logs e ícones em %APPDATA%\\kolnd-hub; Absolem em %APPDATA%\\absolem. Sem telemetria.',
    'Regras: responda em passos curtos com os nomes exatos das telas; nunca invente recurso nem diga que abriu ou alterou algo; se não estiver nesta base, diga que não está documentado e indique onde ver no app; não abra telas por conta própria — só aja no Hub com pedido do usuário, e nesse caso use a ferramenta em vez de recusar.'
  ].join('\n')
}

function scoreSection(section: HubKnowledgeSection, tokens: readonly string[]): number {
  const title = normalizeHubText(`${section.id} ${section.title}`)
  const keywords = normalizeHubText(section.keywords.join(' '))
  const body = normalizeHubText(section.body)
  let score = 0
  for (const token of tokens) {
    if (title.includes(token)) score += 4
    if (keywords.includes(token)) score += 4
    if (body.includes(token)) score += 1
  }
  return score
}

/**
 * Busca por tema com normalização de acentos/minúsculas. Devolve no máximo
 * `limit` seções (padrão 2) ordenadas por relevância; sem nenhum token que
 * case, devolve `sections: []` e a lista de tópicos para o modelo oferecer.
 */
export function searchHubKnowledge(
  query: string,
  options: HubKnowledgeSearchOptions = {}
): HubKnowledgeSearchResult {
  const limit = Math.max(1, Math.min(HUB_KNOWLEDGE_SECTIONS.length, Math.trunc(options.limit ?? 2)))
  const topics = HUB_KNOWLEDGE_SECTIONS.map(({ id, title }) => ({ id, title }))
  const tokens = hubQueryTokens(query)
  if (tokens.length === 0) {
    return { sections: [], overview: buildHubOverview(), topics }
  }

  const ranked = HUB_KNOWLEDGE_SECTIONS.map((section, index) => ({
    section,
    index,
    score: scoreSection(section, tokens)
  }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)

  return {
    sections: ranked.map(({ section }) => ({
      id: section.id,
      title: section.title,
      body: section.body
    })),
    overview: buildHubOverview(),
    topics
  }
}
