# serve-dev.ps1 -- Servidor HTTP de desenvolvimento do frontend do Kolnd Hub
# (Tauri 2), sem dependencias (somente Windows PowerShell 5.1+ / PowerShell 7).
#
# Serve o entrypoint real em dist/ na raiz de http://localhost:1420/ (o devUrl
# de tauri.conf.json) e os modulos vanilla ESM de src/ em /src/, com
# Content-Type correto para ES modules (text/javascript) e fontes woff2.
#
# Mapeamento de URLs:
#   /                  -> dist/index.html
#   /<arquivo>         -> dist/<arquivo>   (ex.: /app.mjs, /app.css)
#   /dist/<arquivo>    -> dist/<arquivo>   (ex.: /dist/index.html)
#   /src/<arquivo>     -> src/<arquivo>    (ex.: /src/styles/index.css)
#
# O dist/index.html referencia ../src/... via caminhos relativos; com o
# servidor na raiz, tanto http://localhost:1420/ quanto
# http://localhost:1420/dist/index.html carregam os mesmos modulos.
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\serve-dev.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\serve-dev.ps1 -Port 1420
#
# Em outro terminal, rode o app Tauri em modo de desenvolvimento:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-dev.ps1
#   (ou cargo run --package kolnd-hub --locked, com a toolchain ja configurada)
#
# Ciclo de vida: o servidor se encerra sozinho quando o processo pai
# (-ParentPid) termina ou quando um Kolnd Hub visto rodando (dev ou instalado)
# deixa de existir — nunca fica orfao em segundo plano.
#
# Sem npm/Node.js, sem telemetria e sem acessar a rede externa: escuta apenas
# em localhost. Pressione Ctrl+C para encerrar.

[CmdletBinding()]
param(
    [ValidateRange(1, 65535)]
    [int]$Port = 1420,
    [int]$ParentPid = 0
)

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot            # kolnd-hub-rust/
$DistDir = Join-Path $HubRoot 'dist'
$SrcDir = Join-Path $HubRoot 'src'
$DistIndex = Join-Path $DistDir 'index.html'

if (-not (Test-Path -LiteralPath $DistIndex -PathType Leaf)) {
    Write-Host "[erro] Entrypoint ausente: $DistIndex" -ForegroundColor Red
    exit 1
}
if (-not (Test-Path -LiteralPath $SrcDir -PathType Container)) {
    Write-Host "[erro] Pasta de modulos ausente: $SrcDir" -ForegroundColor Red
    exit 1
}

$MimeTypes = @{
    '.html'  = 'text/html; charset=utf-8'
    '.htm'   = 'text/html; charset=utf-8'
    '.mjs'   = 'text/javascript; charset=utf-8'
    '.js'    = 'text/javascript; charset=utf-8'
    '.css'   = 'text/css; charset=utf-8'
    '.json'  = 'application/json; charset=utf-8'
    '.map'   = 'application/json; charset=utf-8'
    '.txt'   = 'text/plain; charset=utf-8'
    '.md'    = 'text/markdown; charset=utf-8'
    '.svg'   = 'image/svg+xml'
    '.png'   = 'image/png'
    '.jpg'   = 'image/jpeg'
    '.jpeg'  = 'image/jpeg'
    '.webp'  = 'image/webp'
    '.gif'   = 'image/gif'
    '.ico'   = 'image/x-icon'
    '.woff2' = 'font/woff2'
    '.woff'  = 'font/woff'
    '.ttf'   = 'font/ttf'
    '.wav'   = 'audio/wav'
    '.mp3'   = 'audio/mpeg'
    '.ogg'   = 'audio/ogg'
    '.wasm'  = 'application/wasm'
}

function Get-MimeType {
    param([string]$Extension)
    if ([string]::IsNullOrWhiteSpace($Extension)) { return 'application/octet-stream' }
    $key = $Extension.ToLowerInvariant()
    if ($MimeTypes.ContainsKey($key)) { return $MimeTypes[$key] }
    return 'application/octet-stream'
}

