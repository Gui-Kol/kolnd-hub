// Catálogo tipado de ajuda contextual do Kolnd Hub (Task 10) — pt-BR.
//
// Fonte única das explicações exibidas pelo popover ActionHelp (Task 10) para
// os botões "?", atalhos e telas do Hub. O frontend é vanilla ESM sem
// dependências (mesma decisão da Task 09), então o "tipado" vive em JSDoc:
// `ActionHelpContentEntry` descreve cada entrada e o catálogo exportado
// `actionHelpContent` é um mapa congelado id → entrada.
//
// Regras:
// - Conteúdo estritamente em pt-BR (neste ciclo).
// - Sem telemetria: as explicações descrevem comportamento local do Hub.
// - IDs seguem `area.acao` em minúsculas (ex.: `common.save`,
//   `shortcut.global-search`, `screen.library`) e são estáveis: mudar um id
//   quebra o botão que o referencia via `helpId`.
// - Entrada ausente nunca impede a ajuda: `resolveActionHelpContent` devolve um
//   fallback genérico usando o título enviado pelo gatilho.

/**
 * Categorias exibidas no selo do popover.
 *
 * @typedef {'button' | 'shortcut' | 'screen' | 'general'} ActionHelpCategory
 */

/**
 * Entrada do catálogo de ajuda contextual.
 *
 * @typedef {Object} ActionHelpContentEntry
 * @property {string} id Identificador estável `area.acao` (igual ao `helpId` do botão).
 * @property {string} title Título curto em pt-BR exibido no topo do popover.
 * @property {ActionHelpCategory} category Categoria usada no selo e nos testes.
 * @property {string} summary Explicação em uma frase (sempre exibida).
 * @property {readonly string[]} details Itens opcionais com o detalhamento da ação.
 * @property {string | null} shortcut Atalho fixo conhecido (ex.: `/`) ou `null`.
 */

/** @type {readonly ActionHelpCategory[]} */
export const ACTION_HELP_CATEGORIES = Object.freeze(['button', 'shortcut', 'screen', 'general'])

/** Rótulos pt-BR das categorias exibidos no selo do popover. */
export const ACTION_HELP_CATEGORY_LABELS = Object.freeze({
  button: 'Botão',
  shortcut: 'Atalho',
  screen: 'Tela',
  general: 'Geral'
})

/** Formato aceito para ids de ação: `area.acao` em minúsculas. */
export const ACTION_HELP_ID_PATTERN = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/

/** Título e resumo usados quando a ação não tem entrada no catálogo. */
export const ACTION_HELP_FALLBACK = Object.freeze({
  title: 'Ajuda',
  summary: 'Esta ação ainda não tem uma explicação detalhada no catálogo de ajuda.',
  details: Object.freeze([
    'Use o texto do botão ou da tela ao lado como referência.',
    'Se precisar de mais orientação, consulte a documentação do Kolnd Hub.'
  ])
})

/**
 * Definições brutas do catálogo. Mantidas como lista para preservar a ordem de
 * documentação e permitir congelar cada entrada na construção do mapa.
 *
 * @type {readonly ActionHelpContentEntry[]}
 */
