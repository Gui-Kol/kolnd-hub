# start-dev.ps1 -- Inicializacao unificada de desenvolvimento do Kolnd Hub (Tauri 2)
# (somente Windows PowerShell 5.1+ / PowerShell 7; sem dependencias novas).
#
# Fluxo:
#   1. Sincroniza src/ -> dist/src/ (e src/hud/hud.html -> dist/hud.html) para
#      que a copia empacotada/embutida esteja sempre com o codigo atual.
#   2. Encerra uma instancia anterior do Kolnd Hub (dev ou instalada), se houver,
#      para que o lock de instancia unica nao restaure a janela antiga.
#   3. Encerra qualquer servidor dev anterior (serve-dev.ps1) e inicia um novo
#      em segundo plano (porta padrao 1420), sempre finalizado ao sair.
#   4. Aguarda o servidor responder em http://localhost:<Porta>/ (ate 30 tentativas de 1s).
#   5. Inicia o backend Tauri com: cargo run --package kolnd-hub --locked
#      a partir da raiz de kolnd-hub-rust/.
#   6. Aguarda o processo do Tauri terminar; ao sair, encerra o servidor dev.
#   7. Ctrl+C interrompe o Tauri e o servidor dev e encerra ambos com limpeza.
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-dev.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-dev.ps1 -Port 1420
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-dev.ps1 -SkipSync
#
# O servidor dev nunca e reutilizado entre execucoes: o anterior e encerrado e
# um novo (com o PID pai monitorado) e iniciado, para nao ficar orfao.

[CmdletBinding()]
param(
    [ValidateRange(1, 65535)]
    [int]$Port = 1420,
    [switch]$SkipSync
)

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$ServeScript = Join-Path $PSScriptRoot 'serve-dev.ps1'
$SyncScript = Join-Path $PSScriptRoot 'sync-dist.ps1'
$DistIndex = Join-Path $HubRoot 'dist\index.html'
$DevUrl = "http://localhost:$Port/"

function Test-DevServer {
    param([string]$Url)
    try {
        $request = [System.Net.HttpWebRequest]::Create($Url)
        $request.Method = 'GET'
        $request.Timeout = 1500
        $request.ReadWriteTimeout = 1500
        $request.AllowAutoRedirect = $false
        $request.Proxy = $null
        $response = $request.GetResponse()
        try {
            $status = [int]$response.StatusCode
            return ($status -ge 200 -and $status -lt 400)
        } finally {
            $response.Close()
        }
    } catch {
        return $false
    }
}

function Stop-ProcessTree {
    param([System.Diagnostics.Process]$Process)
    if ($null -eq $Process) { return }
    try {
        if ($Process.HasExited) { return }
    } catch {
        return
    }
    $processId = $Process.Id
    try {
        $null = & taskkill.exe /PID $processId /T /F 2>$null
    } catch {
        # best-effort: segue para o Kill direto
    }
    try {
        if (-not $Process.HasExited) { $Process.Kill() }
    } catch { }
    try {
        $null = $Process.WaitForExit(3000)
    } catch { }
}

function Stop-RunningHubInstances {
    # O app usa instancia unica (mutex Local\com.kolnd.hub.single-instance) e o
    # X da janela apenas oculta para a bandeja. Sem encerrar uma instancia
    # anterior, o novo processo so restaura a janela antiga (codigo antigo).
    $processes = @()
    foreach ($name in @('kolnd-hub', 'Kolnd Hub')) {
        try {
            $found = Get-Process -Name $name -ErrorAction SilentlyContinue
            if ($null -ne $found) { $processes += $found }
        } catch { }
    }
    $stopped = 0
    foreach ($process in $processes) {
        try {
            if ($process.HasExited) { continue }
            Write-Host "[aviso] Encerrando instancia anterior do Kolnd Hub (PID $($process.Id)) para abrir com o codigo atual." -ForegroundColor Yellow
            Stop-Process -Id $process.Id -Force -ErrorAction Stop
            $stopped += 1
        } catch { }
    }
    if ($stopped -gt 0) {
        Start-Sleep -Milliseconds 1000
    }
    return $stopped
}

