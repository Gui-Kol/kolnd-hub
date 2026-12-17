# ci-gate.ps1 -- Gate unico de qualidade do Kolnd Hub Rust (kolnd-hub-rust).
#
# Equivalente ao `npm run verify` do Electron (kolnd-hub/):
#   npm run verify     = typecheck + lint + format:check + test
#   scripts/ci-gate.ps1 = cargo fmt --check + cargo check + cargo clippy
#                         (warnings como erro) + cargo test + cargo build
#
# Ou seja, e o gate unico de qualidade que precisa ficar verde antes de
# qualquer release do Hub Rust (Task 27). Ordem das etapas:
#   1. cargo fmt --all -- --check
#   2. cargo check --workspace --all-targets --locked
#   3. cargo clippy --workspace --all-targets --locked -- -D warnings
#   4. cargo test --workspace --locked
#   5. cargo build --workspace --locked
# (o crate tambem declara [lints.rust] warnings = "deny" e
#  [lints.clippy] all = "deny" em src-tauri/Cargo.toml; o -D warnings abaixo
#  reforca o gate explicitamente).
#
# O build release do workspace (binario `Kolnd Hub.exe` + instalador NSIS) e
# ficam no job `installer` do workflow .github/workflows/ci-rust.yml, que usa
# scripts/build-installer.ps1, scripts/gen-sha256sums.ps1 e a verificacao
# `-VerifyOnly` do SHA-256SUMS.
#
# MSVC x MSYS2 UCRT64:
#   - Na CI (windows-latest) ha MSVC Build Tools + toolchain Rust
#     stable-x86_64-pc-windows-msvc: o script roda `cargo` diretamente.
#   - Em maquinas sem MSVC Build Tools (como o ambiente local deste projeto),
#     o linker GNU precisa do MSYS2 UCRT64. Nesse caso o script re-executa o
#     gate pelo prefixo:
#       C:\msys64\msys2_shell.cmd -defterm -here -no-start -ucrt64 -c "..."
#     com RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu e
#     C:\msys64\ucrt64\bin no PATH (o script gera um .sh temporario em
#     %TEMP% e o executa pelo shell UCRT64, removendo-o no finally).
#   - Parametro `-Msys2` e interno (uso pelo proprio script).
#
# Sem telemetria: o gate so executa ferramentas locais (cargo/rustc/rustfmt/
# clippy) e nao envia dados para lugar nenhum.
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ci-gate.ps1
#   (a partir de kolnd-hub-rust/, ou passe o caminho completo do script)

[CmdletBinding()]
param(
    [switch]$Msys2
)

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$Msys2Shell = 'C:\msys64\msys2_shell.cmd'
$GnuToolchain = 'stable-x86_64-pc-windows-gnu'

$Steps = @(
    @{ Label = 'cargo fmt --all -- --check'; Args = @('fmt', '--all', '--', '--check') },
    @{ Label = 'cargo check --workspace --all-targets --locked'; Args = @('check', '--workspace', '--all-targets', '--locked') },
    @{ Label = 'cargo clippy --workspace --all-targets --locked -- -D warnings'; Args = @('clippy', '--workspace', '--all-targets', '--locked', '--', '-D', 'warnings') },
    @{ Label = 'cargo test --workspace --locked'; Args = @('test', '--workspace', '--locked') },
    @{ Label = 'cargo build --workspace --locked'; Args = @('build', '--workspace', '--locked') }
)

function Add-CargoToPath {
    $cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
    if ((Test-Path -LiteralPath $cargoBin) -and ($env:PATH -notlike "*$cargoBin*")) {
        $env:PATH = "$cargoBin;$env:PATH"
    }
}

function Test-MsvcToolchainAvailable {
    # Respeita um RUSTUP_TOOLCHAIN explicitamente GNU (ambiente MSYS2).
    if ($env:RUSTUP_TOOLCHAIN -and ($env:RUSTUP_TOOLCHAIN -match 'windows-gnu')) {
        return $false
    }
    if (Get-Command 'link.exe' -ErrorAction SilentlyContinue) {
        return $true
    }
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path -LiteralPath $vswhere) {
        $installPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($installPath)) {
            return $true
        }
    }
    return $false
}

function ConvertTo-Msys2Path {
    param([string]$WindowsPath)
    $full = [System.IO.Path]::GetFullPath($WindowsPath)
    if ($full -match '^([A-Za-z]):\\(.*)$') {
        $drive = $Matches[1].ToLowerInvariant()
        $rest = $Matches[2] -replace '\\', '/'
        return "/$drive/$rest"
    }
    return ($full -replace '\\', '/')
}

