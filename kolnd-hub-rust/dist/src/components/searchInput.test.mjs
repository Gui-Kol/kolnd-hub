// Testes de lógica pura do SearchInput (Task 11) — sem DOM, via `node --test`.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SEARCH_INPUT_CLASS,
  SEARCH_INPUT_DEFAULT_CLEAR_LABEL,
  SEARCH_INPUT_DEFAULT_LABEL,
  isSearchInputClearable,
  nextSearchInputId,
  normalizeSearchValue,
  resolveSearchClearLabel,
  resolveSearchFieldState,
  resolveSearchKeyAction,
  resolveSearchLabelText,
  searchInputClassNames
} from './searchInput.mjs'

test('constant de base do SearchInput', () => {
  assert.equal(SEARCH_INPUT_CLASS, 'kolnd-search')
  assert.equal(SEARCH_INPUT_DEFAULT_LABEL, 'Buscar')
  assert.equal(SEARCH_INPUT_DEFAULT_CLEAR_LABEL, 'Limpar busca')
})

test('normalizeSearchValue converte valores e zera nulos', () => {
  assert.equal(normalizeSearchValue('abc'), 'abc')
  assert.equal(normalizeSearchValue(''), '')
  assert.equal(normalizeSearchValue(null), '')
  assert.equal(normalizeSearchValue(undefined), '')
  assert.equal(normalizeSearchValue(42), '42')
  assert.equal(normalizeSearchValue(0), '0')
})

test('botão limpar só aparece quando há texto', () => {
  assert.equal(isSearchInputClearable('a'), true)
  assert.equal(isSearchInputClearable(' '), true, 'espaço é texto digitado')
  assert.equal(isSearchInputClearable(''), false)
  assert.equal(isSearchInputClearable(null), false)
  assert.equal(isSearchInputClearable(undefined), false)
})

test('label associado cai para placeholder e depois "Buscar"', () => {
  assert.equal(resolveSearchLabelText({ label: '  Buscar jogos  ' }), 'Buscar jogos')
  assert.equal(
    resolveSearchLabelText({ label: '   ', placeholder: 'Nome do jogo…' }),
    'Nome do jogo…'
  )
  assert.equal(resolveSearchLabelText({ placeholder: '  ' }), 'Buscar')
  assert.equal(resolveSearchLabelText(), 'Buscar')
  assert.equal(resolveSearchLabelText({ label: 99 }), 'Buscar')
})

test('rótulo do botão limpar tem padrão pt-BR', () => {
  assert.equal(resolveSearchClearLabel('Limpar filtro'), 'Limpar filtro')
  assert.equal(resolveSearchClearLabel('   '), 'Limpar busca')
  assert.equal(resolveSearchClearLabel(undefined), 'Limpar busca')
  assert.equal(resolveSearchClearLabel(null), 'Limpar busca')
})

test('Esc limpa apenas quando há texto', () => {
  assert.equal(resolveSearchKeyAction({ key: 'Escape', value: 'jogo' }), 'clear')
  assert.equal(resolveSearchKeyAction({ key: 'Esc', value: 'jogo' }), 'clear')
  assert.equal(resolveSearchKeyAction({ key: 'Escape', value: '' }), 'none')
  assert.equal(resolveSearchKeyAction({ key: 'Escape', value: null }), 'none')
  assert.equal(resolveSearchKeyAction({ key: 'Enter', value: 'jogo' }), 'none')
  assert.equal(resolveSearchKeyAction({ key: 'a', value: 'jogo' }), 'none')
  assert.equal(resolveSearchKeyAction(), 'none')
})

test('estado do campo normaliza disabled/invalid', () => {
  assert.deepEqual(resolveSearchFieldState(), { disabled: false, invalid: false })
  assert.deepEqual(resolveSearchFieldState({ disabled: true }), { disabled: true, invalid: false })
  assert.deepEqual(resolveSearchFieldState({ invalid: 1 }), { disabled: false, invalid: true })
  assert.deepEqual(resolveSearchFieldState({ disabled: 0, invalid: '' }), {
    disabled: false,
    invalid: false
  })
  assert.ok(Object.isFrozen(resolveSearchFieldState()))
})

test('classes combinam base + extra', () => {
  assert.equal(searchInputClassNames(), 'kolnd-search')
  assert.equal(searchInputClassNames({ className: '  topbar-busca ' }), 'kolnd-search topbar-busca')
  assert.equal(searchInputClassNames({ className: '   ' }), 'kolnd-search')
  assert.equal(searchInputClassNames({ className: 5 }), 'kolnd-search')
})

test('nextSearchInputId gera ids únicos e prefixados', () => {
  const a = nextSearchInputId()
  const b = nextSearchInputId()
  assert.match(a, /^kolnd-search-\d+$/)
  assert.notEqual(a, b)
  assert.match(nextSearchInputId('busca'), /^busca-\d+$/)
  assert.notEqual(nextSearchInputId('busca'), nextSearchInputId('busca'))
})
