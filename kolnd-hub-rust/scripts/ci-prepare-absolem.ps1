# ci-prepare-absolem.ps1 -- Prepara resources/programs/Absolem para a CI.
#
# O tauri-build/tauri-bundler exige o diretorio de `bundle.resources`
# (`../resources/programs/Absolem` -> `programs/Absolem`) em QUALQUER
# `cargo check`/`test`/`clippy`/build. O Absolem real (~272 MB, 91 arquivos)
# nao e versionado (resources/.gitignore ignora programs/Absolem/), entao um
# checkout limpo da CI nao o possui.
#
# Ordem de resolucao:
#   1. Se resources/programs/Absolem/Absolem.exe ja existe e parece real
#      (> 4 KB), reaproveita sem copiar.
#   2. Senao, espelha de Absolem/dist/win-unpacked (build win-unpacked, mesma
#      origem de scripts/build-installer.ps1).
#   3. Senao, espelha (somente leitura) do bundle legado em
#      kolnd-hub/resources/programs/Absolem.
#   4. Senao, cria um PLACEHOLDER de CI (`Absolem.exe` texto inerte) apenas
#      para satisfazer o build/bundle na CI. NUNCA usar esse artefato para
#      distribuicao/release: o instalador de release deve ser gerado com
#      scripts/build-installer.ps1 numa maquina com o Absolem real (ou
#      passe -RequireReal para falhar em vez de criar o placeholder).
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ci-prepare-absolem.ps1
#   ... -RequireReal         # aborta se nao houver Absolem real
#   ... -UsePlaceholder      # forca placeholder (testes; nao usar em release)
#   ... -ResourceDir <pasta> # diretorio de destino alternativo (testes)

[CmdletBinding()]
param(
    [string]$ResourceDir,
    [switch]$RequireReal,
    [switch]$UsePlaceholder
)

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$RepoRoot = Split-Path -Parent $HubRoot                # raiz do monorepo
if (-not $ResourceDir) {
    $ResourceDir = Join-Path $HubRoot 'resources\programs\Absolem'
}
$DestExe = Join-Path $ResourceDir 'Absolem.exe'

$RealMinBytes = 4096

function Get-AbsolemInfo {
    param([string]$ExePath)
    $item = Get-Item -LiteralPath $ExePath
    $files = Get-ChildItem -LiteralPath (Split-Path -Parent $ExePath) -Recurse -File
    $sizeMb = [math]::Round((($files | Measure-Object Length -Sum).Sum / 1MB), 1)
    $hash = (Get-FileHash -LiteralPath $ExePath -Algorithm SHA256).Hash
    return "arquivos=$($files.Count) tamanho=$sizeMb MB Absolem.exe SHA-256=$hash"
}

function Sync-AbsolemFrom {
    param([string]$SourceDir)
    $sourceExe = Join-Path $SourceDir 'Absolem.exe'
    if (-not (Test-Path -LiteralPath $sourceExe -PathType Leaf)) {
        throw "Origem do Absolem invalida (Absolem.exe ausente): $SourceDir"
    }
    $sourceFull = [System.IO.Path]::GetFullPath($SourceDir)
    $destFull = [System.IO.Path]::GetFullPath($ResourceDir)
    if ($sourceFull.TrimEnd('\') -ieq $destFull.TrimEnd('\')) {
        Write-Host "==> Origem e destino do Absolem sao a mesma pasta; nada a copiar."
        return
    }
    Write-Host "==> Espelhando Absolem de $SourceDir para $ResourceDir ..."
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ResourceDir) | Out-Null
    & robocopy $SourceDir $ResourceDir /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
    $roboCode = $LASTEXITCODE
    if ($roboCode -ge 8) {
        throw "robocopy falhou ao espelhar Absolem (codigo $roboCode)."
    }
    $global:LASTEXITCODE = 0
}

function New-PlaceholderAbsolem {
    if ($RequireReal) {
        throw "Absolem real ausente em $ResourceDir e nenhuma origem encontrada (Absolem/dist/win-unpacked ou kolnd-hub/resources/programs/Absolem). Rode -RequireReal somente com o bundle real disponivel."
    }
    New-Item -ItemType Directory -Force -Path $ResourceDir | Out-Null
    $placeholder = @(
        'Kolnd Hub CI placeholder for Absolem.exe.',
        'This is NOT the real Absolem binary; it exists only so tauri-build/bundler can package resources/programs/Absolem on CI checkouts.',
        'Do not distribute an installer built with this placeholder. Generate release installers with scripts/build-installer.ps1 after staging the real Absolem.'
    ) -join "`r`n"
    [System.IO.File]::WriteAllText($DestExe, ($placeholder + "`r`n"), [System.Text.Encoding]::ASCII)
    Write-Host '==> [aviso] Absolem real ausente; criado PLACEHOLDER de CI em resources/programs/Absolem/Absolem.exe.' -ForegroundColor Yellow
    Write-Host '    [aviso] Artefato gerado com este placeholder serve apenas para validar o pipeline da CI; nao distribua.' -ForegroundColor Yellow
}

if ($UsePlaceholder) {
    New-PlaceholderAbsolem
} elseif ((Test-Path -LiteralPath $DestExe -PathType Leaf) -and ((Get-Item -LiteralPath $DestExe).Length -gt $RealMinBytes)) {
    Write-Host "==> Reaproveitando Absolem ja preparado em $ResourceDir."
} else {
    $candidateSources = @(
        (Join-Path $RepoRoot 'Absolem\dist\win-unpacked'),
        (Join-Path $RepoRoot 'kolnd-hub\resources\programs\Absolem')
    )
    $sourceFound = $null
    foreach ($candidate in $candidateSources) {
        if (Test-Path -LiteralPath (Join-Path $candidate 'Absolem.exe') -PathType Leaf) {
            $sourceFound = $candidate
            break
        }
    }
    if ($sourceFound) {
        Sync-AbsolemFrom $sourceFound
    } else {
        New-PlaceholderAbsolem
    }
}

if (-not (Test-Path -LiteralPath $DestExe -PathType Leaf)) {
    throw "Absolem.exe continua ausente em $ResourceDir."
}
$isPlaceholder = (Get-Item -LiteralPath $DestExe).Length -le $RealMinBytes
$info = Get-AbsolemInfo $DestExe
if ($isPlaceholder) {
    Write-Host "==> Absolem pronto (PLACEHOLDER de CI): $info"
} else {
    Write-Host "==> Absolem pronto: $info"
}
exit 0