const RAW_ENTRIES = [
  // ── Botões e ações comuns ────────────────────────────────────────────────
  {
    id: 'common.save',
    title: 'Salvar alterações',
    category: 'button',
    summary: 'Aplica e grava na configuração local do Hub as mudanças feitas nesta tela.',
    details: [
      'O botão só fica disponível quando os campos obrigatórios estão válidos.',
      'Se a gravação falhar, a tela mostra um erro e nada é alterado.'
    ],
    shortcut: null
  },
  {
    id: 'common.cancel',
    title: 'Cancelar',
    category: 'button',
    summary: 'Fecha a tela ou o modal sem aplicar as alterações feitas.',
    details: [
      'Os valores digitados desde a abertura são descartados.',
      'Em modais, pressionar Esc tem o mesmo efeito que Cancelar.'
    ],
    shortcut: null
  },
  {
    id: 'common.close',
    title: 'Fechar',
    category: 'button',
    summary: 'Fecha a janela, o painel ou o aviso sem executar nenhuma ação adicional.',
    details: ['Nenhuma configuração é gravada ao fechar.'],
    shortcut: null
  },
  {
    id: 'common.confirm',
    title: 'Confirmar',
    category: 'button',
    summary: 'Confirma a ação descrita na mensagem ou no diálogo atual.',
    details: [
      'Em ações destrutivas, confirme somente depois de ler o aviso.',
      'Para apagar dados ou desinstalar, o Hub pede uma confirmação digitada antes de continuar.'
    ],
    shortcut: null
  },
  {
    id: 'common.details',
    title: 'Ver detalhes',
    category: 'button',
    summary: 'Exibe informações adicionais do item selecionado sem executá-lo.',
    details: ['Pode mostrar descrição, versão, caminho configurado e ações disponíveis.'],
    shortcut: null
  },

  // ── Biblioteca de jogos ──────────────────────────────────────────────────
  {
    id: 'library.launch',
    title: 'Iniciar jogo',
    category: 'button',
    summary: 'Abre o jogo selecionado pelo caminho ou launcher configurado no Hub.',
    details: [
      'O Hub não baixa jogos: ele apenas inicia o que já está instalado ou importado.',
      'O tempo de jogo é registrado localmente enquanto o jogo está em execução.'
    ],
    shortcut: null
  },
  {
    id: 'library.favorite',
    title: 'Favoritar jogo',
    category: 'button',
    summary: 'Marca ou desmarca o jogo como favorito para destacá-lo na sua biblioteca.',
    details: ['A marcação fica salva apenas neste PC, na configuração local do Hub.'],
    shortcut: null
  },
  {
    id: 'library.add',
    title: 'Adicionar jogo',
    category: 'button',
    summary:
      'Importa jogos da Steam, Epic Games e Minecraft Launcher ou cadastra um executável manualmente.',
    details: [
      'A importação lê apenas arquivos e registros locais dos launchers.',
      'Nada é enviado pela rede nem gravado fora do PC.'
    ],
    shortcut: null
  },
  {
    id: 'library.remove',
    title: 'Remover da lista',
    category: 'button',
    summary: 'Remove o jogo da biblioteca do Hub sem apagar os arquivos do jogo no PC.',
    details: [
      'O cadastro e o tempo de jogo registrados no Hub para esse jogo são removidos.',
      'Para apagar os arquivos de verdade, use o desinstalador do jogo ou o próprio launcher.'
    ],
    shortcut: null
  },
  {
    id: 'library.can-run',
    title: 'I CAN RUN? — compatibilidade do jogo',
    category: 'button',
    summary:
      'Compara os requisitos aproximados do jogo com o hardware deste PC usando só dados locais.',
    details: [
      'Digite o nome de um jogo ou escolha um da sua biblioteca para ver o veredito, o preset e o gargalo provável.',
      'A base de requisitos é indicativa e não substitui os requisitos oficiais do jogo; nada é enviado pela internet.'
    ],
    shortcut: null
  },

  // ── Configurações e desinstalação ────────────────────────────────────────
  {
    id: 'settings.usage.export',
    title: 'Exportar registro de uso',
    category: 'button',
    summary: 'Salva o histórico local de uso do Hub em um arquivo JSON ou CSV.',
    details: [
      'O registro contém apenas eventos e durações, sem comandos, caminhos pessoais ou conteúdo de janelas.',
      'Nada é enviado para a internet: o arquivo fica no destino que você escolher.'
    ],
    shortcut: null
  },
  {
    id: 'settings.usage.clear',
    title: 'Limpar registro de uso',
    category: 'button',
    summary: 'Apaga os arquivos do registro de uso local do Hub.',
    details: [
      'Somente os arquivos do registro de uso são removidos; os logs do aplicativo são preservados.'
    ],
    shortcut: null
  },
  {
    id: 'uninstall.hub',
    title: 'Desinstalar o Kolnd Hub',
    category: 'button',
    summary: 'Inicia o desinstalador do Kolnd Hub e encerra o aplicativo ao final.',
    details: [
      'O fluxo pede confirmação digitada e trava janela, bandeja e atalhos enquanto roda.',
      'Você pode escolher se quer apagar dados do Hub e fazer backup antes de continuar.'
    ],
    shortcut: null
  },
  {
    id: 'uninstall.kloud',
    title: 'Desinstalar o Kloud Games',
    category: 'button',
    summary: 'Inicia a desinstalação do Kloud Games pelo desinstalador oficial.',
    details: [
      'Nada é apagado se o desinstalador não for encontrado.',
      'Durante o processo, o Hub fica travado para evitar fechamento no meio da operação.'
    ],
    shortcut: null
  },

  // ── Chat e IA ────────────────────────────────────────────────────────────
  {
    id: 'chat.share-screen',
    title: 'Compartilhar tela',
    category: 'button',
    summary: 'Abre o seletor de telas e janelas para compartilhar no Chat.',
    details: [
      'Nada é capturado antes de você escolher uma fonte e confirmar.',
      'O áudio do sistema só aparece como opção quando a captura de áudio estiver disponível.'
    ],
    shortcut: null
  },
  {
    id: 'chat.clear-session',
    title: 'Limpar sessão do Chat',
    category: 'button',
    summary: 'Encerra a sessão isolada do Chat e descarta cookies e cache do WebView.',
    details: [
      'Será preciso entrar novamente no Go Live ou ler o QR Code do WhatsApp Web na próxima vez.',
      'O Hub não apaga nenhuma mensagem do WhatsApp, apenas os dados locais do WebView.'
    ],
    shortcut: null
  },

  // ── Atalhos globais e teclado ────────────────────────────────────────────
  {
    id: 'shortcut.global-search',
    title: 'Busca global',
    category: 'shortcut',
    summary: 'Abre a busca rápida do Hub para encontrar aplicativos e jogos.',
    details: [
      'Funciona fora de campos de texto e sem teclas modificadoras (Ctrl, Alt ou Shift).',
      'Digite para filtrar e use Enter ou clique para abrir o item encontrado.',
      'Pressione Esc para fechar a busca sem abrir nada.'
    ],
    shortcut: '/'
  },
  {
    id: 'shortcut.hud',
    title: 'Atalho do HUD',
    category: 'shortcut',
    summary: 'Mostra ou esconde a sobreposição de FPS e informações do PC durante o jogo.',
    details: [
      'O atalho é global e pode ser alterado ou desativado em Configurações → Atalhos.',
      'O HUD usa a captura local de FPS; nenhum dado sai do PC.'
    ],
    shortcut: null
  },
  {
    id: 'shortcut.big-picture',
    title: 'Atalho do Big Picture',
    category: 'shortcut',
    summary: 'Abre o Big Picture em tela cheia a partir de qualquer janela.',
    details: [
      'Começa desativado; escolha a combinação em Configurações → Atalhos.',
      'Combinações já usadas por outro atalho do Hub ou por outro programa são recusadas sem alterar o atalho anterior.'
    ],
    shortcut: null
  },
  {
    id: 'shortcut.focus-mode',
    title: 'Atalho do modo foco',
    category: 'shortcut',
    summary: 'Liga ou desliga o modo foco do Hub a partir de qualquer janela.',
    details: [
      'Começa desativado; escolha a combinação em Configurações → Atalhos.',
      'O modo foco continua ativo depois de reiniciar o Hub.'
    ],
    shortcut: null
  },

  // ── Telas do Hub ─────────────────────────────────────────────────────────
  {
    id: 'screen.tools',
    title: 'Ferramentas',
    category: 'screen',
    summary: 'Reúne os aplicativos e atalhos adicionados ao Hub, organizados por categoria.',
    details: [
      'As tabelas fixas agrupam ferramentas por área, e você pode criar tabelas personalizadas.',
      'Cada card abre os detalhes e ações do aplicativo sem sair do Hub.'
    ],
    shortcut: null
  },
  {
    id: 'screen.library',
    title: 'Biblioteca de jogos',
    category: 'screen',
    summary:
      'Mostra os jogos importados da Steam, Epic Games e Minecraft Launcher, com ícones, capas, favoritos, coleções e tempo de jogo.',
    details: [
      'Use a busca e os filtros para encontrar um jogo rapidamente.',
      '"I CAN RUN?" compara os requisitos do jogo com o hardware do seu PC, sem consulta remota.',
      'É possível cadastrar jogos manualmente informando o executável.'
    ],
    shortcut: null
  },
  {
    id: 'screen.chat',
    title: 'Chat',
    category: 'screen',
    summary: 'Abre o Go Live e o WhatsApp Web em WebViews isolados dentro do Hub.',
    details: [
      'As sessões do Chat ficam separadas das demais telas e preservam seus próprios cookies.',
      'Microfone, câmera e compartilhamento de tela só são liberados com sua permissão explícita.',
      'O contador de não lidas avisa quando há mensagens novas, sem abrir a tela.'
    ],
    shortcut: null
  },
  {
    id: 'screen.pc',
    title: 'Meu PC',
    category: 'screen',
    summary: 'Reúne diagnósticos e ferramentas do computador em um só lugar.',
    details: [
      'Inclui inicialização do Windows, vídeo e energia, atualizações via winget, rede/DNS, limpeza de arquivos temporários e programas instalados.',
      'Também traz saúde, memória, benchmark de CPU/GPU, monitor de hardware e HUD de FPS.',
      'As consultas ao sistema são locais e não bloqueiam a interface.'
    ],
    shortcut: null
  },
  {
    id: 'screen.ai',
    title: 'IA',
    category: 'screen',
    summary: 'Reúne o Absolem e o OpenCode (Kolnd-IA) em sub-abas dentro do Hub.',
    details: [
      'O Absolem é o assistente de IA do Hub, aberto como aplicativo separado.',
      'O OpenCode abre um terminal PowerShell integrado com o OpenCode carregado e logs em tempo real.',
      'O conteúdo do terminal fica no seu PC e não é enviado para fora.'
    ],
    shortcut: null
  },
  {
    id: 'screen.settings',
    title: 'Configurações',
    category: 'screen',
    summary: 'Centraliza as preferências do Hub e as opções de manutenção.',
    details: [
      'Inclui opções gerais, atalhos globais, modo foco, registro de uso local e diagnóstico.',
      'A zona de perigo concentra a desinstalação do Hub e do Kloud Games, sempre com confirmação digitada.'
    ],
    shortcut: null
  },
  {
    id: 'screen.big-picture',
    title: 'Big Picture',
    category: 'screen',
    summary:
      'Abre uma interface em tela cheia para navegar pelos jogos e aplicativos com controle ou teclado.',
    details: [
      'Pode ser aberto pela navegação principal ou pelo atalho global configurável.',
      'O HUD e as opções de tela do modo podem ser ajustados em Configurações.'
    ],
    shortcut: null
  },
  {
    id: 'screen.updates',
    title: 'Atualizações do Hub',
    category: 'screen',
    summary:
      'Verifica se existe uma versão mais recente do Kolnd Hub e conduz o download e a instalação.',
    details: [
      'A verificação faz apenas uma consulta pública à API do GitHub e não envia dados do seu PC.',
      'O instalador baixado tem o SHA-256 (e a assinatura, quando disponível) conferido antes de abrir.',
      'Você pode cancelar o download a qualquer momento.'
    ],
    shortcut: null
  },
  {
    id: 'screen.first-run',
    title: 'Primeira execução',
    category: 'screen',
    summary: 'Guia a configuração inicial do Hub na primeira vez que ele é aberto.',
    details: [
      'Verifica Python, Kloud Games e programas necessários, mostrando o progresso de cada etapa.',
      'A instalação automática do Python só acontece com aprovação explícita.',
      'Uma falha no Kloud Games não impede o Hub de abrir.'
    ],
    shortcut: null
  },

  // ── Ajuda e privacidade ──────────────────────────────────────────────────
  {
    id: 'general.action-help',
    title: 'Ajuda contextual',
    category: 'general',
    summary: 'O botão "?" abre este popover com uma explicação curta sobre a ação ao lado.',
    details: [
      'Clique, Enter ou Espaço no "?" abrem o popover; clique fora, Esc ou o botão Fechar encerram.',
      'Ao fechar, o foco volta para o "?" que abriu a ajuda.',
      'Tab e Shift+Tab percorrem os controles do popover, e as setas para cima/baixo alternam entre eles quando há mais de um.'
    ],
    shortcut: null
  },
  {
    id: 'general.focus-mode',
    title: 'Modo foco',
    category: 'general',
    summary:
      'Liga o modo foco do Hub, que reduz distrações e suprime notificações nativas enquanto estiver ativo.',
    details: [
      'Pode ser alternado nas Configurações ou por um atalho global configurável.',
      'A opção "Sair do modo foco quando o jogo terminar" desliga o foco automaticamente após o último jogo fechado.'
    ],
    shortcut: null
  },
  {
    id: 'general.usage-log',
    title: 'Registro de uso local',
    category: 'general',
    summary:
      'O Hub pode registrar eventos básicos de uso, como abertura de telas e início/fim de sessão, apenas neste PC.',
    details: [
      'O registro não guarda comandos, caminhos de executáveis, IP, URL, token ou título de janelas.',
      'Os arquivos ficam em %APPDATA%\\kolnd-hub\\logs e nunca saem da máquina.',
      'Você escolhe a retenção (7, 30 ou 90 dias), pode exportar e limpar quando quiser.'
    ],
    shortcut: null
  },
  {
    id: 'general.privacy',
    title: 'Privacidade e dados locais',
    category: 'general',
    summary:
      'O Kolnd Hub não tem telemetria: configurações, logs e registros ficam apenas no seu PC, em %APPDATA%\\kolnd-hub.',
    details: [
      'Nenhum dado é enviado para servidores do Hub; as únicas consultas externas são as que você aciona, como a verificação de atualização no GitHub.',
      'Diagnósticos exportados são salvos localmente e não são enviados automaticamente.'
    ],
    shortcut: null
  }
]

