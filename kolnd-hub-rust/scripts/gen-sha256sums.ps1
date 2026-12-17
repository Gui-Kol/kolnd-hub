# gen-sha256sums.ps1 -- Gera e valida SHA-256SUMS dos artefatos de build do
# Kolnd Hub (Tauri 2 / Windows).
#
# Artefatos incluidos (quando presentes):
#   1. instalador NSIS  target\<profile>\bundle\nsis\Kolnd Hub_<versao>_x64-setup.exe
#      (o mais recente *-setup.exe da pasta do bundle)
#   2. binario do app   target\<profile>\Kolnd Hub.exe
#   3. loader WebView2  target\<profile>\WebView2Loader.dll
#   4. Absolem embutido resources\programs\Absolem\Absolem.exe
#
# Saida padrao: target\<profile>\bundle\nsis\SHA-256SUMS, uma linha por arquivo
# no formato `<hash minusculo>  <nome do arquivo>` (duas espacos), ASCII sem BOM
# e CRLF -- mesmo formato do `sha256sum -c` e do padrao legado do kolnd-hub
# (`scripts/gen-sha256sums.ps1`). O arquivo e recriado a cada execucao.
#
# Depois de escrever, o script RE-LE o SHA-256SUMS e recalcula o hash de cada
# arquivo listado; qualquer divergencia sai com codigo != 0. Use `-VerifyOnly`
# para apenas conferir um SHA-256SUMS existente (ex.: na CI / Task 27).
#
# Assinatura Authenticode / SmartScreen:
#   - O instalador e gerado SEM assinatura por padrao (Task 25) porque nao ha
#     certificado Authenticode configurado no projeto/maquina. O script apenas
#     REPORTa o status real via Get-AuthenticodeSignature (NotSigned/Valid/...).
#   - Nenhum certificado/chave/segredo e lido, gravado ou aceito por este
#     script. Assinatura (signtool) exige certificado disponivel e aprovacao
#     explicita do usuario; quando aplicada, rode este script DEPOIS de assinar
#     para que o SHA-256SUMS corresponda ao instalador assinado.
#   - SmartScreen: instalador sem assinatura dispara o aviso "Protegido pelo
#     Windows SmartScreen" / "O Windows protegeu o computador"; para instalar,
#     o usuario clica em "Mais informacoes" e depois em "Executar assim mesmo"
#     ("Execucao de qualquer forma"). Mitigacao: publicar este SHA-256SUMS e o
#     hash no release (o usuario confere com `Get-FileHash <arquivo> -Algorithm
#     SHA256` ou `certutil -hashfile <arquivo> SHA256` antes de executar); com
#     o tempo, a reputacao do binario/certificado reduz o aviso. O mecanismo de
#     atualizacao do Hub (Task 15) aceita NotSigned quando o SHA-256 publicado
#     confere e recusa hash divergente/assinatura invalida.
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\gen-sha256sums.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\gen-sha256sums.ps1 -VerifyOnly
#   ... -Profile debug           # perfil debug (nao e artefato de distribuicao)
#   ... -OutputPath <arquivo>    # saida alternativa (fora da pasta do bundle)
#   ... -BundleDir <pasta>       # pasta custom do bundle NSIS

[CmdletBinding()]
param(
    [ValidateSet('release', 'debug')]
    [string]$Profile = 'release',
    [string]$BundleDir,
    [string]$OutputPath,
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'

$HubRoot = Split-Path -Parent $PSScriptRoot              # kolnd-hub-rust/
$TargetDir = Join-Path $HubRoot "target\$Profile"
$AbsolemExe = Join-Path $HubRoot 'resources\programs\Absolem\Absolem.exe'

if (-not $BundleDir) {
    $BundleDir = Join-Path $TargetDir 'bundle\nsis'
}
if (-not $OutputPath) {
    $OutputPath = Join-Path $BundleDir 'SHA-256SUMS'
}
$ChecksumName = Split-Path -Leaf $OutputPath

function Compute-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

# Resolve o arquivo de um nome listado no SHA-256SUMS: primeiro na pasta de
# saida/bundle (instalador), depois no perfil do build (exe/dll) e por fim no
# Absolem de resources. Retorna $null se ausente.
function Resolve-ArtifactPath([string]$Name) {
    $candidates = @(
        (Join-Path (Split-Path -Parent $OutputPath) $Name),
        (Join-Path $BundleDir $Name),
        (Join-Path $TargetDir $Name),
        (Join-Path (Split-Path -Parent $AbsolemExe) $Name)
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return $candidate
        }
    }
    return $null
}

# Le e valida o formato do SHA-256SUMS; devolve lista de @{ Hash; Name }.
function Read-ChecksumFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "SHA-256SUMS nao encontrado: $Path"
    }
    $entries = @()
    $lineNo = 0
    foreach ($line in (Get-Content -LiteralPath $Path -Encoding ASCII)) {
        $lineNo++
        if ($line -match '^\s*$') { continue }
        if ($line -notmatch '^([0-9a-fA-F]{64})  (.+)$') {
            throw "Linha $lineNo invalida em $Path (esperado '<sha256>  <nome>'): $line"
        }
        $entries += @{ Hash = $Matches[1].ToLowerInvariant(); Name = $Matches[2] }
    }
    if ($entries.Count -eq 0) {
        throw "SHA-256SUMS vazio: $Path"
    }
    return $entries
}

