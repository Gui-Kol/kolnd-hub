# build-installer.ps1 -- gera o instalador Windows (NSIS) do Kolnd Hub (Tauri 2)
# embutindo o Absolem. Build de teste SEM assinatura (Task 26 cuida de
# SHA-256SUMS/Authenticode).
#
# O que o script faz:
#   1. Espelha o Absolem (build win-unpacked) para resources/programs/Absolem
#      (origem: Absolem/dist/win-unpacked; fallback leitura:
#      kolnd-hub/resources/programs/Absolem; ou reaproveita o destino com
#      -SkipAbsolemSync). Tambem gera resources/programs/Absolem quando rodado
#      pela primeira vez.
#   2. Garante um dist/index.html placeholder se dist/ ainda nao existir (o
#      frontend real do ciclo ainda nao tem entry; dist/ e ignorado pelo git).
#   3. Prepara uma copia temporaria de `tauri.conf.json` em `src-tauri/` com os
#      caminhos do bundle convertidos para absolutos, porque o Tauri CLI exige
#      `tauri.conf.json` e `Cargo.toml` no mesmo diretorio (a config canonica
#      deste projeto fica na raiz, lida por build.rs/main.rs via
#      `../tauri.conf.json`). O arquivo temporario e removido no finally.
#   4. Roda `@tauri-apps/cli` (npx) `build --no-sign` (NSIS, currentUser),
#      usando a toolchain Rust ativa. Nesta maquina sem Build Tools MSVC:
#        $env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
#        $env:PATH = "$env:USERPROFILE\.cargo\bin;C:\msys64\ucrt64\bin;$env:PATH"
#      (o script adiciona esses diretorios ao PATH quando existem).
#
# Uso:
#   powershell -ExecutionPolicy Bypass -File scripts\build-installer.ps1
#   ... -SkipAbsolemSync   # reaproveita resources/programs/Absolem ja copiado
#   ... -DebugBuild        # perfil debug (nao e o artefato de distribuicao)
#
# Saida: target\<release|debug>\bundle\nsis\Kolnd Hub_<versao>_<arch>-setup.exe

[CmdletBinding()]
param(
    [switch]$SkipAbsolemSync,
    [switch]$DebugBuild,
    [string]$TauriCliVersion = '2.13.1'
)

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$RepoRoot = Split-Path -Parent $HubRoot                # raiz do monorepo
$SrcTauri = Join-Path $HubRoot 'src-tauri'
$ConfigPath = Join-Path $HubRoot 'tauri.conf.json'
$ResourcesDir = Join-Path $HubRoot 'resources'
$AbsolemDest = Join-Path $ResourcesDir 'programs\Absolem'
$DistDir = Join-Path $HubRoot 'dist'

# --- Ambiente (cargo/rustup/MSYS2/Node) ------------------------------------
$CargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if ((Test-Path -LiteralPath $CargoBin) -and ($env:PATH -notlike "*$CargoBin*")) {
    $env:PATH = "$CargoBin;$env:PATH"
}
$MsysBin = 'C:\msys64\ucrt64\bin'
if ((Test-Path -LiteralPath $MsysBin) -and ($env:PATH -notlike "*$MsysBin*")) {
    $env:PATH = "$MsysBin;$env:PATH"
}
$NodeBin = 'C:\Program Files\nodejs'
if ((Test-Path -LiteralPath $NodeBin) -and ($env:PATH -notlike "*$NodeBin*")) {
    $env:PATH = "$NodeBin;$env:PATH"
}
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw 'cargo nao encontrado no PATH. Instale o Rust (rustup) antes de gerar o instalador.'
}

function Resolve-ConfigRelativePath {
    param([string]$BaseDir, [string]$PathValue)
    if ([string]::IsNullOrWhiteSpace($PathValue)) { return $PathValue }
    if ($PathValue -match '^[a-zA-Z][a-zA-Z0-9+.-]*://') { return $PathValue }
    if ([System.IO.Path]::IsPathRooted($PathValue)) {
        return [System.IO.Path]::GetFullPath($PathValue)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $BaseDir $PathValue))
}

function Resolve-AbsolemSource {
    $candidates = @(
        (Join-Path $RepoRoot 'Absolem\dist\win-unpacked'),
        (Join-Path $RepoRoot 'kolnd-hub\resources\programs\Absolem')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath (Join-Path $candidate 'Absolem.exe')) {
            return $candidate
        }
    }
    return $null
}