/**
 * Congela uma entrada e seus itens para que consumidores não alterem o catálogo.
 *
 * @param {ActionHelpContentEntry} entry
 * @returns {Readonly<ActionHelpContentEntry>}
 */
function freezeEntry(entry) {
  return Object.freeze({
    id: entry.id,
    title: entry.title,
    category: entry.category,
    summary: entry.summary,
    details: Object.freeze([...entry.details]),
    shortcut: entry.shortcut ?? null
  })
}

/** Entradas congeladas na ordem declarada. */
export const ACTION_HELP_ENTRIES = Object.freeze(RAW_ENTRIES.map((entry) => freezeEntry(entry)))

/**
 * Catálogo principal: mapa congelado id → entrada.
 * O nome é o contrato pedido pela task (`actionHelpContent`).
 *
 * @type {Readonly<Record<string, Readonly<ActionHelpContentEntry>>>}
 */
export const actionHelpContent = Object.freeze(
  Object.fromEntries(ACTION_HELP_ENTRIES.map((entry) => [entry.id, entry]))
)

/** Lista congelada dos ids conhecidos (útil para testes e autocomplete). */
export const ACTION_HELP_IDS = Object.freeze(ACTION_HELP_ENTRIES.map((entry) => entry.id))

/**
 * Normaliza o id vindo do gatilho/evento: só string não vazia conta.
 *
 * @param {unknown} actionId
 * @returns {string}
 */