function Test-PathInside {
    param([string]$CandidateFull, [string]$AllowedDir)
    $allowedFull = [System.IO.Path]::GetFullPath($AllowedDir).TrimEnd('\', '/')
    $candidateNormalized = [System.IO.Path]::GetFullPath($CandidateFull)
    if ($candidateNormalized.Equals($allowedFull, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }
    $prefix = $allowedFull + [System.IO.Path]::DirectorySeparatorChar
    return $candidateNormalized.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)
}

function Resolve-RequestFile {
    param([string]$UrlPath)
    if ([string]::IsNullOrEmpty($UrlPath)) { return $null }
    $decoded = $null
    try { $decoded = [System.Uri]::UnescapeDataString($UrlPath) } catch { return $null }
    if ($decoded.IndexOf([char]0) -ge 0) { return $null }
    if ($decoded.IndexOf('\') -ge 0) { return $null }
    if ($decoded.IndexOf(':') -ge 0) { return $null }

    $segments = $decoded.Split('/')
    foreach ($segment in $segments) {
        if ($segment -eq '..') { return $null }
    }

    $relative = $decoded.TrimStart('/')
    $candidate = $null
    $allowed = $null
    if ($relative -eq 'src' -or $relative.StartsWith('src/', [System.StringComparison]::OrdinalIgnoreCase)) {
        $candidate = Join-Path $HubRoot $relative
        $allowed = $SrcDir
    } elseif ($relative -eq 'dist' -or $relative.StartsWith('dist/', [System.StringComparison]::OrdinalIgnoreCase)) {
        $candidate = Join-Path $HubRoot $relative
        $allowed = $DistDir
    } else {
        $candidate = Join-Path $DistDir $relative
        $allowed = $DistDir
    }

    $full = [System.IO.Path]::GetFullPath($candidate)
    if (-not (Test-PathInside -CandidateFull $full -AllowedDir $allowed)) { return $null }
    if (Test-Path -LiteralPath $full -PathType Container) {
        $full = Join-Path $full 'index.html'
        if (-not (Test-PathInside -CandidateFull $full -AllowedDir $allowed)) { return $null }
    }
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return $null }
    return $full
}

function Send-TextResponse {
    param(
        [System.Net.HttpListenerContext]$Context,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$Body
    )
    $Context.Response.StatusCode = $StatusCode
    $Context.Response.StatusDescription = $StatusText
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
    $Context.Response.ContentType = 'text/plain; charset=utf-8'
    $Context.Response.ContentLength64 = $bytes.Length
    $Context.Response.Headers['Cache-Control'] = 'no-store, max-age=0'
    $Context.Response.Headers['X-Content-Type-Options'] = 'nosniff'
    if ($Context.Request.HttpMethod -ne 'HEAD') {
        $Context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
    }
}

function Serve-Request {
    param([System.Net.HttpListenerContext]$Context)
    $method = $Context.Request.HttpMethod
    if ($method -ne 'GET' -and $method -ne 'HEAD') {
        $Context.Response.Headers['Allow'] = 'GET, HEAD'
        Send-TextResponse -Context $Context -StatusCode 405 -StatusText 'Method Not Allowed' -Body "405 - metodo nao permitido: $method`n"
        return
    }

    $urlPath = $Context.Request.Url.AbsolutePath
    $file = Resolve-RequestFile -UrlPath $urlPath
    if (-not $file) {
        Send-TextResponse -Context $Context -StatusCode 404 -StatusText 'Not Found' -Body "404 - arquivo nao encontrado: $urlPath`n"
        return
    }

    $bytes = [System.IO.File]::ReadAllBytes($file)
    $extension = [System.IO.Path]::GetExtension($file)
    $Context.Response.StatusCode = 200
    $Context.Response.StatusDescription = 'OK'
    $Context.Response.ContentType = Get-MimeType -Extension $extension
    $Context.Response.ContentLength64 = $bytes.Length
    $Context.Response.Headers['Cache-Control'] = 'no-store, max-age=0'
    $Context.Response.Headers['X-Content-Type-Options'] = 'nosniff'
    if ($method -ne 'HEAD') {
        $Context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
    }
}

function Test-HubProcessRunning {
    # Inclui o executavel de dev (kolnd-hub) e o instalado (Kolnd Hub).
    foreach ($name in @('kolnd-hub', 'Kolnd Hub')) {
        try {
            $found = Get-Process -Name $name -ErrorAction SilentlyContinue
            if ($null -ne $found) { return $true }
        } catch { }
    }
    return $false
}

function Test-ParentProcessAlive {
    if ($ParentPid -le 0) { return $true }
    try {
        $parent = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
        return ($null -ne $parent)
    } catch {
        return $false
    }
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")

try {
    $listener.Start()
} catch {
    Write-Host "[erro] Nao foi possivel abrir http://localhost:$Port/ : $($_.Exception.Message)" -ForegroundColor Red
    Write-Host '       Verifique se a porta ja esta em uso (outro serve-dev) ou rode em uma conta com permissao.' -ForegroundColor Yellow
    try { $listener.Close() } catch { }
    exit 1
}

Write-Host '===================================================================='
Write-Host " Kolnd Hub (Rust/Tauri 2) -- servidor de desenvolvimento do frontend"
Write-Host '===================================================================='
Write-Host "==> URL do app (devUrl): http://localhost:$Port/"
Write-Host "==> Entrypoint: $DistIndex"
Write-Host "==> Modulos ESM: $SrcDir (servidos em /src/)"
Write-Host '==> MIME ES modules: text/javascript; charset=utf-8'
Write-Host '==> Escutando apenas em localhost; sem dependencias npm/Node.js.'
Write-Host ''
Write-Host 'Em outro terminal, rode o app Tauri (devUrl = http://localhost:1420):'
Write-Host '  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-dev.ps1'
Write-Host ''
Write-Host 'Para testar apenas a UI no navegador, abra a URL acima.'
Write-Host 'Pressione Ctrl+C para encerrar.'
Write-Host '===================================================================='

try {
    # Se um Hub ja estiver aberto ao iniciar, fecha quando ele sair.
    $appSeen = Test-HubProcessRunning
    while ($listener.IsListening) {
        $asyncResult = $listener.BeginGetContext($null, $null)
        $stopRequested = $false
        while (-not $asyncResult.AsyncWaitHandle.WaitOne(500)) {
            if (-not (Test-ParentProcessAlive)) {
                Write-Host ''
                Write-Host '==> Processo pai encerrado; fechando servidor dev...' -ForegroundColor Yellow
                $stopRequested = $true
                break
            }
            if (Test-HubProcessRunning) {
                $appSeen = $true
            } elseif ($appSeen) {
                Write-Host ''
                Write-Host '==> Kolnd Hub encerrado; fechando servidor dev...' -ForegroundColor Yellow
                $stopRequested = $true
                break
            }
        }
        if ($stopRequested) { break }
        if (-not $listener.IsListening) { break }

        $context = $null
        try {
            $context = $listener.EndGetContext($asyncResult)
        } catch [System.Net.HttpListenerException] {
            break
        } catch [System.ObjectDisposedException] {
            break
        } catch {
            continue
        }
        if ($null -eq $context) { continue }
        try {
            Serve-Request -Context $context
        } catch {
            try {
                if ($context.Response.StatusCode -eq 200) {
                    Send-TextResponse -Context $context -StatusCode 500 -StatusText 'Internal Server Error' -Body "500 - falha ao servir requisicao.`n"
                }
            } catch {
                # best-effort: cliente pode ter desconectado
            }
        } finally {
            try { $context.Response.Close() } catch { }
        }
    }
} finally {
    try { $listener.Stop() } catch { }
    try { $listener.Close() } catch { }
    Write-Host ''
    Write-Host 'Servidor encerrado.'
}
