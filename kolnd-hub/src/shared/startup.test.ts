import { describe, expect, it } from 'vitest'
import {
  STARTUP_APPROVED_BYTES,
  STARTUP_ID_MAX_LENGTH,
  buildApprovedBytes,
  mergeStartupApproved,
  parseApprovedStatus,
  parseUwpState,
  psSingleQuote,
  splitStartupItems,
  validateStartupToggle,
  type StartupApprovedEntry,
  type StartupItem
} from './startup'

const base64 = (bytes: number[]): string => Buffer.from(bytes).toString('base64')

const item = (overrides: Partial<StartupItem> = {}): StartupItem => ({
  id: 'registro:usuario:App',
  name: 'App',
  path: 'C:\\App\\app.exe',
  location: 'registro',
  scope: 'usuario',
  status: 'enabled',
  origin: 'run',
  arch: '64',
  editable: true,
  approvedName: 'App',
  ...overrides
})

describe('parseApprovedStatus', () => {
  it('primeiro byte par (0x02/0x06) = habilitado', () => {
    expect(parseApprovedStatus(base64([0x02, 0, 0, 0]))).toBe('enabled')
    expect(parseApprovedStatus(base64([0x06, 0, 0, 0]))).toBe('enabled')
  })

  it('primeiro byte ímpar (0x03/0x07) = desabilitado', () => {
    expect(parseApprovedStatus(base64([0x03, 0, 0, 0]))).toBe('disabled')
    expect(parseApprovedStatus(base64([0x07, 0, 0, 0]))).toBe('disabled')
  })

  it('ausente, vazio ou inválido = habilitado', () => {
    expect(parseApprovedStatus(undefined)).toBe('enabled')
    expect(parseApprovedStatus(null)).toBe('enabled')
    expect(parseApprovedStatus('')).toBe('enabled')
    expect(parseApprovedStatus('não é base64')).toBe('enabled')
    expect(parseApprovedStatus(base64([]))).toBe('enabled')
  })
})