export function normalizeActionHelpId(actionId) {
  return typeof actionId === 'string' ? actionId.trim() : ''
}

/**
 * @param {unknown} category
 * @returns {category is ActionHelpCategory}
 */
export function isActionHelpCategory(category) {
  return (
    typeof category === 'string' &&
    ACTION_HELP_CATEGORIES.includes(/** @type {ActionHelpCategory} */ (category))
  )
}

/**
 * Busca uma entrada pelo id (com trim). Devolve `null` quando não existe.
 *
 * @param {unknown} actionId
 * @param {Readonly<Record<string, Readonly<ActionHelpContentEntry>>>} [catalog]
 * @returns {Readonly<ActionHelpContentEntry> | null}
 */
export function getActionHelpContent(actionId, catalog = actionHelpContent) {
  const id = normalizeActionHelpId(actionId)
  if (!id || !catalog || typeof catalog !== 'object') return null
  if (!Object.prototype.hasOwnProperty.call(catalog, id)) return null
  const entry = catalog[id]
  return entry && typeof entry === 'object' ? entry : null
}

/**
 * @param {unknown} actionId
 * @param {Readonly<Record<string, Readonly<ActionHelpContentEntry>>>} [catalog]
 */
export function hasActionHelpContent(actionId, catalog = actionHelpContent) {
  return getActionHelpContent(actionId, catalog) !== null
}

