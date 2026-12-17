# run-dev.ps1 -- Script de conveniencia para compilar e executar o Kolnd Hub
# Rust (Tauri 2) em modo de desenvolvimento.
#
# Pode ser executado direto:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-dev.ps1
# ou por um atalho do Windows apontando para ele (ex.: destino
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<repo>\kolnd-hub-rust\scripts\run-dev.ps1").
#
# O que o script faz:
#   1. Prepara o ambiente: PATH com %USERPROFILE%\.cargo\bin e
#      C:\msys64\ucrt64\bin e RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu
#      (esta maquina nao tem MSVC Build Tools; o linker GNU vem do MSYS2
#      UCRT64). Verifica Rust/rustup, a toolchain GNU, o MSYS2 e a presenca
#      opcional do Node.js (frontend futuro).
#   2. Faz o staging do Absolem em resources/programs/Absolem reutilizando
#      scripts/ci-prepare-absolem.ps1 (o tauri-build/tauri-bundler exige o
#      diretorio de bundle.resources em qualquer cargo run/build).
#   3. Roda `cargo run` no workspace kolnd-hub-rust (package kolnd-hub),
#      compilando em perfil debug.
#
# Avisos importantes (estado atual do projeto):
#   - O frontend web ainda nao esta completo: o entrypoint real (shell que
#     monta topbar/mega menu/busca e telas) nao existe e dist/index.html e
#     apenas um placeholder. A janela Tauri abre, mas pode ficar vazia; o
#     devUrl (http://localhost:1420) tambem nao tem servidor de desenvolvimento
#     rodando no momento.
#   - Para inspecao visual isolada das telas/componentes, use os arquivos
#     `*-preview.html` em src/components e src/screens (servir por HTTP local
#     ou abrir no navegador conforme o preview).
#   - O instalador NSIS ja gerado fica em target\release\bundle\nsis\
#     (Kolnd Hub_<versao>_x64-setup.exe + SHA-256SUMS) para testes de
#     empacotamento; para regerar use scripts/build-installer.ps1.
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-dev.ps1
#   ... -SkipAbsolemSync   # reaproveita resources/programs/Absolem ja preparado
#   ... -DryRun            # valida ambiente/staging e apenas mostra o comando
#
# Sem telemetria e sem alterar Cargo.toml/Cargo.lock/tauri.conf.json.