# --- 1. Absolem ------------------------------------------------------------
if (-not $SkipAbsolemSync) {
    $source = Resolve-AbsolemSource
    if (-not $source) {
        if (Test-Path -LiteralPath (Join-Path $AbsolemDest 'Absolem.exe')) {
            Write-Host '==> Nenhuma origem nova de Absolem; reaproveitando resources/programs/Absolem.'
        } else {
            throw 'Absolem nao encontrado em Absolem\dist\win-unpacked nem em kolnd-hub\resources\programs\Absolem. Gere o build com npm run build + npm run package:dir em Absolem/.'
        }
    } else {
        if ($source -like "*$AbsolemDest*") {
            Write-Host '==> Origem e destino do Absolem sao a mesma pasta; nada a copiar.'
        } else {
            Write-Host "==> Espelhando Absolem de $source para $AbsolemDest ..."
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $AbsolemDest) | Out-Null
            & robocopy $source $AbsolemDest /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
            $roboCode = $LASTEXITCODE
            if ($roboCode -ge 8) {
                throw "robocopy falhou ao espelhar Absolem (codigo $roboCode)."
            }
            $global:LASTEXITCODE = 0
        }
    }
}
$absolemExe = Join-Path $AbsolemDest 'Absolem.exe'
if (-not (Test-Path -LiteralPath $absolemExe)) {
    throw "Absolem.exe ausente em $AbsolemDest. Rode o script sem -SkipAbsolemSync ou gere o build do Absolem."
}
$absolemFiles = Get-ChildItem -LiteralPath $AbsolemDest -Recurse -File
$absolemSizeMb = [math]::Round((($absolemFiles | Measure-Object Length -Sum).Sum / 1MB), 1)
$absolemHash = (Get-FileHash -LiteralPath $absolemExe -Algorithm SHA256).Hash
Write-Host "==> Absolem embutido: $($absolemFiles.Count) arquivos, $absolemSizeMb MB, Absolem.exe SHA-256 $absolemHash"

