import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AppIcon, classifyIcon } from './AppIcon'

// Base64 de PNG sem o prefixo `data:image/...` — o caso que já apareceu no
// config de um usuário e transbordava o card como texto.
const base64SemPrefixo = 'iVBORw0KGgoAAAANSUhEUg=='.repeat(20)
const dataUrl = `data:image/png;base64,${base64SemPrefixo}`

describe('classifyIcon', () => {
  it('reconhece data URL de imagem', () => {
    expect(classifyIcon(dataUrl)).toBe('image')
  })

  it('trata emoji curto como texto', () => {
    expect(classifyIcon('🐛')).toBe('text')
  })

  it('trata emoji composto como texto', () => {
    expect(classifyIcon('👨‍👩‍👧‍👦')).toBe('text')
  })

  it('cai no fallback para base64 sem prefixo', () => {
    expect(classifyIcon(base64SemPrefixo)).toBe('fallback')
  })

  it('cai no fallback para texto vazio ou só espaços', () => {
    expect(classifyIcon('')).toBe('fallback')
    expect(classifyIcon('   ')).toBe('fallback')
  })
})

describe('AppIcon', () => {
  it('renderiza <img> para data URL', () => {
    const html = renderToStaticMarkup(createElement(AppIcon, { icon: dataUrl, alt: 'Ícone' }))
    expect(html).toContain('<img')
    expect(html).toContain('data:image/png;base64,')
  })

  it('renderiza o emoji como texto', () => {
    const html = renderToStaticMarkup(createElement(AppIcon, { icon: '🎮' }))
    expect(html).toContain('🎮')
    expect(html).not.toContain('<img')
  })

  it('não despeja base64 sem prefixo como texto', () => {
    const html = renderToStaticMarkup(createElement(AppIcon, { icon: base64SemPrefixo }))
    expect(html).not.toContain('iVBORw0KGgo')
    expect(html).toContain('📦')
  })
})
