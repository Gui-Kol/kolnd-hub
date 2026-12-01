/*
 * Hook `afterPack` do electron-builder: aplica Electron Fuses no .exe empacotado.
 *
 * Sem os fuses, o binário do Absolem aceita `ELECTRON_RUN_AS_NODE`,
 * `NODE_OPTIONS` e `--inspect`: qualquer processo local que consiga executar o
 * .exe (que pede admin) pode rodar código Node arbitrário no contexto do app.
 * Este script desliga essas portas após o pack e antes de qualquer assinatura.
 *
 * O que é aplicado (Electron 28.3.3, wire de 7 fuses):
 *  - RunAsNode: false                              (ignora ELECTRON_RUN_AS_NODE)
 *  - EnableNodeOptionsEnvironmentVariable: false   (ignora NODE_OPTIONS)
 *  - EnableNodeCliInspectArguments: false          (ignora --inspect/--inspect-brk)
 *  - OnlyLoadAppFromAsar: true                     (só carrega resources/app.asar)
 *
 * O que NÃO é aplicado de propósito:
 *  - EnableEmbeddedAsarIntegrityValidation: no Electron 28.3.3 a validação de
 *    integridade do app.asar só existe no macOS (docs/tutorial/asar-integrity.md
 *    e fuses.json5 da v28.3.3). Ligar no Windows não traz ganho e não é
 *    suportado; fica preparado para o upgrade de Electron.
 *  - LoadBrowserProcessSpecificV8Snapshot: exigiria o
 *    browser_v8_context_snapshot.bin no pacote; desnecessário para a segurança.
 *  - GrantFileProtocolExtraPrivileges: nem existe no wire do Electron 28
 *    (foi adicionado depois); no 28 o comportamento padrão é necessário para o
 *    renderer carregar assets via file://.
 *
 * O hook é idempotente: reaplicar os mesmos valores não muda os bytes. Se o
 * fuse não puder ser aplicado ou lido de volta no estado esperado, o build
 * falha com erro explícito (não há fallback silencioso).
 */
const { existsSync } = require('node:fs')
const { join } = require('node:path')

function log(message) {
  process.stdout.write(`[absolem:fuses] ${message}\n`)
}

module.exports = async function afterPack(context) {
  const platform = context.electronPlatformName

  if (platform !== 'win32') {
    // O Absolem só é distribuído como .exe pelo bundle do Kolnd Hub. Não
    // inventamos caminho de binário para outras plataformas.
    log(`plataforma "${platform}" ignorada: os fuses são aplicados no .exe do Windows.`)
    return
  }

  const productFilename = context.packager?.appInfo?.productFilename
  if (!productFilename) {
    throw new Error(
      '[absolem:fuses] context.packager.appInfo.productFilename ausente; ' +
        'não é possível localizar o executável empacotado.'
    )
  }

  const appOutDir = context.appOutDir
  if (!appOutDir) {
    throw new Error('[absolem:fuses] context.appOutDir ausente; não é possível localizar o pacote.')
  }

  const exePath = join(appOutDir, `${productFilename}.exe`)
  if (!existsSync(exePath)) {
    throw new Error(`[absolem:fuses] executável não encontrado em "${exePath}".`)
  }

  // OnlyLoadAppFromAsar só faz sentido se o app.asar realmente existir: sem
  // ele o Electron não encontra código para carregar e o app não inicia.
  const asarPath = join(appOutDir, 'resources', 'app.asar')
  if (!existsSync(asarPath)) {
    throw new Error(
      `[absolem:fuses] "resources/app.asar" não existe em "${appOutDir}". ` +
        'OnlyLoadAppFromAsar seria aplicado sobre um pacote quebrado; abortando.'
    )
  }

  // `@electron/fuses` é ESM-only; este hook roda como CommonJS.
  const { flipFuses, getCurrentFuseWire, FuseState, FuseVersion, FuseV1Options } =
    await import('@electron/fuses')

  const wanted = [
    ['RunAsNode', FuseV1Options.RunAsNode, FuseState.DISABLE],
    [
      'EnableNodeOptionsEnvironmentVariable',
      FuseV1Options.EnableNodeOptionsEnvironmentVariable,
      FuseState.DISABLE
    ],
    [
      'EnableNodeCliInspectArguments',
      FuseV1Options.EnableNodeCliInspectArguments,
      FuseState.DISABLE
    ],
    ['OnlyLoadAppFromAsar', FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE]
  ]

  const before = await getCurrentFuseWire(exePath)
  const wireLength = Object.keys(before).filter((key) => key !== 'version').length
  if (wireLength <= FuseV1Options.OnlyLoadAppFromAsar) {
    throw new Error(
      `[absolem:fuses] wire de fuses com ${wireLength} posições não cobre ` +
        'OnlyLoadAppFromAsar; o Electron empacotado é antigo demais para este hook.'
    )
  }
  log(`wire de fuses v${before.version} com ${wireLength} posições em "${exePath}".`)

  const config = {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true
    // EnableEmbeddedAsarIntegrityValidation: NÃO ligar no Electron 28 (só macOS).
  }

  let sentinels
  try {
    sentinels = await flipFuses(exePath, config)
  } catch (error) {
    throw new Error(
      `[absolem:fuses] falha ao gravar os fuses em "${exePath}": ` +
        `${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (sentinels < 1) {
    throw new Error(`[absolem:fuses] nenhum sentinela de fuse encontrado em "${exePath}".`)
  }

  // Lê de volta e confirma byte a byte. Sem isso um "sucesso" do flip não
  // prova nada: o build tem que falhar se o exe ficou sem a proteção.
  const after = await getCurrentFuseWire(exePath)
  const mismatches = wanted.filter(([, option, state]) => after[option] !== state)
  if (mismatches.length > 0) {
    const names = mismatches.map(([name]) => name).join(', ')
    throw new Error(`[absolem:fuses] fuses não aplicados como esperado (${names}).`)
  }

  const applied = wanted.map(([name]) => name).join(', ')
  log(`fuses verificados no exe: ${applied}.`)
  if (after[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] === FuseState.ENABLE) {
    throw new Error(
      '[absolem:fuses] EnableEmbeddedAsarIntegrityValidation está ligado, mas o ' +
        'Electron 28.3.3 não valida integridade de asar no Windows; desligue o fuse.'
    )
  }
  log('EnableEmbeddedAsarIntegrityValidation continua desligado (só macOS no Electron 28.3.3).')
}