# --- 2. Frontend dist (placeholder quando o frontend real ainda nao existe) --
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
$placeholderIndex = Join-Path $DistDir 'index.html'
if (-not (Test-Path -LiteralPath $placeholderIndex)) {
    $placeholder = @'
<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Kolnd Hub</title>
  </head>
  <body>
    <p>Kolnd Hub &mdash; placeholder de build do instalador (frontend real pendente).</p>
  </body>
</html>
'@
    [System.IO.File]::WriteAllText($placeholderIndex, $placeholder, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host '==> Aviso: dist/index.html placeholder criado (frontend real ainda nao existe).'
}

# --- 3. tauri.conf.json temporario em src-tauri/ ----------------------------
$TempConfig = Join-Path $SrcTauri 'tauri.conf.json'
if (Test-Path -LiteralPath $TempConfig) {
    Write-Host '==> Removendo tauri.conf.json temporario remanescente em src-tauri/.'
    Remove-Item -LiteralPath $TempConfig -Force
}

# --- 3. NSIS oficial do Tauri (evita o makensis do MSYS2, so com stubs amd64) --
# O MSYS2 UCRT64 e necessario no PATH para o linker/windres do toolchain
# windows-gnu, mas seu makensis.exe nao tem os stubs x86-unicode que o template
# NSIS do Tauri usa. Quando o cache oficial do Tauri ainda nao existe, apontar
# NSIS_PATH para ele forca o bundler a baixar/validar a distribuicao 3.13.
$TauriNsisDir = Join-Path $env:LOCALAPPDATA 'tauri\NSIS-3.13'
if (-not $env:NSIS_PATH) {
    if (Test-Path -LiteralPath (Join-Path $TauriNsisDir 'makensis.exe')) {
        $env:NSIS_PATH = $TauriNsisDir
    } else {
        $sysNsis = Get-Command 'makensis.exe' -ErrorAction SilentlyContinue
        if (($null -ne $sysNsis) -and ($sysNsis.Source -like '*\msys64\*')) {
            $env:NSIS_PATH = $TauriNsisDir
        }
    }
}

# --- 4. Build Tauri (NSIS) --------------------------------------------------
Push-Location $SrcTauri
try {
    $config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $config.build.frontendDist = (Resolve-ConfigRelativePath $HubRoot $config.build.frontendDist)

    $icons = @()
    foreach ($icon in $config.bundle.icon) {
        $icons += (Resolve-ConfigRelativePath $HubRoot $icon)
    }
    $config.bundle.icon = [object[]]$icons

    if ($null -ne $config.bundle.resources) {
        $resources = $config.bundle.resources
        if ($resources -is [System.Management.Automation.PSCustomObject]) {
            $newResources = [ordered]@{}
            foreach ($prop in $resources.PSObject.Properties) {
                # tauri-build/tauri-bundler resolvem bundle.resources relativo ao
                # diretorio do crate (src-tauri), nao ao tauri.conf.json da raiz.
                $newResources[(Resolve-ConfigRelativePath $SrcTauri $prop.Name)] = $prop.Value
            }
            $config.bundle.resources = [pscustomobject]$newResources
        } else {
            $list = @()
            foreach ($item in $resources) {
                $list += (Resolve-ConfigRelativePath $SrcTauri $item)
            }
            $config.bundle.resources = [object[]]$list
        }
    }

    if ($null -ne $config.bundle.windows.nsis) {
        $nsis = $config.bundle.windows.nsis
        foreach ($name in @('template', 'headerImage', 'sidebarImage', 'installerIcon', 'uninstallerIcon', 'uninstallerHeaderImage', 'installerHooks')) {
            $prop = $nsis.PSObject.Properties[$name]
            if (($null -ne $prop) -and (-not [string]::IsNullOrWhiteSpace([string]$prop.Value))) {
                $nsis.$name = (Resolve-ConfigRelativePath $HubRoot ([string]$prop.Value))
            }
        }
    }
    if (($null -ne $config.bundle.PSObject.Properties['licenseFile']) -and (-not [string]::IsNullOrWhiteSpace([string]$config.bundle.licenseFile))) {
        $config.bundle.licenseFile = (Resolve-ConfigRelativePath $HubRoot ([string]$config.bundle.licenseFile))
    }

    $tempJson = $config | ConvertTo-Json -Depth 32
    [System.IO.File]::WriteAllText($TempConfig, $tempJson, (New-Object System.Text.UTF8Encoding($false)))

    $tauriCmd = Get-Command 'tauri.cmd' -ErrorAction SilentlyContinue
    if (-not $tauriCmd) { $tauriCmd = Get-Command 'tauri.exe' -ErrorAction SilentlyContinue }
    if (-not $tauriCmd) { $tauriCmd = Get-Command 'tauri' -ErrorAction SilentlyContinue }

    $buildArgs = @('build', '--no-sign')
    if ($DebugBuild) { $buildArgs += '--debug' }

    if ($tauriCmd) {
        Write-Host "==> Rodando Tauri CLI global: $($tauriCmd.Source) $($buildArgs -join ' ')"
        & $tauriCmd.Source @buildArgs
    } else {
        $npxCmd = Get-Command 'npx.cmd' -ErrorAction SilentlyContinue
        if (-not $npxCmd) { throw 'npx.cmd (Node.js) nao encontrado no PATH.' }
        Write-Host "==> Rodando Tauri CLI via npx: @tauri-apps/cli@$TauriCliVersion $($buildArgs -join ' ')"
        & $npxCmd.Source --yes "@tauri-apps/cli@$TauriCliVersion" @buildArgs
    }
    $buildExit = $LASTEXITCODE
    if ($buildExit -ne 0) {
        throw "tauri build falhou (codigo $buildExit)."
    }
}
finally {
    if (Test-Path -LiteralPath $TempConfig) {
        Remove-Item -LiteralPath $TempConfig -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}

# --- 5. Resultado -----------------------------------------------------------
$profileDir = if ($DebugBuild) { 'debug' } else { 'release' }
$bundleDir = Join-Path $HubRoot "target\$profileDir\bundle\nsis"
if (-not (Test-Path -LiteralPath $bundleDir)) {
    throw "Pasta de saida do instalador nao encontrada: $bundleDir"
}
$artifact = Get-ChildItem -LiteralPath $bundleDir -Filter '*-setup.exe' -File |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
if (-not $artifact) {
    throw "Nenhum instalador .exe gerado em $bundleDir."
}
$sizeMb = [math]::Round($artifact.Length / 1MB, 1)
$sha256 = (Get-FileHash -LiteralPath $artifact.FullName -Algorithm SHA256).Hash
Write-Host ''
Write-Host "==> Instalador gerado (sem assinatura): $($artifact.FullName)"
Write-Host "==> Tamanho: $sizeMb MB"
Write-Host "==> SHA-256: $sha256"
exit 0
