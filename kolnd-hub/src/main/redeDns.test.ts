import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getRedeDnsBackup: vi.fn(),
  setRedeDnsBackup: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('./store', () => ({
  getRedeDnsBackup: mocks.getRedeDnsBackup,
  setRedeDnsBackup: mocks.setRedeDnsBackup
}))
vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import {
  buildRedeDnsElevatedScript,
  buildRedeDnsLauncher,
  buildRedeDnsPingScript,
  buildRedeDnsReadScript,
  checkRedeDnsLauncherLength,
  encodePowerShellCommand,
  getRedeDnsStatus,
  isRedeDnsSupported,
  REDE_DNS_MAX_LAUNCHER_LENGTH,
  setRedeDnsSupportedForTests,
  testarRedeDns
} from './redeDns'
import { registerRedeDnsIpc } from './ipc/redeDns'

afterEach(() => {
  setRedeDnsSupportedForTests(null)
  mocks.handlers.clear()
  vi.clearAllMocks()
})

describe('scripts do PowerShell', () => {
  it('leitura combina adaptadores IPv4 e rotas padrão em JSON', () => {
    const script = buildRedeDnsReadScript()
    expect(script).toContain('Get-DnsClientServerAddress -AddressFamily IPv4')
    expect(script).toContain('Get-NetRoute -DestinationPrefix "0.0.0.0/0"')
    expect(script).toContain('ConvertTo-Json')
    expect(script).toContain('ServerAddresses')
  })

  it('ping usa propriedades e valida o gateway antes de montar o script', () => {
    const script = buildRedeDnsPingScript('192.168.0.1')
    expect(script).toContain("Test-Connection -Target '192.168.0.1' -Count 4")
    expect(script).toContain('Latency')
    expect(script).toContain('ResponseTime')
    expect(script).toContain('RoundtripTime')
    expect(script).toContain('Timeout')
    expect(buildRedeDnsPingScript('192.168.0.999')).toBeNull()
    expect(buildRedeDnsPingScript('example.com')).toBeNull()
  })

  it('script elevado monta Set-DnsClientServerAddress com IPs validados', () => {
    const script = buildRedeDnsElevatedScript({
      adapterIndex: 12,
      servers: ['1.1.1.1', '1.0.0.1']
    })
    expect(script).toContain('Set-DnsClientServerAddress -InterfaceIndex 12')
    expect(script).toContain("@('1.1.1.1','1.0.0.1')")
    expect(script).toContain('-ErrorAction Stop')
  })

  it('lista vazia restaura o automático (DHCP) por ResetServerAddresses', () => {
    const script = buildRedeDnsElevatedScript({ adapterIndex: 7, servers: [] })
    expect(script).toContain('Set-DnsClientServerAddress -InterfaceIndex 7 -ResetServerAddresses')
  })

  it('recusa índice não inteiro, IP inválido e mais de 4 servidores', () => {
    expect(buildRedeDnsElevatedScript({ adapterIndex: 1.5, servers: ['1.1.1.1'] })).toBeNull()
    expect(buildRedeDnsElevatedScript({ adapterIndex: 1, servers: ['999.1.1.1'] })).toBeNull()
    expect(
      buildRedeDnsElevatedScript({
        adapterIndex: 1,
        servers: ['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9']
      })
    ).toBeNull()
  })

  it('launcher abre UM UAC via -EncodedCommand e tem guarda de tamanho', () => {
    const encoded = encodePowerShellCommand('Write-Output 1')
    const launcher = buildRedeDnsLauncher(encoded)
    expect(launcher).toContain('Start-Process powershell.exe -Verb RunAs -Wait -PassThru')
    expect(launcher).toContain('-EncodedCommand')
    expect(launcher).toContain(encoded)
    expect(checkRedeDnsLauncherLength(launcher)).toBeNull()
    expect(checkRedeDnsLauncherLength('x'.repeat(REDE_DNS_MAX_LAUNCHER_LENGTH + 1))).toContain(
      'longo demais'
    )
  })
})

describe('gate de plataforma e status sem UAC', () => {
  it('fora do Windows, teste/status devolvem supported=false sem spawn', async () => {
    setRedeDnsSupportedForTests(false)
    expect(isRedeDnsSupported()).toBe(false)
    const teste = await testarRedeDns()
    expect(teste.supported).toBe(false)
    expect(teste.ranking).toEqual([])

    mocks.getRedeDnsBackup.mockReturnValueOnce(null)
    const status = await getRedeDnsStatus()
    expect(status.supported).toBe(false)
    expect(status.adapters).toEqual([])
  })
})

describe('IPC rede-dns', () => {
  it('recusa apply sem payload, com chave extra ou IP inválido', async () => {
    registerRedeDnsIpc()
    const apply = mocks.handlers.get('rede-dns:apply')
    expect(apply).toBeDefined()

    await expect(apply?.({})).resolves.toEqual({
      success: false,
      error: 'Parâmetro inválido: informe o adaptador e os IPs.'
    })
    await expect(
      apply?.({}, { adapterIndex: 1, servers: ['1.1.1.1'], extra: true })
    ).resolves.toMatchObject({ success: false })
    await expect(apply?.({}, { adapterIndex: 1, servers: ['999.1.1.1'] })).resolves.toMatchObject({
      success: false
    })
  })

  it('recusa argumentos extras em test/undo/status', async () => {
    registerRedeDnsIpc()
    await expect(mocks.handlers.get('rede-dns:test')?.({}, 'x')).resolves.toMatchObject({
      error: 'Parâmetro inválido: argumentos demais.'
    })
    await expect(mocks.handlers.get('rede-dns:undo')?.({}, 1)).resolves.toMatchObject({
      success: false
    })
    await expect(mocks.handlers.get('rede-dns:status')?.({}, 1)).resolves.toMatchObject({
      error: 'Parâmetro inválido: argumentos demais.'
    })
  })
})