describe('buildApprovedBytes', () => {
  it('12 bytes com 0x02 no primeiro ao ativar e zero no restante', () => {
    const bytes = buildApprovedBytes(true)
    expect(bytes).toHaveLength(STARTUP_APPROVED_BYTES)
    expect(Array.from(bytes)).toEqual([0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  })

  it('12 bytes com 0x03 no primeiro ao desativar e zero no restante', () => {
    const bytes = buildApprovedBytes(false)
    expect(bytes).toHaveLength(STARTUP_APPROVED_BYTES)
    expect(Array.from(bytes)).toEqual([0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  })
})

describe('parseUwpState', () => {
  it('2/4 = habilitado; 0/1/3/desconhecido = desabilitado', () => {
    expect(parseUwpState(2)).toBe('enabled')
    expect(parseUwpState(4)).toBe('enabled')
    expect(parseUwpState(0)).toBe('disabled')
    expect(parseUwpState(1)).toBe('disabled')
    expect(parseUwpState(3)).toBe('disabled')
    expect(parseUwpState(undefined)).toBe('disabled')
  })
})

describe('mergeStartupApproved', () => {
  const entry = (overrides: Partial<StartupApprovedEntry> = {}): StartupApprovedEntry => ({
    origin: 'run',
    scope: 'usuario',
    name: 'App',
    value: base64([0x03, 0, 0, 0]),
    ...overrides
  })

  it('aplica desabilitado ao item correspondente e habilita os ausentes', () => {
    const items = [
      item(),
      item({ id: 'registro:usuario:Outro', name: 'Outro', approvedName: 'Outro' })
    ]
    const merged = mergeStartupApproved(items, [entry()])
    expect(merged[0].status).toBe('disabled')
    expect(merged[1].status).toBe('enabled')
    // Não muta a lista recebida.
    expect(items[0].status).toBe('enabled')
  })

  it('usa approvedName para itens de pasta e respeita escopo/origem', () => {
    const folder = item({
      id: 'pasta:usuario:Atalho',
      name: 'Atalho',
      origin: 'startup-folder',
      approvedName: 'Atalho.lnk'
    })
    const merged = mergeStartupApproved(
      [folder],
      [entry({ origin: 'startup-folder', name: 'Atalho.lnk' })]
    )
    expect(merged[0].status).toBe('disabled')
  })

  it('não deixa entrada de outro escopo/origem vazar para o item', () => {
    const merged = mergeStartupApproved([item()], [entry({ scope: 'sistema' })])
    expect(merged[0].status).toBe('enabled')
  })

  it('mantém o status dos itens UWP (vem do State, não do Approved)', () => {
    const uwp = item({
      id: 'uwp:Pacote_abc:Task',
      origin: 'uwp',
      editable: false,
      status: 'disabled'
    })
    const merged = mergeStartupApproved([uwp], [entry({ name: 'Pacote_abc:Task' })])
    expect(merged[0].status).toBe('disabled')
  })
})

describe('splitStartupItems', () => {
  it('lista vazia devolve os dois grupos vazios', () => {
    expect(splitStartupItems([])).toEqual({ gerenciaveis: [], somenteLeitura: [] })
  })

  it('UWP vai para somente leitura mesmo com editable true', () => {
    const uwp = item({ id: 'uwp:Pacote_abc:Task', origin: 'uwp', editable: true })
    expect(splitStartupItems([uwp])).toEqual({ gerenciaveis: [], somenteLeitura: [uwp] })
  })

  it('item com editable false vai para somente leitura', () => {
    const readOnly = item({ id: 'registro:usuario:Tarefa', editable: false })
    expect(splitStartupItems([readOnly])).toEqual({
      gerenciaveis: [],
      somenteLeitura: [readOnly]
    })
  })

  it('separa itens mistos preservando a ordem original em cada grupo', () => {
    const run = item({ id: 'registro:usuario:Run' })
    const uwp = item({ id: 'uwp:Pacote:Task', origin: 'uwp', editable: false })
    const folder = item({ id: 'pasta:usuario:Atalho', origin: 'startup-folder' })
    const locked = item({ id: 'registro:usuario:Locked', editable: false })

    const split = splitStartupItems([run, uwp, folder, locked])
    expect(split.gerenciaveis.map((i) => i.id)).toEqual([run.id, folder.id])
    expect(split.somenteLeitura.map((i) => i.id)).toEqual([uwp.id, locked.id])
  })

  it('todos gerenciáveis deixa somente leitura vazio', () => {
    const items = [item({ id: 'registro:usuario:A' }), item({ id: 'registro:usuario:B' })]
    expect(splitStartupItems(items)).toEqual({ gerenciaveis: items, somenteLeitura: [] })
    expect(splitStartupItems(items).gerenciaveis).not.toBe(items)
  })
})

describe('psSingleQuote', () => {
  it('dobra apóstrofos e protege cifrão/barra', () => {
    expect(psSingleQuote("C:\\O'Brien\\$app.exe")).toBe("'C:\\O''Brien\\$app.exe'")
  })

  it('neutraliza tentativa de quebrar o literal', () => {
    const malicious = "x'; Remove-Item C:\\ -Recurse; '"
    expect(psSingleQuote(malicious)).toBe("'x''; Remove-Item C:\\ -Recurse; '''")
  })
})

describe('validateStartupToggle', () => {
  it('aceita payload exato com id de Run/pasta', () => {
    expect(validateStartupToggle({ id: 'registro:usuario:App', enabled: true })).toEqual({
      ok: true,
      value: { id: 'registro:usuario:App', enabled: true }
    })
    expect(validateStartupToggle({ id: 'pasta:sistema:Atalho.lnk', enabled: false })).toEqual({
      ok: true,
      value: { id: 'pasta:sistema:Atalho.lnk', enabled: false }
    })
  })

  it('recusa chaves extras, tipos errados e ids fora do padrão', () => {
    expect(validateStartupToggle({ id: 'registro:usuario:App', enabled: true, x: 1 }).ok).toBe(
      false
    )
    expect(validateStartupToggle({ id: 'registro:usuario:App' }).ok).toBe(false)
    expect(validateStartupToggle({ id: 42, enabled: true }).ok).toBe(false)
    expect(validateStartupToggle({ id: 'registro:usuario:App', enabled: 'sim' }).ok).toBe(false)
    expect(validateStartupToggle({ id: '', enabled: true }).ok).toBe(false)
    expect(validateStartupToggle({ id: '   ', enabled: true }).ok).toBe(false)
    expect(validateStartupToggle({ id: 'outro:usuario:App', enabled: true }).ok).toBe(false)
    expect(validateStartupToggle(null).ok).toBe(false)
    expect(validateStartupToggle([]).ok).toBe(false)
  })

  it('recusa id acima do limite', () => {
    const id = `registro:usuario:${'a'.repeat(STARTUP_ID_MAX_LENGTH)}`
    expect(validateStartupToggle({ id, enabled: true }).ok).toBe(false)
  })

  it('recusa itens UWP com orientação para Configurações', () => {
    const result = validateStartupToggle({ id: 'uwp:Pacote_abc:Task', enabled: false })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('Configurações > Apps > Inicialização')
  })
})
