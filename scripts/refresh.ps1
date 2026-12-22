<#
.SYNOPSIS
  Met à jour ProbaFoot : résultats récents, matchs à venir, prévisions figées, backtest si dû.
.DESCRIPTION
  Un passage par défaut. Avec -Loop, repète toutes les -EveryHours heures (fenêtre de terminal à laisser ouverte).
  Un verrou empêche deux passages simultanés. Journaux : data\logs\refresh_AAAAMMJJ.log (30 jours conservés).
.PARAMETER Python
  Interpréteur à utiliser (défaut : « python » du PATH, ou la variable PROBAFOOT_PYTHON).
#>
param(
    [switch]$Loop,
    [double]$EveryHours = 6,
    [string]$Python = $(if ($env:PROBAFOOT_PYTHON) { $env:PROBAFOOT_PYTHON } else { 'python' }),
    [string[]]$Leagues = @('E0', 'F1')
)

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$env:PYTHONIOENCODING = 'utf-8'
$logDir = Join-Path $root 'data\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$mutex = New-Object System.Threading.Mutex($false, 'Global\ProbaFootRefresh')
if (-not $mutex.WaitOne(0)) {
    Write-Host 'Un passage est déjà en cours : rien à faire.'
    exit 0
}

function Invoke-Pass {
    $log = Join-Path $logDir ("refresh_{0:yyyyMMdd}.log" -f (Get-Date))
    $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Add-Content -Path $log -Encoding utf8 -Value "=== $stamp ==="
    $out = & $Python -m probafoot refresh --leagues @Leagues 2>&1 | Out-String
    $code = $LASTEXITCODE
    Add-Content -Path $log -Encoding utf8 -Value $out
    Add-Content -Path $log -Encoding utf8 -Value "=== fin (code $code) ==="
    Get-ChildItem $logDir -Filter 'refresh_*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | Remove-Item -ErrorAction SilentlyContinue
    return $code
}

try {
    do {
        $code = Invoke-Pass
        if ($code -ne 0) { Write-Warning "Passage terminé avec des erreurs (code $code). Voir data\logs." }
        if ($Loop) { Start-Sleep -Seconds ([int]($EveryHours * 3600)) }
    } while ($Loop)
    exit $code
}
finally {
    $mutex.ReleaseMutex()
}
