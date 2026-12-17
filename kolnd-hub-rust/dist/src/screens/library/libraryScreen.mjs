// Tela Dashboard / Biblioteca de jogos do Kolnd Hub (Task 12).
//
// Vanilla ESM sem dependências (mesma decisão das Tasks 08–11), consumindo os
// componentes base (Button, Modal, Toast, ErrorState, SearchInput) e os tokens
// do tema. O backend é acessado por `invoke` injetável (Tauri em produção ou
// mock no preview/testes): todo comando devolve `{ success, data?, error? }` e
// o renderer nunca confia no formato sem validar.
//
// Recursos: lista com busca/filtros, favoritos, coleções, ícones/capas em
// data URL (servidos pelo backend só de dentro de `game-icons`), importação
// Steam/Epic/Minecraft, cadastro/edição manual, iniciar/encerrar jogo, tempo de
// jogo e "I CAN RUN?" local. Sem telemetria e sem requisições externas.

import { createButton, setButtonDisabled } from '../../components/button.mjs'
import { createModal } from '../../components/modal.mjs'
import { createSearchInput } from '../../components/searchInput.mjs'
import { createToast, createToastRegion } from '../../components/toast.mjs'
import { createErrorState } from '../../components/errorState.mjs'

export const LIBRARY_CLASS = 'kolnd-library'
export const MAX_GAME_NAME_LENGTH = 120
export const MAX_EXE_PATH_LENGTH = 1024
export const MAX_COLLECTION_NAME_LENGTH = 24
export const MAX_GAME_COLLECTIONS = 8
export const ICON_MAX_BYTES = 4 * 1024 * 1024
export const COVER_MAX_BYTES = 8 * 1024 * 1024

export const GAME_ORIGINS = Object.freeze(['steam', 'epic', 'minecraft', 'custom'])

export const ORIGIN_LABELS = Object.freeze({
  steam: 'Steam',
  epic: 'Epic Games',
  minecraft: 'Minecraft',
  custom: 'Personalizado'
})

export const VERDICT_INFO = Object.freeze({
  recommended: Object.freeze({
    label: 'Roda nos requisitos recomendados',
    tone: 'success'
  }),
  minimum: Object.freeze({
    label: 'Roda nos requisitos mínimos',
    tone: 'warning'
  }),
  unsupported: Object.freeze({
    label: 'Não atende aos requisitos mínimos',
    tone: 'danger'
  }),
  unknown: Object.freeze({
    label: 'Dados insuficientes para avaliar',
    tone: 'neutral'
  })
})

// ── Lógica pura (testada em `libraryScreen.test.mjs`) ─────────────────────

/** Normaliza texto para busca: minúsculas, sem acentos e sem espaços nas pontas. */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/** Tamanho em bytes UTF-8 (mesma conta do limite do backend). */
export function utf8ByteLength(value) {
  return new TextEncoder().encode(String(value ?? '')).length
}

/** Quantidade de pontos de código (mesma conta de chars do backend). */
export function charLength(value) {
  return Array.from(String(value ?? '')).length
}