function Stop-ExistingDevServers {
    # Nunca reutiliza um servidor antigo: encerra todo serve-dev.ps1 deste
    # projeto para que o servidor iniciado agora seja o dono da porta e seja
    # finalizado junto com o app.
    param([string]$ScriptPath, [string]$Url)
    $stopped = 0
    $procs = @()
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -ErrorAction SilentlyContinue
    } catch {
        $procs = @()
    }
    if ($null -eq $procs) { $procs = @() }
    foreach ($proc in $procs) {
        try {
            if ($proc.ProcessId -eq $PID) { continue }
            $cmd = [string]$proc.CommandLine
            if ([string]::IsNullOrWhiteSpace($cmd)) { continue }
            if ($cmd.IndexOf($ScriptPath, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
            Write-Host "[info] Encerrando servidor dev anterior (PID $($proc.ProcessId))..." -ForegroundColor Yellow
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
            $stopped += 1
        } catch { }
    }
    if ($stopped -gt 0) {
        for ($wait = 1; $wait -le 10; $wait++) {
            if (-not (Test-DevServer -Url $Url)) { break }
            Start-Sleep -Milliseconds 300
        }
    }
    return $stopped
}

if (-not (Test-Path -LiteralPath $ServeScript -PathType Leaf)) {
    Write-Host "[erro] Script do servidor dev nao encontrado: $ServeScript" -ForegroundColor Red
    exit 1
}
if (-not $SkipSync -and -not (Test-Path -LiteralPath $SyncScript -PathType Leaf)) {
    Write-Host "[erro] Script de sincronizacao nao encontrado: $SyncScript" -ForegroundColor Red
    exit 1
}
if (-not (Test-Path -LiteralPath $DistIndex -PathType Leaf)) {
    Write-Host "[erro] Entrypoint do frontend ausente: $DistIndex" -ForegroundColor Red
    Write-Host '       Gere/restaure dist/index.html antes de iniciar o modo dev.' -ForegroundColor Yellow
    exit 1
}
$cargoCommand = Get-Command cargo -ErrorAction SilentlyContinue
if ($null -eq $cargoCommand) {
    Write-Host '[erro] cargo nao encontrado no PATH. Instale/ative a toolchain Rust e tente novamente.' -ForegroundColor Red
    exit 1
}
$CargoExe = $cargoCommand.Source
if ([string]::IsNullOrWhiteSpace($CargoExe)) { $CargoExe = $cargoCommand.Path }

$ServerExe = 'powershell.exe'
$candidateExe = Join-Path $PSHOME 'powershell.exe'
if (Test-Path -LiteralPath $candidateExe -PathType Leaf) { $ServerExe = $candidateExe }

$serverProcess = $null
$tauriProcess = $null
$startedServer = $false
$exitCode = 0

try {
    Write-Host '===================================================================='
    Write-Host ' Kolnd Hub (Rust/Tauri 2) -- inicializacao unificada de desenvolvimento'
    Write-Host '===================================================================='
    Write-Host "==> Porta do servidor dev: $Port"
    Write-Host "==> URL do app (devUrl): $DevUrl"
    if ($Port -ne 1420) {
        Write-Host "[aviso] tauri.conf.json usa devUrl http://localhost:1420; com -Port $Port o app pode nao carregar o frontend." -ForegroundColor Yellow
    }
    Write-Host ''

    if (-not $SkipSync) {
        Write-Host '==> Sincronizando src/ -> dist/src/ (e dist/hud.html)...'
        & $ServerExe -NoProfile -ExecutionPolicy Bypass -File $SyncScript
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[erro] Falha ao sincronizar dist/ com src/ (codigo $LASTEXITCODE)." -ForegroundColor Red
            $exitCode = 1
        } else {
            Write-Host '[ok] dist/ sincronizado com o codigo mais recente.' -ForegroundColor Green
        }
    }

    if ($exitCode -eq 0) {
        $closedInstances = Stop-RunningHubInstances
        if ($closedInstances -gt 0) {
            # Da um instante para o start-dev anterior derrubar o servidor dele.
            for ($wait = 1; $wait -le 5; $wait++) {
                if (-not (Test-DevServer -Url $DevUrl)) { break }
                Start-Sleep -Milliseconds 400
            }
        }
    }

    if ($exitCode -eq 0) {
        $stoppedServers = Stop-ExistingDevServers -ScriptPath $ServeScript -Url $DevUrl
        if ($stoppedServers -gt 0) {
            Write-Host '[ok] Servidor dev anterior encerrado.' -ForegroundColor Green
        }
    }

    if ($exitCode -ne 0) {
        # Falha de sincronizacao ja reportada acima.
    } elseif (Test-DevServer -Url $DevUrl) {
        Write-Host "[erro] A porta $Port ja esta em uso por outro processo que nao e o servidor dev do Kolnd Hub." -ForegroundColor Red
        Write-Host '       Encerre esse processo e tente novamente.' -ForegroundColor Yellow
        $exitCode = 1
    } else {
        Write-Host "==> Iniciando servidor dev em segundo plano (scripts\serve-dev.ps1 -Port $Port)..."
        $serverArgs = "-NoProfile -ExecutionPolicy Bypass -File `"$ServeScript`" -Port $Port -ParentPid $PID"
        $serverProcess = Start-Process -FilePath $ServerExe -ArgumentList $serverArgs -WorkingDirectory $HubRoot -WindowStyle Hidden -PassThru
        $startedServer = $true

        Write-Host '==> Aguardando o servidor dev ficar disponivel (ate 30 tentativas de 1s)...'
        $ready = $false
        for ($attempt = 1; $attempt -le 30; $attempt++) {
            if (Test-DevServer -Url $DevUrl) {
                $ready = $true
                break
            }
            if ($serverProcess.HasExited) { break }
            Start-Sleep -Seconds 1
        }

        if (-not $ready) {
            if ($serverProcess.HasExited) {
                Write-Host "[erro] O servidor dev encerrou antes de ficar disponivel (codigo $($serverProcess.ExitCode))." -ForegroundColor Red
                Write-Host '       Execute scripts\serve-dev.ps1 manualmente para ver o detalhe do erro.' -ForegroundColor Yellow
            } else {
                Write-Host "[erro] O servidor dev nao respondeu em $DevUrl apos 30 tentativas." -ForegroundColor Red
            }
            $exitCode = 1
        } else {
            Write-Host "[ok] Servidor dev ativo em $DevUrl" -ForegroundColor Green
        }
    }

    if ($exitCode -eq 0) {
        Write-Host ''
        Write-Host '==> Iniciando app Tauri (cargo run --package kolnd-hub --locked)...'
        Write-Host '    Feche a janela do app ou pressione Ctrl+C para encerrar tudo.'
        Write-Host ''

        $tauriProcess = Start-Process -FilePath $CargoExe -ArgumentList @('run', '--package', 'kolnd-hub', '--locked') -WorkingDirectory $HubRoot -NoNewWindow -PassThru

        while (-not $tauriProcess.HasExited) {
            Start-Sleep -Milliseconds 250
        }

        $tauriExitCode = 0
        try {
            $tauriExitCode = $tauriProcess.ExitCode
        } catch {
            $tauriExitCode = 0
        }
        Write-Host ''
        Write-Host "==> App Tauri encerrado (codigo de saida: $tauriExitCode)."
        $exitCode = $tauriExitCode
    }
} catch {
    Write-Host "[erro] Falha inesperada: $($_.Exception.Message)" -ForegroundColor Red
    $exitCode = 1
} finally {
    if ($null -ne $tauriProcess) {
        try {
            if (-not $tauriProcess.HasExited) {
                Write-Host ''
                Write-Host '==> Encerrando o processo do Tauri...'
                Stop-ProcessTree -Process $tauriProcess
            }
        } catch { }
    }
    if ($startedServer -and $null -ne $serverProcess) {
        Write-Host '==> Encerrando servidor dev...'
        Stop-ProcessTree -Process $serverProcess
        Write-Host '    Servidor dev encerrado.'
    }
    Write-Host 'Pronto.'
}

exit $exitCode
