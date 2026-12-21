# replace-electron-with-rust.ps1 -- Substitui o Kolnd Hub (Electron) pelo
# Kolnd Hub Rust (Tauri 2) nesta maquina (somente Windows PowerShell 5.1+ /
# PowerShell 7; sem dependencias novas).
#
# Fluxo:
#   [1/4] Detecta uma instalacao existente do Kolnd Hub Electron:
#           - registro do Windows (HKCU/HKLM, incluindo Wow6432Node) por
#             entrada de desinstalacao com nome contendo "Kolnd Hub"
#           - pastas comuns de instalacao (%LOCALAPPDATA%\Programs\Kolnd Hub,
#             %LOCALAPPDATA%\kolnd-hub, %ProgramFiles%\Kolnd Hub,
#             %ProgramFiles(x86)%\Kolnd Hub)
#   [2/4] Desinstala o Electron: executa o desinstalador do registro em modo
#         silencioso (/S, NSIS) e aguarda o termino; se nao houver
#         desinstalador mas houver pasta, remove apenas a pasta de instalacao
#         com Remove-Item -Recurse -Force. Os dados do usuario em
#         %APPDATA%\kolnd-hub NAO sao tocados.
#   [3/4] Executa scripts\build-and-install.ps1 (staging do Absolem, build do
#         instalador NSIS, SHA-256SUMS e instalador NSIS do Rust).
#   [4/4] Conclui.
#
# Falhas na desinstalacao: o script pergunta se o usuario deseja continuar
# mesmo assim; qualquer outra falha interrompe com exit 1.
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\replace-electron-with-rust.ps1
#
# Este script nao altera a pasta kolnd-hub/ (Electron), nao faz git
# add/commit/push e nao envia nada para a rede.

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$BuildAndInstallScript = Join-Path $PSScriptRoot 'build-and-install.ps1'

$RegistryUninstallPaths = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\WoW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
)

function Write-Step {
    param([string]$Message)
    Write-Host ''
    Write-Host $Message -ForegroundColor Cyan
}

function Get-PropertyValue {
    param(
        [object]$Object,
        [string]$Name
    )
    if ($null -eq $Object) { return '' }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) { return '' }
    if ($null -eq $property.Value) { return '' }
    return [string]$property.Value
}

function Split-CommandLine {
    param([string]$CommandLine)
    $text = $CommandLine.Trim()
    if ($text.StartsWith('"')) {
        $end = $text.IndexOf('"', 1)
        if ($end -gt 0) {
            $exe = $text.Substring(1, $end - 1)
            $rest = ''
            if (($end + 1) -lt $text.Length) {
                $rest = $text.Substring($end + 1).Trim()
            }
            return @{ FilePath = $exe; Arguments = $rest }
        }
    }
    $spaceIndex = $text.IndexOf(' ')
    if ($spaceIndex -gt 0) {
        return @{
            FilePath = $text.Substring(0, $spaceIndex)
            Arguments = $text.Substring($spaceIndex + 1).Trim()
        }
    }
    return @{ FilePath = $text; Arguments = '' }
}

function Find-KolndHubRegistryEntry {
    $candidates = @()
    foreach ($regPath in $RegistryUninstallPaths) {
        if (-not (Test-Path -LiteralPath $regPath)) { continue }
        $keys = @(Get-ChildItem -LiteralPath $regPath -ErrorAction SilentlyContinue)
        foreach ($key in $keys) {
            $props = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
            if ($null -eq $props) { continue }

            $displayName = Get-PropertyValue -Object $props -Name 'DisplayName'
            $uninstallString = Get-PropertyValue -Object $props -Name 'UninstallString'
            $quietUninstallString = Get-PropertyValue -Object $props -Name 'QuietUninstallString'
            if ([string]::IsNullOrWhiteSpace($uninstallString) -and [string]::IsNullOrWhiteSpace($quietUninstallString)) {
                continue
            }

            $combined = "$displayName $uninstallString $quietUninstallString"
            if ($combined -notmatch 'Kolnd Hub') { continue }

            $installLocation = Get-PropertyValue -Object $props -Name 'InstallLocation'
            $displayVersion = Get-PropertyValue -Object $props -Name 'DisplayVersion'

            # O Electron (electron-builder, per-user) instala em
            # %LOCALAPPDATA%\Programs\Kolnd Hub com "Uninstall Kolnd Hub.exe".
            # O instalador Rust (Tauri NSIS, currentUser) usa outro layout.
            $isElectronLayout = ($combined -match '\\Programs\\Kolnd Hub(\\|$)') -or
                ($combined -match 'Uninstall Kolnd Hub\.exe')

            $candidates += [PSCustomObject]@{
                DisplayName = $displayName
                DisplayVersion = $displayVersion
                InstallLocation = $installLocation
                UninstallString = $uninstallString
                QuietUninstallString = $quietUninstallString
                RegistryPath = $key.PSPath
                IsElectronLayout = $isElectronLayout
            }
        }
    }
    if ($candidates.Count -eq 0) { return $null }
    $preferred = @($candidates | Where-Object { $_.IsElectronLayout })
    if ($preferred.Count -gt 0) { return $preferred[0] }
    return $candidates[0]
}