/**
 * Conteúdo pronto para o popover: entrada do catálogo ou fallback com o título
 * enviado pelo gatilho (nunca deixa o popover sem texto em pt-BR).
 *
 * @param {{ actionId?: unknown, title?: unknown }} [request]
 * @param {Readonly<Record<string, Readonly<ActionHelpContentEntry>>>} [catalog]
 * @returns {Readonly<ActionHelpContentEntry> & { isFallback: boolean }}
 */
export function resolveActionHelpContent(request = {}, catalog = actionHelpContent) {
  const { actionId, title } = request && typeof request === 'object' ? request : {}
  const entry = getActionHelpContent(actionId, catalog)
  if (entry) return Object.freeze({ ...entry, isFallback: false })
  const normalizedTitle = typeof title === 'string' ? title.trim() : ''
  return Object.freeze({
    id: normalizeActionHelpId(actionId),
    title: normalizedTitle || ACTION_HELP_FALLBACK.title,
    category: 'general',
    summary: ACTION_HELP_FALLBACK.summary,
    details: ACTION_HELP_FALLBACK.details,
    shortcut: null,
    isFallback: true
  })
}

/**
 * Valida um catálogo (por padrão, o catálogo embarcado). Devolve uma lista de
 * erros em pt-BR; lista vazia significa catálogo íntegro. Serve para os testes
 * e para validar catálogos injetados.
 *
 * @param {unknown} catalog
 * @returns {string[]}
 */
