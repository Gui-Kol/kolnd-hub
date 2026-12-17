// Testes de lógica pura da tela Biblioteca de jogos (Task 12).

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkStatusLabel,
  collectGameCollections,
  createTauriInvoke,
  filterAndSortGames,
  formatOriginLabel,
  formatPlaytime,
  gameInitials,
  hardwareLines,
  normalizeSearchText,
  parseCollectionsText,
  summarizeImportReport,
  unwrapIpcResponse,
  utf8ByteLength,
  validateGameForm,
  verdictInfo,
  MAX_COLLECTION_NAME_LENGTH,
  MAX_EXE_PATH_LENGTH,
  MAX_GAME_COLLECTIONS,
  MAX_GAME_NAME_LENGTH
} from './libraryScreen.mjs'

const games = [
  {
    id: 'g2',
    name: 'Counter-Strike 2',
    origin: 'steam',
    favorite: false,
    collections: ['Ação', 'Multiplayer'],
    playtimeSeconds: 3600
  },
  {
    id: 'g1',
    name: 'Ação Total',
    origin: 'custom',
    favorite: true,
    collections: ['Ação'],
    playtimeSeconds: 90
  },
  {
    id: 'g3',
    name: 'Minecraft Launcher',
    origin: 'minecraft',
    favorite: false,
    collections: [],
    playtimeSeconds: null
  }
]

test('normalizeSearchText remove acentos, caixa e espaços', () => {
  assert.equal(normalizeSearchText('  Ação  '), 'acao')
  assert.equal(normalizeSearchText('ÁÉÍÓÚ Ç'), 'aeiou c')
  assert.equal(normalizeSearchText(null), '')
})

test('formatPlaytime formata segundos, minutos e horas em pt-BR', () => {
  assert.equal(formatPlaytime(null), 'Sem tempo registrado')
  assert.equal(formatPlaytime(0), 'Sem tempo registrado')
  assert.equal(formatPlaytime(-5), 'Sem tempo registrado')
  assert.equal(formatPlaytime(59), 'Menos de 1 min')
  assert.equal(formatPlaytime(60), '1 min')
  assert.equal(formatPlaytime(90), '1 min')
  assert.equal(formatPlaytime(3600), '1 h')
  assert.equal(formatPlaytime(5400), '1 h 30 min')
  assert.equal(formatPlaytime(7325), '2 h 2 min')
})

test('formatOriginLabel e gameInitials', () => {
  assert.equal(formatOriginLabel('steam'), 'Steam')
  assert.equal(formatOriginLabel('epic'), 'Epic Games')
  assert.equal(formatOriginLabel('minecraft'), 'Minecraft')
  assert.equal(formatOriginLabel('custom'), 'Personalizado')
  assert.equal(formatOriginLabel('desconhecida'), 'Personalizado')

  assert.equal(gameInitials('Counter-Strike 2'), 'CS')
  assert.equal(gameInitials('  '), '?')
  assert.equal(gameInitials('Minecraft Launcher'), 'ML')
})

test('collectGameCollections deduplica e ordena em pt-BR', () => {
  const collections = collectGameCollections(games)
  assert.deepEqual(collections, ['Ação', 'Multiplayer'])
  // "ação" duplicada com caixa/acento diferente não duplica.
  const dup = collectGameCollections([
    { collections: ['acao', 'Ação'] },
    { collections: ['  RPG ', '', null] },
    { collections: null }
  ])
  assert.deepEqual(dup, ['acao', 'RPG'])
  assert.deepEqual(collectGameCollections(null), [])
})

test('filterAndSortGames filtra por busca, favorito e coleção e ordena', () => {
  const sorted = filterAndSortGames(games, {})
  assert.deepEqual(
    sorted.map((game) => game.id),
    ['g1', 'g2', 'g3']
  )
  const favorites = filterAndSortGames(games, { onlyFavorites: true })
  assert.deepEqual(
    favorites.map((game) => game.id),
    ['g1']
  )
  const search = filterAndSortGames(games, { query: 'acao' })
  assert.deepEqual(
    search.map((game) => game.id),
    ['g1', 'g2']
  )
  const byCollection = filterAndSortGames(games, { collection: 'multiplayer' })
  assert.deepEqual(
    byCollection.map((game) => game.id),
    ['g2']
  )
  const combined = filterAndSortGames(games, {
    query: 'mine',
    onlyFavorites: false,
    collection: null
  })
  assert.deepEqual(
    combined.map((game) => game.id),
    ['g3']
  )
  assert.deepEqual(filterAndSortGames(null, {}), [])
})

test('parseCollectionsText divide, limpa e deduplica', () => {
  assert.deepEqual(parseCollectionsText(' Ação, RPG , acao,, '), ['Ação', 'RPG'])
  assert.deepEqual(parseCollectionsText(''), [])
  assert.deepEqual(parseCollectionsText(null), [])
})

