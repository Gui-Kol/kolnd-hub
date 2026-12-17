# build-and-install.ps1 -- Convenience script: prepara o ambiente Rust, gera o
# instalador Windows (NSIS, sem assinatura) do Kolnd Hub Rust, gera o
# SHA-256SUMS e executa o instalador com a UI normal do NSIS.
#
# Este script apenas orquestra os scripts ja existentes em kolnd-hub-rust/scripts:
#   - ci-prepare-absolem.ps1  (staging do Absolem embutido)
#   - build-installer.ps1     (build release via Tauri CLI; usa
#                              npx @tauri-apps/cli@2.13.1 build --no-sign
#                              quando nao ha CLI local)
#   - gen-sha256sums.ps1      (gera e revalida SHA-256SUMS)
#
# O instalador gerado fica em:
#   target\release\bundle\nsis\Kolnd Hub_1.5.0_x64-setup.exe
#
# Aviso: o instalador e gerado SEM assinatura Authenticode. O Windows
# SmartScreen pode mostrar "Protegido pelo Windows SmartScreen"; confira o
# SHA-256SUMS gerado antes de prosseguir e use "Mais informacoes" >
# "Executar assim mesmo" se o hash conferir.
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-and-install.ps1
#   ... -TauriCliVersion 2.13.1   # versao do CLI usado via npx (padrao 2.13.1)
#
# O script NAO faz git add/commit/push e nao altera arquivos fora do build
# (target/, dist/ e resources/programs/Absolem/ tratados pelos scripts
# existentes). A unica acao no sistema e executar o instalador gerado.

[CmdletBinding()]
param(
    [string]$TauriCliVersion = '2.13.1'
)

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$ScriptsDir = $PSScriptRoot
$PrepareAbsolemScript = Join-Path $ScriptsDir 'ci-prepare-absolem.ps1'
$BuildInstallerScript = Join-Path $ScriptsDir 'build-installer.ps1'
$GenChecksumsScript = Join-Path $ScriptsDir 'gen-sha256sums.ps1'

function Write-Step {
    param([string]$Message)
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Invoke-ChildScript {
    param(
        [string]$ScriptPath,
        [string[]]$ScriptArguments = @(),
        [string]$Label
    )
    if (-not (Test-Path -LiteralPath $ScriptPath -PathType Leaf)) {
        throw "Script auxiliar nao encontrado: $ScriptPath"
    }
    $powershell = Get-Command 'powershell.exe' -ErrorAction SilentlyContinue
    if (-not $powershell) {
        $powershell = Get-Command 'pwsh.exe' -ErrorAction SilentlyContinue
    }
    if (-not $powershell) {
        throw 'powershell.exe/pwsh.exe nao encontrado no PATH.'
    }
    Write-Host "==> [$Label] $ScriptPath"
    & $powershell.Source -NoProfile -ExecutionPolicy Bypass -File $ScriptPath @ScriptArguments
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw "$Label falhou (exit code $code)."
    }
}