# Confere cada entrada recalculando o SHA-256 do arquivo correspondente.
function Test-ChecksumFile([string]$Path) {
    $entries = Read-ChecksumFile $Path
    $failed = $false
    foreach ($entry in $entries) {
        $artifact = Resolve-ArtifactPath $entry.Name
        if (-not $artifact) {
            Write-Host "    [ERRO] arquivo listado ausente: $($entry.Name)" -ForegroundColor Red
            $failed = $true
            continue
        }
        $actual = Compute-Sha256 $artifact
        if ($actual -eq $entry.Hash) {
            Write-Host "    [OK] $($entry.Name) $actual" -ForegroundColor Green
        } else {
            Write-Host "    [ERRO] hash divergente para $($entry.Name)" -ForegroundColor Red
            Write-Host "           esperado: $($entry.Hash)" -ForegroundColor Red
            Write-Host "           obtido:   $actual" -ForegroundColor Red
            $failed = $true
        }
    }
    if ($failed) {
        throw "Verificacao do SHA-256SUMS falhou: $Path"
    }
}

# --- 1. (So verificacao) ----------------------------------------------------
if ($VerifyOnly) {
    Write-Host "==> Verificando $ChecksumName em $OutputPath"
    Test-ChecksumFile $OutputPath
    Write-Host "==> VERIFICACAO OK: todos os hashes conferem."
    exit 0
}

# --- 2. Coleta os artefatos -------------------------------------------------
if (-not (Test-Path -LiteralPath $BundleDir -PathType Container)) {
    throw "Pasta do bundle NSIS nao encontrada: $BundleDir. Rode scripts\build-installer.ps1 antes."
}

$installer = Get-ChildItem -LiteralPath $BundleDir -Filter '*-setup.exe' -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
if (-not $installer) {
    throw "Nenhum instalador *-setup.exe encontrado em $BundleDir."
}

$artifacts = @(
    @{ Name = $installer.Name; Path = $installer.FullName; Required = $true },
    @{ Name = 'Kolnd Hub.exe'; Path = (Join-Path $TargetDir 'Kolnd Hub.exe'); Required = $false },
    @{ Name = 'WebView2Loader.dll'; Path = (Join-Path $TargetDir 'WebView2Loader.dll'); Required = $false },
    @{ Name = 'Absolem.exe'; Path = $AbsolemExe; Required = $false }
)

$lines = @()
foreach ($artifact in $artifacts) {
    if (-not (Test-Path -LiteralPath $artifact.Path -PathType Leaf)) {
        if ($artifact.Required) {
            throw "Artefato obrigatorio ausente: $($artifact.Path)"
        }
        Write-Host "    [aviso] artefato ausente, pulando: $($artifact.Path)" -ForegroundColor Yellow
        continue
    }
    $file = Get-Item -LiteralPath $artifact.Path
    $hash = Compute-Sha256 $file.FullName
    $lines += "$hash  $($artifact.Name)"
    Write-Host "    $hash  $($artifact.Name) ($([math]::Round($file.Length / 1MB, 1)) MB)"
}

if ($lines.Count -eq 0) {
    throw 'Nenhum artefato encontrado; SHA-256SUMS nao foi gerado.'
}

# --- 3. Escreve o SHA-256SUMS (ASCII sem BOM, CRLF) -------------------------
$outDir = Split-Path -Parent $OutputPath
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}
[System.IO.File]::WriteAllText($OutputPath, (($lines -join "`r`n") + "`r`n"), [System.Text.Encoding]::ASCII)
Write-Host "==> $ChecksumName gerado: $OutputPath ($($lines.Count) linha(s))"

# --- 4. Re-validacao imediata ----------------------------------------------
Write-Host "==> Re-validando hashes gravados em $ChecksumName ..."
Test-ChecksumFile $OutputPath
Write-Host "==> INTEGRIDADE OK: todos os hashes foram reconferidos."

# --- 5. Status de assinatura (informativo; nao assina) ----------------------
$sig = Get-AuthenticodeSignature -LiteralPath $installer.FullName
$signer = ''
if ($sig.SignerCertificate) {
    $signer = " (assunto: $($sig.SignerCertificate.Subject))"
}
Write-Host "==> Assinatura Authenticode do instalador: $($sig.Status)$signer"
if ($sig.Status -ne 'Valid') {
    Write-Host '    [aviso] Instalador SEM assinatura Authenticode valida.' -ForegroundColor Yellow
    Write-Host '    [aviso] SmartScreen pode exibir "Protegido pelo Windows SmartScreen";' -ForegroundColor Yellow
    Write-Host '            o usuario deve conferir este SHA-256SUMS e usar "Mais informacoes" >' -ForegroundColor Yellow
    Write-Host '            "Executar assim mesmo" somente se o hash bater.' -ForegroundColor Yellow
}
Write-Host "==> SHA-256SUMS pronto para publicacao junto com o instalador."
exit 0