function Invoke-CargoStep {
    param(
        [string]$Label,
        [string[]]$CargoArguments
    )
    Write-Host "==> $Label"
    & cargo @CargoArguments
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw "Gate falhou (exit $code) na etapa: $Label"
    }
}

function Invoke-GateDirect {
    Add-CargoToPath
    if (-not (Get-Command 'cargo' -ErrorAction SilentlyContinue)) {
        throw 'cargo nao encontrado no PATH. Instale o Rust (rustup) antes de rodar o gate.'
    }
    Push-Location -LiteralPath $HubRoot
    try {
        Write-Host "==> Gate de qualidade do Kolnd Hub Rust (modo direto, toolchain MSVC/host): $HubRoot"
        foreach ($step in $Steps) {
            Invoke-CargoStep -Label $step.Label -CargoArguments $step.Args
        }
    }
    finally {
        Pop-Location
    }
    Write-Host '==> GATE OK: fmt, check, clippy (-D warnings), test e build verdes.'
}

function Invoke-GateViaMsys2 {
    if (-not (Test-Path -LiteralPath $Msys2Shell)) {
        throw "MSVC nao encontrado e MSYS2 UCRT64 ausente em $Msys2Shell. Instale o MSYS2 UCRT64 ou o MSVC Build Tools."
    }
    Add-CargoToPath
    if (-not (Get-Command 'rustup' -ErrorAction SilentlyContinue)) {
        throw 'rustup nao encontrado no PATH. Instale o Rust (rustup) antes de rodar o gate.'
    }
    $toolchains = (& rustup toolchain list 2>$null) -join "`n"
    if ($toolchains -notmatch [regex]::Escape($GnuToolchain)) {
        throw "Toolchain $GnuToolchain nao instalada. Rode: rustup toolchain install $GnuToolchain"
    }

    # Gera um .sh temporario (ASCII) com as etapas do gate e executa pelo
    # shell MSYS2 UCRT64. Arquivo temporario e removido sempre no finally.
    $lines = @(
        'set -e',
        "export RUSTUP_TOOLCHAIN=$GnuToolchain",
        'export PATH="$(cygpath -u "$USERPROFILE")/.cargo/bin:/ucrt64/bin:$PATH"',
        'cd "$(cygpath -u "$KOLND_HUB_ROOT")"',
        'echo "==> Gate de qualidade do Kolnd Hub Rust (MSYS2 UCRT64, toolchain GNU): $PWD"'
    )
    $index = 0
    foreach ($step in $Steps) {
        $index++
        $lines += "echo `"==> [$index/$($Steps.Count)] $($step.Label)`""
        $lines += "cargo $($step.Args -join ' ')"
    }
    $lines += 'echo "==> GATE OK: fmt, check, clippy (-D warnings), test e build verdes."'

    $tempScript = Join-Path ([System.IO.Path]::GetTempPath()) ("kolnd-gate-{0}.sh" -f [guid]::NewGuid().ToString('N'))
    $env:KOLND_HUB_ROOT = $HubRoot
    try {
        $content = (($lines -join "`n") + "`n")
        [System.IO.File]::WriteAllText($tempScript, $content, [System.Text.Encoding]::ASCII)
        $posixPath = ConvertTo-Msys2Path $tempScript
        Write-Host "==> Gate de qualidade do Kolnd Hub Rust (sem MSVC; re-executando via MSYS2 UCRT64): $HubRoot"
        & $Msys2Shell -defterm -here -no-start -ucrt64 -c "bash '$posixPath'"
        $code = $LASTEXITCODE
        if ($code -ne 0) {
            throw "Gate falhou (exit $code) via MSYS2 UCRT64."
        }
    }
    finally {
        if (Test-Path -LiteralPath $tempScript) {
            Remove-Item -LiteralPath $tempScript -Force -ErrorAction SilentlyContinue
        }
    }
}

if ($Msys2) {
    # Reentrada dentro do shell MSYS2: o PATH ja foi preparado pelo .sh gerado.
    Push-Location -LiteralPath $HubRoot
    try {
        foreach ($step in $Steps) {
            Invoke-CargoStep -Label $step.Label -CargoArguments $step.Args
        }
    }
    finally {
        Pop-Location
    }
    Write-Host '==> GATE OK: fmt, check, clippy (-D warnings), test e build verdes.'
    exit 0
}

if (Test-MsvcToolchainAvailable) {
    Invoke-GateDirect
} else {
    Invoke-GateViaMsys2
}
exit 0