function Get-CommonInstallFolders {
    $folders = @()
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $folders += (Join-Path $env:LOCALAPPDATA 'Programs\Kolnd Hub')
        $folders += (Join-Path $env:LOCALAPPDATA 'kolnd-hub')
    }
    if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
        $folders += (Join-Path $env:ProgramFiles 'Kolnd Hub')
    }
    $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    if (-not [string]::IsNullOrWhiteSpace($programFilesX86)) {
        $folders += (Join-Path $programFilesX86 'Kolnd Hub')
    }
    return @($folders | Select-Object -Unique)
}

function Find-KolndHubFolders {
    param([string]$InstallLocation)
    $candidates = @()
    $candidates += Get-CommonInstallFolders
    if (-not [string]::IsNullOrWhiteSpace($InstallLocation)) {
        $candidates += $InstallLocation
    }
    $found = @()
    foreach ($candidate in $candidates) {
        if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
        $trimmed = $candidate.Trim().TrimEnd('\')
        if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
        if (Test-Path -LiteralPath $trimmed -PathType Container) {
            $found += $trimmed
        }
    }
    return @($found | Select-Object -Unique)
}

function Wait-KolndHubUninstallerExit {
    # O desinstalador NSIS padrao se copia para %TEMP% (~nsu.tmp\Au_.exe) e
    # encerra o processo original; aguardamos o processo copiado terminar.
    $deadline = (Get-Date).AddSeconds(60)
    Start-Sleep -Milliseconds 400
    while ((Get-Date) -lt $deadline) {
        $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
            ($_.ProcessName -like 'Uninstall Kolnd Hub*') -or ($_.ProcessName -like 'Au_*')
        })
        if ($running.Count -eq 0) { return }
        Start-Sleep -Milliseconds 500
    }
    Write-Host '    [aviso] Tempo esgotado aguardando o desinstalador terminar.' -ForegroundColor Yellow
}

function Invoke-KolndHubUninstaller {
    param([PSCustomObject]$Entry)

    $commandLine = $Entry.QuietUninstallString
    if ([string]::IsNullOrWhiteSpace($commandLine)) {
        $commandLine = $Entry.UninstallString
    }
    $parsed = Split-CommandLine -CommandLine $commandLine
    $exe = $parsed.FilePath
    $arguments = $parsed.Arguments
    if ([string]::IsNullOrWhiteSpace($Entry.QuietUninstallString)) {
        if ($arguments -notmatch '(^|\s)/S(\s|$)') {
            if ([string]::IsNullOrWhiteSpace($arguments)) {
                $arguments = '/S'
            } else {
                $arguments = "$arguments /S"
            }
        }
    }

    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
        throw "Desinstalador nao encontrado: $exe"
    }

    Write-Host "    Executando desinstalador (modo silencioso): $exe"
    if ([string]::IsNullOrWhiteSpace($arguments)) {
        $proc = Start-Process -FilePath $exe -PassThru -Wait
    } else {
        $proc = Start-Process -FilePath $exe -ArgumentList $arguments -PassThru -Wait
    }
    $exitCode = 0
    if ($null -ne $proc) {
        try { $exitCode = $proc.ExitCode } catch { $exitCode = 0 }
    }
    if ($exitCode -ne 0) {
        throw "Desinstalador terminou com codigo $exitCode."
    }
    Wait-KolndHubUninstallerExit
}