/** Tempo de jogo legível em pt-BR. */
export function formatPlaytime(seconds) {
  const total = Number(seconds)
  if (!Number.isFinite(total) || total <= 0) return 'Sem tempo registrado'
  const whole = Math.floor(total)
  if (whole < 60) return 'Menos de 1 min'
  const minutes = Math.floor(whole / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`
}

/** Rótulo pt-BR da origem do jogo. */
export function formatOriginLabel(origin) {
  return ORIGIN_LABELS[origin] ?? ORIGIN_LABELS.custom
}

/** Iniciais (até 2 letras) usadas no fallback visual do card. */
export function gameInitials(name) {
  const letters = []
  const tokens = String(name ?? '')
    .trim()
    .split(/[^\p{L}\p{N}]+/u)
  for (const token of tokens) {
    if (!token) continue
    letters.push(token[0].toUpperCase())
    if (letters.length >= 2) break
  }
  return letters.length > 0 ? letters.join('') : '?'
}

/** Coleções distintas presentes nos jogos, ordenadas em pt-BR. */
export function collectGameCollections(games) {
  const seen = new Map()
  const list = Array.isArray(games) ? games : []
  for (const game of list) {
    const tags = Array.isArray(game?.collections) ? game.collections : []
    for (const raw of tags) {
      const trimmed = String(raw ?? '').trim()
      if (!trimmed) continue
      const key = normalizeSearchText(trimmed)
      if (!seen.has(key)) seen.set(key, trimmed)
    }
  }
  return Array.from(seen.values()).sort((left, right) =>
    left.localeCompare(right, 'pt-BR', { sensitivity: 'base' })
  )
}

/** Filtra por busca/favoritos/coleção e ordena favoritos primeiro, depois nome. */
export function filterAndSortGames(games, filters = {}) {
  const list = Array.isArray(games) ? games : []
  const query = normalizeSearchText(filters.query)
  const onlyFavorites = Boolean(filters.onlyFavorites)
  const collection = filters.collection ? normalizeSearchText(filters.collection) : ''

  const matches = list.filter((game) => {
    if (!game || typeof game !== 'object') return false
    if (onlyFavorites && game.favorite !== true) return false
    const tags = Array.isArray(game.collections) ? game.collections : []
    if (collection && !tags.some((tag) => normalizeSearchText(tag) === collection)) return false
    if (query) {
      const haystack = [game.name, ...tags].map(normalizeSearchText).join(' ')
      if (!haystack.includes(query)) return false
    }
    return true
  })

  return matches.sort((left, right) => {
    const favLeft = left.favorite === true ? 0 : 1
    const favRight = right.favorite === true ? 0 : 1
    if (favLeft !== favRight) return favLeft - favRight
    const byName = String(left.name ?? '').localeCompare(String(right.name ?? ''), 'pt-BR', {
      sensitivity: 'base'
    })
    if (byName !== 0) return byName
    return String(left.id ?? '').localeCompare(String(right.id ?? ''))
  })
}

/** Converte "Ação, RPG, acao" em lista única preservando a escrita. */
export function parseCollectionsText(text) {
  const out = []
  const seen = new Set()
  for (const part of String(text ?? '').split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const key = normalizeSearchText(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

/** Valida o formulário de cadastro/edição de jogo (mesmos limites do IPC). */
export function validateGameForm(input = {}) {
  const errors = {}
  const name = String(input.name ?? '').trim()
  if (!name) errors.name = 'Informe o nome do jogo.'
  else if (utf8ByteLength(name) > MAX_GAME_NAME_LENGTH)
    errors.name = `O nome deve ter até ${MAX_GAME_NAME_LENGTH} caracteres.`

  const exePath = String(input.exePath ?? '').trim()
  if (!exePath) errors.exePath = 'Informe o caminho do executável.'
  else if (utf8ByteLength(exePath) > MAX_EXE_PATH_LENGTH)
    errors.exePath = `O caminho deve ter até ${MAX_EXE_PATH_LENGTH} bytes.`

  const collections = parseCollectionsText(input.collectionsText)
  if (collections.length > MAX_GAME_COLLECTIONS)
    errors.collectionsText = `Use no máximo ${MAX_GAME_COLLECTIONS} coleções.`
  else if (collections.some((tag) => charLength(tag) > MAX_COLLECTION_NAME_LENGTH))
    errors.collectionsText = `Cada coleção deve ter até ${MAX_COLLECTION_NAME_LENGTH} caracteres.`

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    values: { name, exePath, collections }
  }
}

/** Informação visual do veredito de "I CAN RUN?". */
export function verdictInfo(verdict) {
  return VERDICT_INFO[verdict] ?? VERDICT_INFO.unknown
}

/** Rótulo pt-BR do status de um check de requisito. */
export function checkStatusLabel(status) {
  if (status === 'pass') return 'OK'
  if (status === 'fail') return 'Não atende'
  return 'Não detectado'
}

/** Resumo pt-BR do relatório de importação (Steam/Epic/Minecraft). */
export function summarizeImportReport(report) {
  const imported = Number(report?.imported) || 0
  const sources = Array.isArray(report?.sources) ? report.sources : []
  const already = sources.reduce(
    (total, source) => total + (Number(source?.alreadyInLibrary) || 0),
    0
  )
  const errors = sources.reduce(
    (total, source) => total + (Array.isArray(source?.errors) ? source.errors.length : 0),
    0
  )
  if (imported > 0) {
    let text =
      imported === 1
        ? '1 jogo adicionado à biblioteca.'
        : `${imported} jogos adicionados à biblioteca.`
    if (already > 0) {
      text +=
        already === 1 ? ' 1 já estava na biblioteca.' : ` ${already} já estavam na biblioteca.`
    }
    if (errors > 0) {
      text += errors === 1 ? ' 1 erro durante a busca.' : ` ${errors} erros durante a busca.`
    }
    return text
  }
  if (already > 0) return 'Todos os jogos encontrados já estão na biblioteca.'
  if (errors > 0) return 'A busca terminou com erros e nenhum jogo novo foi adicionado.'
  return 'Nenhum jogo novo encontrado.'
}

/** Valida a resposta estruturada do IPC: devolve `data` ou lança `Error`. */
export function unwrapIpcResponse(response) {
  if (!response || typeof response !== 'object') {
    throw new Error('Resposta inválida do aplicativo.')
  }
  if (response.success !== true) {
    const message =
      typeof response.error?.message === 'string' && response.error.message.trim()
        ? response.error.message
        : 'Não foi possível concluir a ação.'
    throw new Error(message)
  }
  return response.data
}

/** Resolve o `invoke` do Tauri 2 (com ou sem `withGlobalTauri`). */
export function createTauriInvoke(win) {
  const globalTauri = win?.__TAURI__
  if (globalTauri && typeof globalTauri.core?.invoke === 'function') {
    return (command, args) => globalTauri.core.invoke(command, args)
  }
  const internals = win?.__TAURI_INTERNALS__
  if (internals && typeof internals.invoke === 'function') {
    return (command, args) => internals.invoke(command, args)
  }
  return null
}

/** Linhas legíveis do hardware detectado para o modal de "I CAN RUN?". */
export function hardwareLines(hardware = {}) {
  const lines = []
  if (hardware?.cpuName) {
    const extras = []
    if (hardware.cpuCores) extras.push(`${hardware.cpuCores} núcleos`)
    if (hardware.cpuGhz) extras.push(`${hardware.cpuGhz} GHz`)
    lines.push(`CPU: ${hardware.cpuName}${extras.length ? ` (${extras.join(' • ')})` : ''}`)
  }
  if (hardware?.gpuName) {
    const vram = hardware.gpuVramMb ? ` (${hardware.gpuVramMb} MB de VRAM)` : ''
    lines.push(`GPU: ${hardware.gpuName}${vram}`)
  }
  if (hardware?.ramMb) lines.push(`RAM: ${hardware.ramMb} MB`)
  return lines
}

// ── Helpers de DOM (sem innerHTML) ────────────────────────────────────────

function createEl(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function createField(doc, { id, label, value = '', placeholder = '', maxLength }) {
  const wrap = createEl(doc, 'div', 'kolnd-library__field')
  const labelEl = createEl(doc, 'label', 'kolnd-library__label', label)
  labelEl.htmlFor = id
  const input = createEl(doc, 'input', 'kolnd-library__input')
  input.id = id
  input.type = 'text'
  input.value = value
  input.placeholder = placeholder
  input.autocomplete = 'off'
  if (maxLength) input.maxLength = maxLength
  const error = createEl(doc, 'p', 'kolnd-library__field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  wrap.append(labelEl, input, error)
  return { wrap, input, error }
}

function readFileAsDataUrl(win, file) {
  return new Promise((resolve, reject) => {
    const Reader = win?.FileReader ?? globalThis.FileReader
    if (typeof Reader !== 'function') {
      reject(new Error('Leitura de arquivos indisponível.'))
      return
    }
    const reader = new Reader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem escolhida.'))
    reader.readAsDataURL(file)
  })
}

// ── Controlador da tela ───────────────────────────────────────────────────

/**
 * Cria a tela Biblioteca/Dashboard.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   invoke?: ((command: string, args?: object) => Promise<any>) | null,
 *   container?: Element | null,
 *   toastRegion?: Element | null,
 *   title?: string
 * }} [options]
 */
export function createLibraryScreen(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createLibraryScreen precisa de um document')
  const win = options.win ?? doc.defaultView ?? (typeof window !== 'undefined' ? window : null)
  const invoke = typeof options.invoke === 'function' ? options.invoke : createTauriInvoke(win)

  const state = {
    games: [],
    icons: new Map(),
    covers: new Map(),
    running: new Set(),
    loading: true,
    error: null,
    query: '',
    onlyFavorites: false,
    activeCollection: null,
    importing: false,
    busyIds: new Set()
  }

  const cardUpdaters = new Map()
  const ownedModals = new Set()
  let activeErrorState = null
  let destroyed = false
  let modalCounter = 0

  const ownToastRegion = !options.toastRegion
  const toastRegion =
    options.toastRegion ?? createToastRegion({ doc, container: options.toastContainer ?? doc.body })

  async function call(command, args) {
    if (!invoke) throw new Error('Integração com o aplicativo indisponível.')
    return unwrapIpcResponse(await invoke(command, args))
  }

  function errorMessage(err) {
    const text = err && typeof err.message === 'string' ? err.message.trim() : ''
    return text || 'Não foi possível concluir a ação.'
  }

  function showToast(kind, message) {
    createToast({ doc, win, container: toastRegion, kind, message, duration: 4000 })
  }

  // ── Estrutura base ─────────────────────────────────────────────────────

  const root = createEl(doc, 'section', LIBRARY_CLASS)
  root.setAttribute('aria-labelledby', 'kolnd-library-title')

  const header = createEl(doc, 'header', 'kolnd-library__header')
  const headingWrap = createEl(doc, 'div', 'kolnd-library__heading')
  const titleEl = createEl(
    doc,
    'h1',
    'kolnd-library__title',
    options.title ?? 'Biblioteca de jogos'
  )
  titleEl.id = 'kolnd-library-title'
  const subtitle = createEl(
    doc,
    'p',
    'kolnd-library__subtitle',
    'Seus jogos locais da Steam, Epic Games, Minecraft e executáveis personalizados.'
  )
  headingWrap.append(titleEl, subtitle)

  const headerActions = createEl(doc, 'div', 'kolnd-library__header-actions')

  const importGroup = createButton({
    doc,
    label: 'Buscar jogos instalados',
    variant: 'primary',
    helpId: 'library.add',
    helpTitle: 'Importar jogos instalados',
    onClick: () => handleImport()
  })
  const addGroup = createButton({
    doc,
    label: 'Adicionar jogo',
    variant: 'secondary',
    onClick: () => openGameFormModal(null)
  })
  const refreshGroup = createButton({
    doc,
    label: 'Atualizar',
    variant: 'ghost',
    onClick: () => load()
  })
  headerActions.append(importGroup, addGroup, refreshGroup)
  header.append(headingWrap, headerActions)

  const toolbar = createEl(doc, 'div', 'kolnd-library__toolbar')
  const search = createSearchInput({
    doc,
    win,
    label: 'Buscar jogos',
    placeholder: 'Nome ou coleção…',
    onInput: (value) => {
      state.query = value
      renderGrid()
      updateCount()
    }
  })
  const searchWrap = createEl(doc, 'div', 'kolnd-library__search')
  searchWrap.append(search.getElement())

  const filters = createEl(doc, 'div', 'kolnd-library__filters')
  const favoriteFilter = createButton({
    doc,
    label: 'Favoritos',
    variant: 'ghost',
    size: 'sm',
    helpId: 'library.favorite',
    helpTitle: 'Mostrar somente favoritos',
    onClick: () => {
      state.onlyFavorites = !state.onlyFavorites
      syncFilterButtons()
      renderGrid()
      updateCount()
    }
  })
  favoriteFilter.button.setAttribute('aria-pressed', 'false')
  filters.append(favoriteFilter)

  const collectionChips = createEl(doc, 'div', 'kolnd-library__collections')
  collectionChips.setAttribute('role', 'group')
  collectionChips.setAttribute('aria-label', 'Filtrar por coleção')
  filters.append(collectionChips)

  const countEl = createEl(doc, 'p', 'kolnd-library__count tnum')
  countEl.setAttribute('aria-live', 'polite')

  toolbar.append(searchWrap, filters, countEl)

  const statusMount = createEl(doc, 'div', 'kolnd-library__status')
  const grid = createEl(doc, 'ul', 'kolnd-library__grid')
  grid.setAttribute('aria-label', 'Jogos da biblioteca')

  root.append(header, toolbar, statusMount, grid)
  if (options.container && typeof options.container.append === 'function') {
    options.container.append(root)
  }

  // ── Renderização ───────────────────────────────────────────────────────

  function isFavorite(game) {
    return game?.favorite === true
  }

  function upsertGame(saved) {
    if (!saved || typeof saved !== 'object') return
    const index = state.games.findIndex((game) => game.id === saved.id)
    if (index === -1) state.games.push(saved)
    else state.games[index] = saved
  }

  function replaceGameMedia(game) {
    if (!game) return
    const updater = cardUpdaters.get(game.id)
    // Reconsulta as mídias do jogo em background; o card atualiza sozinho.
    if (game.iconPath) {
      call('games_get_icon', { id: game.id })
        .then((url) => {
          if (destroyed) return
          if (url) state.icons.set(game.id, url)
          else state.icons.delete(game.id)
          cardUpdaters.get(game.id)?.()
        })
        .catch(() => {})
    } else {
      state.icons.delete(game.id)
      updater?.()
    }
    if (game.coverPath) {
      call('games_get_cover', { id: game.id })
        .then((url) => {
          if (destroyed) return
          if (url) state.covers.set(game.id, url)
          else state.covers.delete(game.id)
          cardUpdaters.get(game.id)?.()
        })
        .catch(() => {})
    } else {
      state.covers.delete(game.id)
      updater?.()
    }
  }

  function currentFilters() {
    return {
      query: state.query,
      onlyFavorites: state.onlyFavorites,
      collection: state.activeCollection
    }
  }

  function updateCount() {
    if (state.loading) {
      countEl.textContent = 'Carregando…'
      return
    }
    if (state.error) {
      countEl.textContent = ''
      return
    }
    const total = state.games.length
    const visible = filterAndSortGames(state.games, currentFilters()).length
    if (total === 0) countEl.textContent = 'Nenhum jogo na biblioteca'
    else if (visible === total) countEl.textContent = total === 1 ? '1 jogo' : `${total} jogos`
    else countEl.textContent = `${visible} de ${total} ${total === 1 ? 'jogo' : 'jogos'}`
  }

  function syncFilterButtons() {
    favoriteFilter.button.setAttribute('aria-pressed', String(state.onlyFavorites))
    favoriteFilter.button.dataset.active = String(state.onlyFavorites)
  }

  function renderCollections() {
    collectionChips.replaceChildren()
    const collections = collectGameCollections(state.games)
    if (
      state.activeCollection &&
      !collections.some(
        (name) => normalizeSearchText(name) === normalizeSearchText(state.activeCollection)
      )
    ) {
      state.activeCollection = null
    }
    if (collections.length === 0) {
      collectionChips.hidden = true
      return
    }
    collectionChips.hidden = false
    for (const name of collections) {
      const active =
        state.activeCollection !== null &&
        normalizeSearchText(state.activeCollection) === normalizeSearchText(name)
      const group = createButton({
        doc,
        label: name,
        variant: active ? 'primary' : 'ghost',
        size: 'sm',
        onClick: () => {
          state.activeCollection = active ? null : name
          renderCollections()
          renderGrid()
          updateCount()
        }
      })
      group.button.setAttribute('aria-pressed', String(active))
      collectionChips.append(group)
    }
  }

  function renderStatus() {
    if (activeErrorState) {
      activeErrorState.destroy()
      activeErrorState = null
    }
    statusMount.replaceChildren()
    if (!state.error) {
      statusMount.hidden = true
      return
    }
    statusMount.hidden = false
    activeErrorState = createErrorState({
      doc,
      win,
      title: 'Não foi possível carregar sua biblioteca.',
      message: state.error,
      retryLabel: 'Tentar novamente',
      onRetry: () => load(),
      autoFocus: false
    })
    statusMount.append(activeErrorState.getElement())
  }

  function updateMediaInto(figure, game) {
    figure.replaceChildren()
    const cover = state.covers.get(game.id)
    const icon = state.icons.get(game.id)
    if (cover) {
      const img = createEl(doc, 'img', 'kolnd-library__cover')
      img.src = cover
      img.alt = ''
      img.loading = 'lazy'
      figure.append(img)
    }
    if (icon) {
      const img = createEl(
        doc,
        'img',
        cover ? 'kolnd-library__icon kolnd-library__icon--badge' : 'kolnd-library__icon'
      )
      img.src = icon
      img.alt = ''
      img.loading = 'lazy'
      figure.append(img)
    } else if (!cover) {
      figure.append(createEl(doc, 'span', 'kolnd-library__initials', gameInitials(game.name)))
    }
  }

  function buildCard(game) {
    const li = createEl(doc, 'li', 'kolnd-library__card surface-card')
    li.dataset.gameId = game.id

    const figure = createEl(doc, 'div', 'kolnd-library__media')
    const updateMedia = () => updateMediaInto(figure, game)
    updateMedia()

    const body = createEl(doc, 'div', 'kolnd-library__card-body')
    const title = createEl(doc, 'h2', 'kolnd-library__game-title', game.name)
    const meta = createEl(doc, 'div', 'kolnd-library__meta')
    const origin = createEl(
      doc,
      'span',
      `kolnd-library__badge kolnd-library__badge--${GAME_ORIGINS.includes(game.origin) ? game.origin : 'custom'}`,
      formatOriginLabel(game.origin)
    )
    const playtime = createEl(
      doc,
      'span',
      'kolnd-library__playtime tnum',
      formatPlaytime(game.playtimeSeconds)
    )
    meta.append(origin, playtime)

    const tags = Array.isArray(game.collections) ? game.collections : []
    if (tags.length > 0) {
      const tagsWrap = createEl(doc, 'div', 'kolnd-library__tags')
      for (const tag of tags) {
        tagsWrap.append(createEl(doc, 'span', 'kolnd-library__tag', tag))
      }
      body.append(title, meta, tagsWrap)
    } else {
      body.append(title, meta)
    }

    const actions = createEl(doc, 'div', 'kolnd-library__card-actions')
    const fav = createButton({
      doc,
      label: isFavorite(game) ? 'Favoritado' : 'Favoritar',
      variant: isFavorite(game) ? 'primary' : 'ghost',
      size: 'sm',
      helpId: 'library.favorite',
      helpTitle: 'Favoritar jogo',
      disabled: state.busyIds.has(game.id),
      onClick: () => toggleFavorite(game)
    })
    fav.button.setAttribute('aria-pressed', String(isFavorite(game)))

    const running = state.running.has(game.id)
    const launch = createButton({
      doc,
      label: running ? 'Encerrar' : 'Iniciar',
      variant: running ? 'danger' : 'primary',
      size: 'sm',
      helpId: 'library.launch',
      helpTitle: running ? 'Encerrar jogo' : 'Iniciar jogo',
      disabled: state.busyIds.has(game.id),
      onClick: () => handleLaunch(game)
    })

    const canRun = createButton({
      doc,
      label: 'I CAN RUN?',
      variant: 'secondary',
      size: 'sm',
      onClick: () => openCanRunModal(game)
    })

    const edit = createButton({
      doc,
      label: 'Editar',
      variant: 'ghost',
      size: 'sm',
      onClick: () => openGameFormModal(game)
    })

    const remove = createButton({
      doc,
      label: 'Remover',
      variant: 'subtle-danger',
      size: 'sm',
      helpId: 'library.remove',
      helpTitle: 'Remover da biblioteca',
      onClick: () => confirmRemove(game)
    })

    actions.append(fav, launch, canRun, edit, remove)
    body.append(actions)
    li.append(figure, body)
    cardUpdaters.set(game.id, updateMedia)
    return li
  }

  function renderGrid() {
    cardUpdaters.clear()
    grid.replaceChildren()
    if (state.loading) {
      const li = createEl(doc, 'li', 'kolnd-library__placeholder', 'Carregando biblioteca…')
      grid.append(li)
      return
    }
    if (state.error) return
    const games = filterAndSortGames(state.games, currentFilters())
    if (games.length === 0) {
      const empty = createEl(doc, 'li', 'kolnd-library__empty surface-card')
      if (state.games.length === 0) {
        empty.append(
          createEl(doc, 'strong', null, 'Sua biblioteca está vazia.'),
          createEl(
            doc,
            'span',
            null,
            'Use "Buscar jogos instalados" para importar da Steam, Epic Games e Minecraft Launcher, ou adicione um executável manualmente.'
          )
        )
      } else {
        empty.append(
          createEl(doc, 'strong', null, 'Nenhum jogo encontrado.'),
          createEl(doc, 'span', null, 'Ajuste a busca ou limpe os filtros selecionados.')
        )
      }
      grid.append(empty)
      return
    }
    for (const game of games) grid.append(buildCard(game))
  }

  function renderAll() {
    syncFilterButtons()
    renderCollections()
    renderStatus()
    renderGrid()
    updateCount()
  }

  // ── Carregamento ───────────────────────────────────────────────────────

  async function loadMedia() {
    const games = state.games.slice()
    await Promise.allSettled(
      games.map(async (game) => {
        if (destroyed) return
        if (game.iconPath && !state.icons.has(game.id)) {
          try {
            const url = await call('games_get_icon', { id: game.id })
            if (!destroyed && url) {
              state.icons.set(game.id, url)
              cardUpdaters.get(game.id)?.()
            }
          } catch {
            // Ícone é opcional: o card cai no fallback visual.
          }
        }
        if (game.coverPath && !state.covers.has(game.id)) {
          try {
            const url = await call('games_get_cover', { id: game.id })
            if (!destroyed && url) {
              state.covers.set(game.id, url)
              cardUpdaters.get(game.id)?.()
            }
          } catch {
            // Capa é opcional: o card cai no ícone/fallback.
          }
        }
      })
    )
  }

  async function load() {
    if (destroyed) return
    state.loading = true
    state.error = null
    renderStatus()
    renderGrid()
    updateCount()
    try {
      const [games, runningList] = await Promise.all([
        call('games_get'),
        call('games_running').catch(() => [])
      ])
      if (destroyed) return
      state.games = Array.isArray(games) ? games : []
      state.running = new Set(
        (Array.isArray(runningList) ? runningList : [])
          .map((item) => item?.id)
          .filter((id) => typeof id === 'string')
      )
      state.loading = false
      renderAll()
      void loadMedia()
    } catch (err) {
      if (destroyed) return
      state.loading = false
      state.error = errorMessage(err)
      renderAll()
    }
  }

  async function reloadGames() {
    const games = await call('games_get')
    if (destroyed) return
    state.games = Array.isArray(games) ? games : []
    renderAll()
    void loadMedia()
  }

  // ── Ações ──────────────────────────────────────────────────────────────

  async function toggleFavorite(game) {
    if (state.busyIds.has(game.id)) return
    state.busyIds.add(game.id)
    try {
      const saved = await call('games_update', {
        id: game.id,
        patch: { favorite: !isFavorite(game) }
      })
      upsertGame(saved)
      renderGrid()
      updateCount()
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.busyIds.delete(game.id)
    }
  }

  async function handleLaunch(game) {
    if (state.busyIds.has(game.id)) return
    state.busyIds.add(game.id)
    renderGrid()
    try {
      if (state.running.has(game.id)) {
        const result = await call('games_stop', { id: game.id })
        state.running.delete(game.id)
        if (result?.stopped) {
          const extra = result.playtimeSeconds
            ? ` Tempo registrado: ${formatPlaytime(result.playtimeSeconds)}.`
            : ''
          showToast('success', `Jogo encerrado.${extra}`)
        } else {
          showToast('info', 'O jogo já não estava em execução.')
        }
        await reloadGames()
      } else {
        const result = await call('games_launch', { id: game.id })
        state.running.add(game.id)
        showToast('success', result?.alreadyRunning ? 'O jogo já está aberto.' : 'Jogo iniciado.')
      }
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.busyIds.delete(game.id)
      if (!destroyed) {
        renderGrid()
        updateCount()
      }
    }
  }

  async function handleImport() {
    if (state.importing) return
    state.importing = true
    setButtonDisabled(importGroup, true)
    importGroup.button.textContent = 'Buscando jogos…'
    try {
      const report = await call('games_import_source', { source: 'all' })
      const imported = Number(report?.imported) || 0
      showToast(imported > 0 ? 'success' : 'info', summarizeImportReport(report))
      await reloadGames()
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.importing = false
      setButtonDisabled(importGroup, false)
      importGroup.button.textContent = 'Buscar jogos instalados'
      if (!destroyed) syncFilterButtons()
    }
  }

  // ── Modais ─────────────────────────────────────────────────────────────

  function trackModal(modalOptions) {
    let modal = null
    modal = createModal({
      doc,
      win,
      ...modalOptions,
      onClose: (info) => {
        if (modal) ownedModals.delete(modal)
        modal?.destroy()
        if (typeof modalOptions.onClose === 'function') modalOptions.onClose(info)
      }
    })
    ownedModals.add(modal)
    modal.open()
    return modal
  }

  function showFieldError(field, message) {
    field.error.textContent = message ?? ''
    field.error.hidden = !message
    field.input.setAttribute('aria-invalid', message ? 'true' : 'false')
  }

  function openGameFormModal(existing = null) {
    const isEdit = Boolean(existing)
    modalCounter += 1
    const suffix = `form-${modalCounter}`
    const form = createEl(doc, 'div', 'kolnd-library__form')
    const nameField = createField(doc, {
      id: `kolnd-game-name-${suffix}`,
      label: 'Nome do jogo',
      value: existing?.name ?? '',
      placeholder: 'Ex.: Meu jogo',
      maxLength: MAX_GAME_NAME_LENGTH
    })
    const exeField = createField(doc, {
      id: `kolnd-game-exe-${suffix}`,
      label: 'Caminho do executável',
      value: existing?.exePath ?? '',
      placeholder: 'C:\\Jogos\\MeuJogo\\game.exe',
      maxLength: MAX_EXE_PATH_LENGTH
    })
    const collectionsField = createField(doc, {
      id: `kolnd-game-collections-${suffix}`,
      label: 'Coleções (separadas por vírgula)',
      value: (Array.isArray(existing?.collections) ? existing.collections : []).join(', '),
      placeholder: 'Ação, RPG',
      maxLength: 400
    })

    const favoriteWrap = createEl(doc, 'label', 'kolnd-library__check')
    const favoriteInput = createEl(doc, 'input')
    favoriteInput.type = 'checkbox'
    favoriteInput.checked = existing?.favorite === true
    favoriteWrap.append(favoriteInput, doc.createTextNode(' Favorito'))

    const formError = createEl(doc, 'p', 'kolnd-library__form-error')
    formError.setAttribute('role', 'alert')
    formError.hidden = true

    let pendingIconDataUrl = null
    let pendingCoverDataUrl = null
    const mediaFields = []

    if (isEdit) {
      const mediaWrap = createEl(doc, 'div', 'kolnd-library__media-fields')
      const makeFileField = (label, accept, maxBytes) => {
        const wrap = createEl(doc, 'div', 'kolnd-library__field')
        const labelEl = createEl(doc, 'label', 'kolnd-library__label', label)
        const input = createEl(doc, 'input', 'kolnd-library__file')
        input.type = 'file'
        input.accept = accept
        const hint = createEl(doc, 'p', 'kolnd-library__field-hint', 'PNG, JPG ou WebP.')
        wrap.append(labelEl, input, hint)
        return { wrap, input, hint, maxBytes }
      }
      const iconFile = makeFileField(
        'Trocar ícone (opcional)',
        'image/png,image/jpeg,image/webp',
        ICON_MAX_BYTES
      )
      const coverFile = makeFileField(
        'Trocar capa (opcional)',
        'image/png,image/jpeg,image/webp',
        COVER_MAX_BYTES
      )
      const wireFile = (field, setPending, tooBigMessage) => {
        field.input.addEventListener('change', async () => {
          const file = field.input.files?.[0]
          if (!file) return
          if (file.size > field.maxBytes) {
            field.hint.textContent = tooBigMessage
            field.input.value = ''
            return
          }
          try {
            const dataUrl = await readFileAsDataUrl(win, file)
            setPending(dataUrl || null)
            field.hint.textContent = `Selecionado: ${file.name}`
          } catch (err) {
            field.hint.textContent = errorMessage(err)
            field.input.value = ''
          }
        })
      }
      wireFile(
        iconFile,
        (value) => {
          pendingIconDataUrl = value
        },
        'A imagem é muito grande (máx. 4 MB).'
      )
      wireFile(
        coverFile,
        (value) => {
          pendingCoverDataUrl = value
        },
        'A imagem é muito grande (máx. 8 MB).'
      )
      mediaFields.push(iconFile.wrap, coverFile.wrap)
    }

    form.append(
      nameField.wrap,
      exeField.wrap,
      collectionsField.wrap,
      favoriteWrap,
      ...mediaFields,
      formError
    )

    let modal = null
    let saving = false

    const save = async () => {
      const validation = validateGameForm({
        name: nameField.input.value,
        exePath: exeField.input.value,
        collectionsText: collectionsField.input.value
      })
      showFieldError(nameField, validation.errors.name)
      showFieldError(exeField, validation.errors.exePath)
      showFieldError(collectionsField, validation.errors.collectionsText)
      formError.hidden = true
      if (!validation.ok) {
        const firstInvalid = [nameField, exeField, collectionsField].find(
          (field) => !field.error.hidden
        )
        firstInvalid?.input.focus()
        return false
      }
      const { name, exePath, collections } = validation.values
      const favorite = favoriteInput.checked
      try {
        let saved
        if (isEdit) {
          saved = await call('games_update', {
            id: existing.id,
            patch: { name, exePath, collections, favorite }
          })
          if (pendingIconDataUrl) {
            saved = await call('games_set_icon', { id: existing.id, dataUrl: pendingIconDataUrl })
          }
          if (pendingCoverDataUrl) {
            saved = await call('games_set_cover', { id: existing.id, dataUrl: pendingCoverDataUrl })
          }
        } else {
          saved = await call('games_add', {
            input: { name, exePath, collections, favorite }
          })
        }
        upsertGame(saved)
        modal?.close('save')
        showToast('success', isEdit ? 'Jogo atualizado.' : 'Jogo adicionado à biblioteca.')
        renderAll()
        replaceGameMedia(saved)
      } catch (err) {
        formError.textContent = errorMessage(err)
        formError.hidden = false
      }
      return true
    }

    modal = trackModal({
      title: isEdit ? 'Editar jogo' : 'Adicionar jogo',
      description: isEdit
        ? 'Altere nome, executável, coleções e mídia do jogo.'
        : 'Cadastre um executável manualmente. O Hub não baixa jogos.',
      content: form,
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'save',
          label: 'Salvar',
          variant: 'primary',
          primary: true,
          closeOnClick: false,
          onClick: async () => {
            if (saving) return false
            saving = true
            try {
              await save()
            } finally {
              saving = false
            }
            return false
          }
        }
      ]
    })
    const firstInput = nameField.input
    if (firstInput && typeof firstInput.focus === 'function') firstInput.focus()
  }

  function confirmRemove(game) {
    let removing = false
    let modal = null
    modal = trackModal({
      title: 'Remover jogo',
      description: 'O jogo sai do Hub, mas os arquivos no PC não são apagados.',
      destructive: true,
      content: `Remover "${game.name}" da sua biblioteca?`,
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'remove',
          label: 'Remover',
          variant: 'danger',
          primary: true,
          closeOnClick: false,
          onClick: async () => {
            if (removing) return false
            removing = true
            try {
              await call('games_remove', { id: game.id })
              state.games = state.games.filter((item) => item.id !== game.id)
              state.icons.delete(game.id)
              state.covers.delete(game.id)
              state.running.delete(game.id)
              modal?.close('removed')
              showToast('success', 'Jogo removido da biblioteca.')
              renderAll()
            } catch (err) {
              showToast('error', errorMessage(err))
            } finally {
              removing = false
            }
            return false
          }
        }
      ]
    })
  }

  function buildCanRunContent(game, result) {
    const wrap = createEl(doc, 'div', 'kolnd-library__canrun')
    const info = verdictInfo(result?.verdict)
    const verdict = createEl(
      doc,
      'p',
      `kolnd-library__verdict kolnd-library__verdict--${info.tone}`,
      info.label
    )
    wrap.append(verdict)
    if (result?.summary) wrap.append(createEl(doc, 'p', 'kolnd-library__summary', result.summary))

    const sourceLabels = {
      custom: 'Requisitos informados manualmente.',
      catalog: 'Requisitos do catálogo local do Hub.',
      generic: 'Estimativa genérica (jogo fora do catálogo local).'
    }
    const sourceText = sourceLabels[result?.source]
    if (sourceText) wrap.append(createEl(doc, 'p', 'kolnd-library__hint', sourceText))

    const hwLines = hardwareLines(result?.hardware)
    if (hwLines.length > 0) {
      const hw = createEl(doc, 'section', 'kolnd-library__canrun-section')
      hw.append(createEl(doc, 'h3', 'kolnd-library__section-title', 'Seu PC'))
      const list = createEl(doc, 'ul', 'kolnd-library__hw-list')
      for (const line of hwLines) list.append(createEl(doc, 'li', null, line))
      hw.append(list)
      wrap.append(hw)
    }

    const addChecks = (title, checks) => {
      if (!Array.isArray(checks) || checks.length === 0) return
      const section = createEl(doc, 'section', 'kolnd-library__canrun-section')
      section.append(createEl(doc, 'h3', 'kolnd-library__section-title', title))
      const table = createEl(doc, 'table', 'kolnd-library__checks')
      const thead = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const label of ['Requisito', 'Mínimo', 'Seu PC', 'Status']) {
        const th = createEl(doc, 'th', null, label)
        th.scope = 'col'
        headRow.append(th)
      }
      thead.append(headRow)
      const tbody = doc.createElement('tbody')
      for (const check of checks) {
        const row = doc.createElement('tr')
        row.dataset.status = check.status
        row.append(
          createEl(doc, 'td', null, check.label),
          createEl(doc, 'td', null, check.required),
          createEl(doc, 'td', null, check.detected),
          createEl(doc, 'td', null, checkStatusLabel(check.status))
        )
        tbody.append(row)
      }
      table.append(thead, tbody)
      section.append(table)
      wrap.append(section)
    }
    addChecks('Requisitos mínimos', result?.minimumChecks)
    addChecks('Requisitos recomendados', result?.recommendedChecks)

    if (result?.requirements?.notes) {
      wrap.append(createEl(doc, 'p', 'kolnd-library__hint', result.requirements.notes))
    }
    return wrap
  }

  async function openCanRunModal(game) {
    try {
      const result = await call('games_can_run', { id: game.id, requirements: null })
      trackModal({
        title: `I CAN RUN? — ${game.name}`,
        description: 'Comparação local entre os requisitos do jogo e o hardware deste PC.',
        content: buildCanRunContent(game, result),
        actions: [{ key: 'close', label: 'Fechar', variant: 'secondary', cancel: true }]
      })
    } catch (err) {
      showToast('error', errorMessage(err))
    }
  }

  // ── Ciclo de vida ──────────────────────────────────────────────────────

  function destroy() {
    if (destroyed) return
    destroyed = true
    for (const modal of Array.from(ownedModals)) modal.destroy()
    ownedModals.clear()
    if (activeErrorState) {
      activeErrorState.destroy()
      activeErrorState = null
    }
    search.destroy()
    if (typeof root.remove === 'function') root.remove()
    if (ownToastRegion && typeof toastRegion.remove === 'function') toastRegion.remove()
    cardUpdaters.clear()
  }

  void load()

  return {
    getElement: () => root,
    load,
    refresh: load,
    destroy
  }
}