[CmdletBinding()]
param(
    [switch]$SkipAbsolemSync,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$SrcTauri = Join-Path $HubRoot 'src-tauri'
$PrepareScript = Join-Path $PSScriptRoot 'ci-prepare-absolem.ps1'
$AbsolemExe = Join-Path $HubRoot 'resources\programs\Absolem\Absolem.exe'
$NsisDir = Join-Path $HubRoot 'target\release\bundle\nsis'
$DistIndex = Join-Path $HubRoot 'dist\index.html'
$CargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
$MsysBin = 'C:\msys64\ucrt64\bin'
$GnuToolchain = 'stable-x86_64-pc-windows-gnu'
$RealAbsolemMinBytes = 4096

function Write-Section {
    param([string]$Message)
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

# --- 1. Avisos iniciais -----------------------------------------------------
Write-Host '===================================================================='
Write-Host ' Kolnd Hub (Rust/Tauri 2) -- execucao em desenvolvimento'
Write-Host '===================================================================='
Write-Host '[aviso] Frontend web ainda incompleto: a janela Tauri pode abrir VAZIA.'
Write-Host '        O entrypoint real (shell/index.html) ainda nao existe e o'
Write-Host '        devUrl http://localhost:1420 nao tem servidor rodando.'
Write-Host '        Para inspecao visual isolada, use os arquivos *-preview.html'
Write-Host '        em kolnd-hub-rust\src\components e kolnd-hub-rust\src\screens.'
Write-Host '        Ex.: src\screens\library\libraryScreen-preview.html,'
Write-Host '             src\screens\chat\chatScreen-preview.html, etc.'
if (Test-Path -LiteralPath $DistIndex -PathType Leaf) {
    $distText = ''
    try { $distText = Get-Content -LiteralPath $DistIndex -Raw -ErrorAction SilentlyContinue } catch { }
    if ($distText -match 'placeholder') {
        Write-Host '        dist\index.html atual e apenas o placeholder de build.'
    }
} else {
    Write-Host '        dist\index.html ainda nao existe (placeholder e criado pelo build do instalador).'
}
$installer = $null
if (Test-Path -LiteralPath $NsisDir) {
    $installer = Get-ChildItem -LiteralPath $NsisDir -Filter '*-setup.exe' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
}
if ($installer) {
    $installerMb = [math]::Round($installer.Length / 1MB, 1)
    Write-Host "[info] Instalador NSIS ja existente (testes de empacotamento): $($installer.FullName) ($installerMb MB)"
    Write-Host '       (regenere com scripts\build-installer.ps1 se precisar)'
} else {
    Write-Host "       Instalador NSIS ainda nao gerado em $NsisDir (use scripts\build-installer.ps1)."
}
Write-Host '===================================================================='

# --- 2. Ambiente ------------------------------------------------------------
Write-Section 'Verificando ambiente de build'

if (Test-Path -LiteralPath $CargoBin) {
    $pathParts = @($env:PATH -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ine $CargoBin.TrimEnd('\')) })
    $env:PATH = (@($CargoBin) + $pathParts) -join ';'
}
if (-not (Get-Command 'cargo' -ErrorAction SilentlyContinue)) {
    throw "cargo nao encontrado no PATH (esperado em $CargoBin). Instale o Rust (rustup) antes de rodar o app."
}
if (-not (Get-Command 'rustup' -ErrorAction SilentlyContinue)) {
    throw 'rustup nao encontrado no PATH. Instale o Rust (rustup) antes de rodar o app.'
}

$toolchains = (& rustup toolchain list 2>$null) -join "`n"
if ($toolchains -notmatch [regex]::Escape($GnuToolchain)) {
    throw "Toolchain $GnuToolchain nao instalada. Rode: rustup toolchain install $GnuToolchain"
}
$env:RUSTUP_TOOLCHAIN = $GnuToolchain
Write-Host "==> Toolchain Rust: $GnuToolchain (RUSTUP_TOOLCHAIN definido)"

if (-not (Test-Path -LiteralPath $MsysBin)) {
    throw "MSYS2 UCRT64 ausente em $MsysBin. O linker GNU (dlltool/ld/windres) precisa de $MsysBin no PATH."
}
$pathParts = @($env:PATH -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ine $MsysBin.TrimEnd('\')) -and ($_.TrimEnd('\') -ine $CargoBin.TrimEnd('\')) })
$env:PATH = (@($CargoBin, $MsysBin) + $pathParts) -join ';'
Write-Host "==> MSYS2 UCRT64 no PATH: $MsysBin"

$nodeCmd = Get-Command 'node' -ErrorAction SilentlyContinue
if ($nodeCmd) {
    Write-Host "==> Node.js encontrado (opcional, frontend futuro): $($nodeCmd.Source)"
} else {
    Write-Host '==> [opcional] Node.js nao encontrado no PATH (so sera necessario quando houver frontend com build).' -ForegroundColor DarkYellow
}

if (-not (Test-Path -LiteralPath (Join-Path $SrcTauri 'Cargo.toml'))) {
    throw "Cargo.toml do crate ausente em $SrcTauri."
}
if (-not (Test-Path -LiteralPath (Join-Path $HubRoot 'tauri.conf.json'))) {
    throw "tauri.conf.json ausente em $HubRoot."
}

# --- 3. Staging do Absolem --------------------------------------------------
Write-Section 'Preparando Absolem (resources/programs/Absolem)'

if ($SkipAbsolemSync) {
    if (-not (Test-Path -LiteralPath $AbsolemExe -PathType Leaf)) {
        throw "-SkipAbsolemSync informado, mas $AbsolemExe nao existe. Rode sem -SkipAbsolemSync."
    }
    Write-Host "==> Staging do Absolem ignorado (-SkipAbsolemSync): $AbsolemExe"
} else {
    if (-not (Test-Path -LiteralPath $PrepareScript -PathType Leaf)) {
        throw "Script de staging ausente: $PrepareScript"
    }
    & $PrepareScript
    if ($LASTEXITCODE -ne 0) {
        throw "Staging do Absolem falhou (exit $LASTEXITCODE)."
    }
}
if (-not (Test-Path -LiteralPath $AbsolemExe -PathType Leaf)) {
    throw "Absolem.exe ausente em $AbsolemExe apos o staging."
}
$absolemSize = (Get-Item -LiteralPath $AbsolemExe).Length
if ($absolemSize -le $RealAbsolemMinBytes) {
    Write-Host '[aviso] resources/programs/Absolem contem um PLACEHOLDER de CI (Absolem.exe inerte, <= 4 KB).' -ForegroundColor Yellow
    Write-Host '        Serve para o build/cargo run funcionar; para o Absolem real, gere-o em Absolem/dist/win-unpacked.' -ForegroundColor Yellow
} else {
    Write-Host "==> Absolem pronto: $AbsolemExe ($absolemSize bytes)"
}

# --- 4. cargo run -----------------------------------------------------------
$cargoArgs = @('run', '--package', 'kolnd-hub', '--locked')
Write-Section "Executando: cargo $($cargoArgs -join ' ') (em $HubRoot)"

if ($DryRun) {
    Write-Host '[DryRun] Nada foi executado; comando que seria rodado:' -ForegroundColor Yellow
    Write-Host "  cargo $($cargoArgs -join ' ')"
    Write-Host "  RUSTUP_TOOLCHAIN=$env:RUSTUP_TOOLCHAIN"
    Write-Host "  PATH=$env:PATH"
    exit 0
}

Push-Location -LiteralPath $HubRoot
try {
    & cargo @cargoArgs
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw "cargo run falhou (exit $code)."
    }
}
finally {
    Pop-Location
}

Write-Host ''
Write-Host '==> Kolnd Hub encerrado. (Lembrete: frontend real ainda pendente; janela pode ficar vazia.)'
exit 0