function Remove-KolndHubFolder {
    param([string]$Path)
    $trimmed = $Path.Trim().TrimEnd('\')
    if (-not (Test-Path -LiteralPath $trimmed)) { return }
    # Protecao: so remove pastas cujo nome seja o do Kolnd Hub, nunca dados
    # do usuario em %APPDATA% ou diretorios genericos.
    $leaf = Split-Path -Leaf $trimmed
    if (($leaf -ne 'Kolnd Hub') -and ($leaf -ne 'kolnd-hub')) {
        throw "Caminho inesperado para remocao: $trimmed"
    }
    Write-Host "    Removendo pasta: $trimmed"
    Remove-Item -LiteralPath $trimmed -Recurse -Force -ErrorAction Stop
    if (Test-Path -LiteralPath $trimmed) {
        throw "Nao foi possivel remover a pasta: $trimmed"
    }
}

function Confirm-ContinueAfterUninstallFailure {
    param([string]$Reason)
    Write-Host "    [erro] Falha ao desinstalar o Kolnd Hub Electron: $Reason" -ForegroundColor Red
    $answer = ''
    try {
        $answer = Read-Host '    Deseja continuar mesmo assim com a instalacao do Kolnd Hub Rust? (S/N)'
    } catch {
        $answer = ''
    }
    if ($null -eq $answer) { $answer = '' }
    return ($answer.Trim() -match '^(s|sim|y|yes)$')
}

try {
    # --- [1/4] Deteccao ------------------------------------------------------
    Write-Step '[1/4] Detectando Kolnd Hub Electron...'
    $registryEntry = Find-KolndHubRegistryEntry
    $installLocation = ''
    if ($null -ne $registryEntry) {
        $installLocation = $registryEntry.InstallLocation
    }
    $foundFolders = @(Find-KolndHubFolders -InstallLocation $installLocation)

    if ($null -ne $registryEntry) {
        $label = $registryEntry.DisplayName
        if ([string]::IsNullOrWhiteSpace($label)) { $label = 'Kolnd Hub' }
        $versionText = $registryEntry.DisplayVersion
        if (-not [string]::IsNullOrWhiteSpace($versionText)) {
            Write-Host "    Registro: $label (versao $versionText)"
        } else {
            Write-Host "    Registro: $label (versao nao informada)"
        }
        if (-not [string]::IsNullOrWhiteSpace($registryEntry.InstallLocation)) {
            Write-Host "    Caminho (registro): $($registryEntry.InstallLocation)"
        }
        $displayUninstall = $registryEntry.UninstallString
        if ([string]::IsNullOrWhiteSpace($displayUninstall)) {
            $displayUninstall = $registryEntry.QuietUninstallString
        }
        if (-not [string]::IsNullOrWhiteSpace($displayUninstall)) {
            Write-Host "    Desinstalador: $displayUninstall"
        }
    }
    foreach ($folder in $foundFolders) {
        Write-Host "    Pasta encontrada: $folder"
    }

    $electronInstalled = ($null -ne $registryEntry) -or ($foundFolders.Count -gt 0)
    if (-not $electronInstalled) {
        Write-Host '    [aviso] Nenhuma instalacao do Kolnd Hub Electron encontrada.' -ForegroundColor Yellow
        Write-Host '    Prosseguindo direto para a instalacao do Kolnd Hub Rust.'
    }

    # --- [2/4] Desinstalacao -------------------------------------------------
    Write-Step '[2/4] Desinstalando Kolnd Hub Electron...'
    if ($electronInstalled) {
        $uninstallError = $null
        try {
            if ($null -ne $registryEntry) {
                Invoke-KolndHubUninstaller -Entry $registryEntry
            }
            foreach ($folder in $foundFolders) {
                if (Test-Path -LiteralPath $folder) {
                    Remove-KolndHubFolder -Path $folder
                }
            }
        } catch {
            $uninstallError = $_.Exception.Message
        }

        if ($null -ne $uninstallError) {
            if (-not (Confirm-ContinueAfterUninstallFailure -Reason $uninstallError)) {
                throw "Desinstalacao do Kolnd Hub Electron falhou e o usuario optou por nao continuar: $uninstallError"
            }
            Write-Host '    [aviso] Prosseguindo com a instalacao do Kolnd Hub Rust mesmo com a falha acima.' -ForegroundColor Yellow
        } else {
            Write-Host '    [ok] Kolnd Hub Electron desinstalado (dados do usuario em %APPDATA% preservados).' -ForegroundColor Green
        }
    } else {
        Write-Host '    Nada a desinstalar.'
    }

    # --- [3/4] Build e instalacao do Rust ------------------------------------
    Write-Step '[3/4] Construindo e instalando Kolnd Hub Rust...'
    if (-not (Test-Path -LiteralPath $BuildAndInstallScript -PathType Leaf)) {
        throw "Script auxiliar nao encontrado: $BuildAndInstallScript"
    }
    $powershell = Get-Command 'powershell.exe' -ErrorAction SilentlyContinue
    if (-not $powershell) {
        $powershell = Get-Command 'pwsh.exe' -ErrorAction SilentlyContinue
    }
    if (-not $powershell) {
        throw 'powershell.exe/pwsh.exe nao encontrado no PATH.'
    }
    Write-Host "    Executando: $BuildAndInstallScript"
    & $powershell.Source -NoProfile -ExecutionPolicy Bypass -File $BuildAndInstallScript
    $buildExitCode = $LASTEXITCODE
    if ($buildExitCode -ne 0) {
        throw "build-and-install.ps1 falhou (exit code $buildExitCode)."
    }

    # --- [4/4] Conclusao -----------------------------------------------------
    Write-Host ''
    Write-Host '[4/4] Concluido!' -ForegroundColor Green
    Write-Host '    Kolnd Hub Rust construido e instalado com sucesso.' -ForegroundColor Green
    exit 0
} catch {
    Write-Host ''
    Write-Host "[erro] $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Substituicao do Kolnd Hub Electron pelo Kolnd Hub Rust interrompida.' -ForegroundColor Red
    exit 1
}
