// Testes do catálogo tipado actionHelpContent (Task 10) — sem DOM, `node --test`.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ACTION_HELP_CATEGORIES,
  ACTION_HELP_CATEGORY_LABELS,
  ACTION_HELP_ENTRIES,
  ACTION_HELP_FALLBACK,
  ACTION_HELP_ID_PATTERN,
  ACTION_HELP_IDS,
  actionHelpContent,
  getActionHelpContent,
  hasActionHelpContent,
  isActionHelpCategory,
  normalizeActionHelpId,
  resolveActionHelpContent,
  validateActionHelpCatalog
} from './actionHelpContent.mjs'

test('catálogo embarcado é congelado (mapa, entradas e detalhes)', () => {
  assert.ok(Object.isFrozen(ACTION_HELP_CATEGORIES))
  assert.ok(Object.isFrozen(ACTION_HELP_CATEGORY_LABELS))
  assert.ok(Object.isFrozen(ACTION_HELP_ENTRIES))
  assert.ok(Object.isFrozen(ACTION_HELP_IDS))
  assert.ok(Object.isFrozen(actionHelpContent))
  for (const entry of ACTION_HELP_ENTRIES) {
    assert.ok(Object.isFrozen(entry), `entrada ${entry.id} deveria estar congelada`)
    assert.ok(Object.isFrozen(entry.details), `detalhes de ${entry.id} deveriam estar congelados`)
  }
  assert.equal(ACTION_HELP_ENTRIES.length, ACTION_HELP_IDS.length)
  assert.deepEqual(
    ACTION_HELP_IDS,
    ACTION_HELP_ENTRIES.map((entry) => entry.id)
  )
  assert.equal(Object.keys(actionHelpContent).length, ACTION_HELP_IDS.length)
})

test('ids são únicos e seguem o padrão area.acao', () => {
  const unique = new Set(ACTION_HELP_IDS)
  assert.equal(unique.size, ACTION_HELP_IDS.length)
  for (const id of ACTION_HELP_IDS) {
    assert.match(id, ACTION_HELP_ID_PATTERN)
    assert.equal(normalizeActionHelpId(id), id)
    assert.equal(actionHelpContent[id].id, id)
  }
})

test('catálogo embarcado passa na validação e cobre todas as categorias', () => {
  assert.deepEqual(validateActionHelpCatalog(actionHelpContent), [])
  assert.deepEqual([...ACTION_HELP_CATEGORIES], ['button', 'shortcut', 'screen', 'general'])
  assert.deepEqual(ACTION_HELP_CATEGORY_LABELS, {
    button: 'Botão',
    shortcut: 'Atalho',
    screen: 'Tela',
    general: 'Geral'
  })
  for (const category of ACTION_HELP_CATEGORIES) {
    assert.equal(isActionHelpCategory(category), true)
    const found = ACTION_HELP_ENTRIES.some((entry) => entry.category === category)
    assert.equal(found, true, `categoria ${category} deveria ter ao menos uma entrada`)
  }
  assert.equal(isActionHelpCategory('outra'), false)
  assert.equal(isActionHelpCategory(null), false)
})

test('ids referenciados pelos botões e ações conhecidas existem no catálogo', () => {
  const required = [
    'common.save',
    'common.cancel',
    'common.details',
    'uninstall.hub',
    'library.remove',
    'shortcut.global-search',
    'shortcut.hud',
    'shortcut.big-picture',
    'shortcut.focus-mode',
    'screen.tools',
    'screen.library',
    'screen.chat',
    'screen.pc',
    'screen.ai',
    'screen.settings',
    'screen.big-picture',
    'screen.updates',
    'screen.first-run',
    'general.action-help',
    'general.focus-mode',
    'general.usage-log',
    'general.privacy'
  ]
  for (const id of required) {
    assert.equal(hasActionHelpContent(id), true, `id ausente: ${id}`)
    const entry = getActionHelpContent(id)
    assert.ok(entry)
    assert.ok(entry.title.trim().length > 0)
    assert.ok(entry.summary.trim().length > 0)
    assert.ok(Array.isArray(entry.details))
  }
})

test('textos do catálogo estão preenchidos em pt-BR e o atalho fixo da busca é "/"', () => {
  for (const entry of ACTION_HELP_ENTRIES) {
    assert.equal(typeof entry.title, 'string')
    assert.equal(typeof entry.summary, 'string')
    assert.ok(entry.title.trim())
    assert.ok(entry.summary.trim())
    for (const detail of entry.details) {
      assert.equal(typeof detail, 'string')
      assert.ok(detail.trim(), `detalhe vazio em ${entry.id}`)
    }
    assert.ok(
      entry.shortcut === null || (typeof entry.shortcut === 'string' && entry.shortcut.trim()),
      `atalho inválido em ${entry.id}`
    )
    const joined = [entry.title, entry.summary, ...entry.details].join(' ')
    assert.equal(/TODO|lorem|placeholder/i.test(joined), false, `texto provisório em ${entry.id}`)
  }
  assert.equal(getActionHelpContent('shortcut.global-search').shortcut, '/')
})