try {
    # --- 1. Ambiente: PATH e toolchain --------------------------------------
    Write-Step '[1/8] Configurando PATH e toolchain Rust (GNU/MSYS2 UCRT64)'
    $CargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
    $MsysBin = 'C:\msys64\ucrt64\bin'

    # Reordena o PATH para garantir cargo/rustup antes do linker do MSYS2.
    $remaining = @($env:PATH -split ';' | Where-Object {
        $_ -and ($_ -ne $CargoBin) -and ($_ -ne $MsysBin)
    })
    $prefix = @()
    if (Test-Path -LiteralPath $CargoBin) {
        $prefix += $CargoBin
    } else {
        Write-Host "    [aviso] $CargoBin nao existe; instale o Rust (rustup)." -ForegroundColor Yellow
    }
    if (Test-Path -LiteralPath $MsysBin) {
        $prefix += $MsysBin
    } else {
        Write-Host "    [aviso] $MsysBin nao existe; o linker GNU pode nao ser encontrado." -ForegroundColor Yellow
    }
    $env:PATH = (@($prefix + $remaining) -join ';')
    Write-Host "    PATH inicial: $($prefix -join ';')"

    $env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
    Write-Host "    RUSTUP_TOOLCHAIN=$($env:RUSTUP_TOOLCHAIN)"

    # --- 2. Verificacao do cargo --------------------------------------------
    Write-Step '[2/8] Verificando se cargo esta disponivel'
    $cargo = Get-Command 'cargo' -ErrorAction SilentlyContinue
    if (-not $cargo) {
        throw 'cargo nao encontrado no PATH. Instale o Rust (rustup) antes de continuar.'
    }
    Write-Host "    cargo encontrado: $($cargo.Source)"
    & cargo --version
    if ($LASTEXITCODE -ne 0) {
        throw "cargo --version falhou (exit code $LASTEXITCODE)."
    }

    # --- 3. Staging do Absolem ----------------------------------------------
    Write-Step '[3/8] Preparando Absolem (staging via ci-prepare-absolem.ps1)'
    Invoke-ChildScript -ScriptPath $PrepareAbsolemScript -Label 'Absolem' -ScriptArguments @()

    # --- 4. Build release do instalador -------------------------------------
    Write-Step '[4/8] Gerando instalador release (build-installer.ps1: Tauri build --no-sign)'
    Invoke-ChildScript -ScriptPath $BuildInstallerScript -Label 'Build do instalador' -ScriptArguments @(
        '-TauriCliVersion', $TauriCliVersion
    )

    # --- 5. Localizar instalador --------------------------------------------
    Write-Step '[5/8] Localizando instalador gerado'
    $BundleDir = Join-Path $HubRoot 'target\release\bundle\nsis'
    $ExpectedName = 'Kolnd Hub_1.5.0_x64-setup.exe'
    $InstallerPath = Join-Path $BundleDir $ExpectedName
    if (-not (Test-Path -LiteralPath $InstallerPath -PathType Leaf)) {
        if (-not (Test-Path -LiteralPath $BundleDir -PathType Container)) {
            throw "Pasta do bundle NSIS nao encontrada: $BundleDir"
        }
        $latest = Get-ChildItem -LiteralPath $BundleDir -Filter '*-setup.exe' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
        if (-not $latest) {
            throw "Nenhum instalador *-setup.exe gerado em $BundleDir."
        }
        Write-Host "    [aviso] $ExpectedName nao encontrado; usando o mais recente: $($latest.Name)" -ForegroundColor Yellow
        $InstallerPath = $latest.FullName
    }
    $installerItem = Get-Item -LiteralPath $InstallerPath
    $sizeMb = [math]::Round($installerItem.Length / 1MB, 1)
    Write-Host "    Instalador: $($installerItem.FullName) ($sizeMb MB)"

    # --- 6. SHA-256SUMS ------------------------------------------------------
    Write-Step '[6/8] Gerando SHA-256SUMS (gen-sha256sums.ps1)'
    Invoke-ChildScript -ScriptPath $GenChecksumsScript -Label 'SHA-256SUMS' -ScriptArguments @()

    # --- 7. Aviso de instalador sem assinatura ------------------------------
    Write-Step '[7/8] Aviso: instalador sem assinatura Authenticode'
    Write-Host '    O instalador foi gerado SEM assinatura (--no-sign).' -ForegroundColor Yellow
    Write-Host '    O Windows SmartScreen pode exibir "Protegido pelo Windows SmartScreen".' -ForegroundColor Yellow
    Write-Host '    Confira o SHA-256SUMS gerado; para prosseguir no aviso use' -ForegroundColor Yellow
    Write-Host '    "Mais informacoes" > "Executar assim mesmo".' -ForegroundColor Yellow
    $sig = Get-AuthenticodeSignature -LiteralPath $InstallerPath
    Write-Host "    Status da assinatura: $($sig.Status)"

    # --- 8. Executar instalador com UI normal --------------------------------
    Write-Step '[8/8] Executando o instalador (assistente NSIS, UI normal)'
    Write-Host "    Abrindo: $InstallerPath"
    $proc = Start-Process -FilePath $InstallerPath -PassThru -Wait
    if ($null -ne $proc -and $proc.ExitCode -ne 0) {
        throw "O instalador terminou com codigo $($proc.ExitCode)."
    }
    Write-Host ''
    Write-Host '==> CONCLUIDO: instalador executado sem erros.' -ForegroundColor Green
    Write-Host "==> Instalador: $InstallerPath" -ForegroundColor Green
    Write-Host "==> SHA-256SUMS: $(Join-Path $BundleDir 'SHA-256SUMS')" -ForegroundColor Green
    exit 0
}
catch {
    Write-Host ''
    Write-Host "==> ERRO: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host '==> Build/instalacao interrompidos.' -ForegroundColor Red
    exit 1
}