test('validateGameForm aplica limites do IPC', () => {
  const ok = validateGameForm({
    name: '  Meu Jogo  ',
    exePath: '  C:\\Games\\jogo.exe ',
    collectionsText: 'Ação, RPG'
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.values, {
    name: 'Meu Jogo',
    exePath: 'C:\\Games\\jogo.exe',
    collections: ['Ação', 'RPG']
  })

  const empty = validateGameForm({ name: ' ', exePath: '', collectionsText: '' })
  assert.equal(empty.ok, false)
  assert.ok(empty.errors.name)
  assert.ok(empty.errors.exePath)

  const tooLongName = validateGameForm({
    name: 'x'.repeat(MAX_GAME_NAME_LENGTH + 1),
    exePath: 'C:\\a.exe'
  })
  assert.ok(tooLongName.errors.name)

  // Nome com acentos: limite é em bytes UTF-8 (mesmo do IPC).
  assert.equal(utf8ByteLength('é'.repeat(60)), 120)
  assert.equal(validateGameForm({ name: 'é'.repeat(60), exePath: 'C:\\a.exe' }).ok, true)
  assert.ok(validateGameForm({ name: 'é'.repeat(61), exePath: 'C:\\a.exe' }).errors.name)

  const tooLongExe = validateGameForm({
    name: 'Jogo',
    exePath: 'x'.repeat(MAX_EXE_PATH_LENGTH + 1)
  })
  assert.ok(tooLongExe.errors.exePath)

  const tooMany = validateGameForm({
    name: 'Jogo',
    exePath: 'C:\\a.exe',
    collectionsText: Array.from({ length: MAX_GAME_COLLECTIONS + 1 }, (_, i) => `C${i}`).join(',')
  })
  assert.ok(tooMany.errors.collectionsText)

  const longTag = validateGameForm({
    name: 'Jogo',
    exePath: 'C:\\a.exe',
    collectionsText: 'x'.repeat(MAX_COLLECTION_NAME_LENGTH + 1)
  })
  assert.ok(longTag.errors.collectionsText)
})

test('verdictInfo e checkStatusLabel cobrem vereditos e fallback', () => {
  assert.equal(verdictInfo('recommended').tone, 'success')
  assert.equal(verdictInfo('minimum').tone, 'warning')
  assert.equal(verdictInfo('unsupported').tone, 'danger')
  assert.equal(verdictInfo('unknown').tone, 'neutral')
  assert.equal(verdictInfo('desconhecido').tone, 'neutral')

  assert.equal(checkStatusLabel('pass'), 'OK')
  assert.equal(checkStatusLabel('fail'), 'Não atende')
  assert.equal(checkStatusLabel('unknown'), 'Não detectado')
})

test('summarizeImportReport descreve importação, duplicados e erros', () => {
  assert.equal(
    summarizeImportReport({
      imported: 2,
      sources: [
        { alreadyInLibrary: 1, errors: [] },
        { alreadyInLibrary: 0, errors: ['x'] }
      ]
    }),
    '2 jogos adicionados à biblioteca. 1 já estava na biblioteca. 1 erro durante a busca.'
  )
  assert.equal(
    summarizeImportReport({ imported: 1, sources: [{ alreadyInLibrary: 0, errors: [] }] }),
    '1 jogo adicionado à biblioteca.'
  )
  assert.equal(
    summarizeImportReport({ imported: 0, sources: [{ alreadyInLibrary: 3, errors: [] }] }),
    'Todos os jogos encontrados já estão na biblioteca.'
  )
  assert.equal(
    summarizeImportReport({ imported: 0, sources: [{ alreadyInLibrary: 0, errors: ['falha'] }] }),
    'A busca terminou com erros e nenhum jogo novo foi adicionado.'
  )
  assert.equal(summarizeImportReport({ imported: 0, sources: [] }), 'Nenhum jogo novo encontrado.')
  assert.equal(summarizeImportReport(null), 'Nenhum jogo novo encontrado.')
})

test('unwrapIpcResponse devolve data ou lança mensagem do backend', () => {
  assert.equal(unwrapIpcResponse({ success: true, data: 42 }), 42)
  assert.throws(
    () =>
      unwrapIpcResponse({ success: false, error: { code: 'invalid_argument', message: 'ruim' } }),
    /ruim/
  )
  assert.throws(() => unwrapIpcResponse({ success: false }), /Não foi possível concluir/)
  assert.throws(() => unwrapIpcResponse(null), /Resposta inválida/)
})

test('createTauriInvoke encontra os dois formatos do Tauri 2', async () => {
  assert.equal(createTauriInvoke({}), null)
  const calls = []
  const invokeA = createTauriInvoke({
    __TAURI__: {
      core: {
        invoke: async (command, args) => {
          calls.push([command, args])
          return { success: true, data: 'ok' }
        }
      }
    }
  })
  assert.deepEqual(await invokeA('games_get', { id: 'g1' }), { success: true, data: 'ok' })
  assert.deepEqual(calls, [['games_get', { id: 'g1' }]])

  const invokeB = createTauriInvoke({
    __TAURI_INTERNALS__: { invoke: async () => 'interno' }
  })
  assert.equal(await invokeB('games_get'), 'interno')
})

test('hardwareLines monta o resumo do PC', () => {
  assert.deepEqual(
    hardwareLines({
      cpuName: 'CPU Teste',
      cpuCores: 8,
      cpuGhz: 4.2,
      gpuName: 'GPU Teste',
      gpuVramMb: 8192,
      ramMb: 32768
    }),
    ['CPU: CPU Teste (8 núcleos • 4.2 GHz)', 'GPU: GPU Teste (8192 MB de VRAM)', 'RAM: 32768 MB']
  )
  assert.deepEqual(hardwareLines({}), [])
})