test('busca por id faz trim e devolve null para entradas ausentes ou inválidas', () => {
  assert.equal(getActionHelpContent('  common.save  ').id, 'common.save')
  assert.equal(getActionHelpContent('common.save'), actionHelpContent['common.save'])
  for (const missing of ['nao.existe', '', '   ', null, undefined, 42, {}]) {
    assert.equal(getActionHelpContent(missing), null)
  }
  assert.equal(hasActionHelpContent('nao.existe'), false)
  assert.equal(hasActionHelpContent('common.save'), true)
  assert.equal(getActionHelpContent('common.save', null), null)
  assert.equal(
    getActionHelpContent('__proto__'),
    null,
    'chaves herdadas de Object.prototype não podem vazar'
  )
})

test('busca aceita catálogo customizado (injeção/testes)', () => {
  const custom = {
    'teste.acao': Object.freeze({
      id: 'teste.acao',
      title: 'Ação de teste',
      category: 'button',
      summary: 'Resumo de teste.',
      details: Object.freeze([]),
      shortcut: null
    })
  }
  assert.equal(getActionHelpContent('teste.acao', custom).title, 'Ação de teste')
  assert.equal(getActionHelpContent('common.save', custom), null)
})

test('resolveActionHelpContent devolve a entrada do catálogo marcada como não-fallback', () => {
  const content = resolveActionHelpContent({ actionId: ' common.save ', title: 'Ignorado' })
  assert.equal(content.id, 'common.save')
  assert.equal(content.title, 'Salvar alterações')
  assert.equal(content.category, 'button')
  assert.equal(content.isFallback, false)
  assert.ok(Object.isFrozen(content))
})

test('resolveActionHelpContent cai no fallback pt-BR usando o título do gatilho', () => {
  const fallback = resolveActionHelpContent({
    actionId: 'exemplo.sem-catalogo',
    title: '  Ação nova  '
  })
  assert.equal(fallback.id, 'exemplo.sem-catalogo')
  assert.equal(fallback.title, 'Ação nova')
  assert.equal(fallback.category, 'general')
  assert.equal(fallback.summary, ACTION_HELP_FALLBACK.summary)
  assert.deepEqual([...fallback.details], [...ACTION_HELP_FALLBACK.details])
  assert.equal(fallback.shortcut, null)
  assert.equal(fallback.isFallback, true)
  assert.ok(Object.isFrozen(fallback))
  assert.ok(Object.isFrozen(fallback.details))

  const semTitulo = resolveActionHelpContent({ actionId: 'exemplo.sem-catalogo' })
  assert.equal(semTitulo.title, ACTION_HELP_FALLBACK.title)
  assert.equal(semTitulo.title, 'Ajuda')

  const vazio = resolveActionHelpContent()
  assert.equal(vazio.id, '')
  assert.equal(vazio.title, 'Ajuda')
  assert.equal(vazio.isFallback, true)
})

test('validateActionHelpCatalog aponta erros de estrutura sem lançar exceção', () => {
  assert.deepEqual(validateActionHelpCatalog({}), [])
  assert.ok(validateActionHelpCatalog(null).length === 1)
  assert.ok(validateActionHelpCatalog([]).length === 1)

  const invalid = {
    SemFormato: {},
    'teste.id': {
      id: 'outro.id',
      title: ' ',
      category: 'desconhecida',
      summary: '',
      details: ['ok', ''],
      shortcut: '   '
    },
    'teste.semDetalhes': {
      id: 'teste.semDetalhes',
      title: 'Título',
      category: 'button',
      summary: 'Resumo',
      details: 'não é lista',
      shortcut: null
    }
  }
  const errors = validateActionHelpCatalog(invalid)
  assert.ok(errors.some((error) => error.includes('SemFormato')))
  assert.ok(errors.some((error) => error.includes('id divergente')))
  assert.ok(errors.some((error) => error.includes('sem título')))
  assert.ok(errors.some((error) => error.includes('categoria inválida')))
  assert.ok(errors.some((error) => error.includes('sem resumo')))
  assert.ok(errors.some((error) => error.includes('detalhe vazio')))
  assert.ok(errors.some((error) => error.includes('atalho inválido')))
  assert.ok(errors.some((error) => error.includes('não são lista')))
})