export function validateActionHelpCatalog(catalog = actionHelpContent) {
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    return ['O catálogo precisa ser um objeto indexado por id.']
  }
  const errors = []
  for (const [key, value] of Object.entries(catalog)) {
    if (!ACTION_HELP_ID_PATTERN.test(key)) {
      errors.push(`id inválido no catálogo: "${key}".`)
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`entrada inválida para "${key}".`)
      continue
    }
    const entry = /** @type {Record<string, unknown>} */ (value)
    if (entry.id !== key) {
      errors.push(`entrada "${key}" tem id divergente ("${String(entry.id)}").`)
    }
    if (typeof entry.title !== 'string' || !entry.title.trim()) {
      errors.push(`entrada "${key}" sem título.`)
    }
    if (!isActionHelpCategory(entry.category)) {
      errors.push(`entrada "${key}" com categoria inválida.`)
    }
    if (typeof entry.summary !== 'string' || !entry.summary.trim()) {
      errors.push(`entrada "${key}" sem resumo.`)
    }
    if (!Array.isArray(entry.details)) {
      errors.push(`entrada "${key}" com detalhes que não são lista.`)
    } else if (entry.details.some((item) => typeof item !== 'string' || !item.trim())) {
      errors.push(`entrada "${key}" com detalhe vazio.`)
    }
    if (entry.shortcut !== null && (typeof entry.shortcut !== 'string' || !entry.shortcut.trim())) {
      errors.push(`entrada "${key}" com atalho inválido.`)
    }
  }
  return errors
}
