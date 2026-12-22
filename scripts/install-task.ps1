<#
.SYNOPSIS
  Programme (ou retire) la mise à jour automatique de ProbaFoot dans le Planificateur de tâches Windows.
.DESCRIPTION
  Crée la tâche « ProbaFoot - mise à jour » qui lance scripts\refresh.ps1 toutes les N heures, avec votre compte,
  uniquement quand vous êtes connecté. Aucun droit administrateur requis. Retrait : -Uninstall.
.EXAMPLE
  .\scripts\install-task.ps1                # toutes les 6 heures
  .\scripts\install-task.ps1 -EveryHours 4
  .\scripts\install-task.ps1 -Uninstall
#>
param(
    [double]$EveryHours = 6,
    [switch]$Uninstall
)
$name = 'ProbaFoot - mise à jour'

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Tâche « $name » retirée."
    exit 0
}

$py = (Get-Command python -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot 'refresh.ps1'
$arg = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" -Python `"$py`""
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Hours $EveryHours)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Description 'Résultats récents, matchs à venir et prévisions ProbaFoot' -Force | Out-Null
Write-Host "Tâche « $name » programmée toutes les $EveryHours h (premier passage dans 2 minutes). Journaux : data\logs"
