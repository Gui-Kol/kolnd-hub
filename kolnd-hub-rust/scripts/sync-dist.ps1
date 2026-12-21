# sync-dist.ps1 -- sincroniza o frontend fonte (src/) na copia empacotada (dist/).
#
# O app Tauri (dev e producao) carrega o entrypoint em dist/ e a copia dist/src/
# como espelho de src/. Este script espelha src/ -> dist/src/ (removendo o que
# nao existe mais em src/) e atualiza dist/hud.html a partir de src/hud/hud.html.
# Nao toca em dist/index.html, dist/app.mjs nem dist/app.css (fontes do shell).
#
# Sem dependencias externas (robocopy nativo com fallback PowerShell puro).
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sync-dist.ps1

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$SrcDir = Join-Path $HubRoot 'src'
$DistDir = Join-Path $HubRoot 'dist'
$DistSrcDir = Join-Path $DistDir 'src'
$HudSrc = Join-Path $SrcDir 'hud\hud.html'
$HudDst = Join-Path $DistDir 'hud.html'

if (-not (Test-Path -LiteralPath $SrcDir -PathType Container)) {
    throw "Pasta de fontes ausente: $SrcDir"
}
if (-not (Test-Path -LiteralPath $DistDir -PathType Container)) {
    New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
}

$robo = Get-Command robocopy.exe -ErrorAction SilentlyContinue
if ($null -ne $robo) {
    & $robo.Source $SrcDir $DistSrcDir /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
    $roboCode = $LASTEXITCODE
    if ($roboCode -ge 8) {
        throw "robocopy falhou ao sincronizar dist/src (codigo $roboCode)."
    }
    $global:LASTEXITCODE = 0
} else {
    if (Test-Path -LiteralPath $DistSrcDir -PathType Container) {
        Remove-Item -LiteralPath $DistSrcDir -Recurse -Force
    }
    Copy-Item -LiteralPath $SrcDir -Destination $DistSrcDir -Recurse -Force
}

if (Test-Path -LiteralPath $HudSrc -PathType Leaf) {
    $srcHash = (Get-FileHash -LiteralPath $HudSrc -Algorithm SHA256).Hash
    $dstHash = ''
    if (Test-Path -LiteralPath $HudDst -PathType Leaf) {
        $dstHash = (Get-FileHash -LiteralPath $HudDst -Algorithm SHA256).Hash
    }
    if ($srcHash -ne $dstHash) {
        Copy-Item -LiteralPath $HudSrc -Destination $HudDst -Force
    }
}

Write-Host '[ok] dist/src sincronizado com src.'
