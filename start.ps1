# PowerShell startup script for PhotoBatch Pro
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host " Stopping all running Python processes..." -ForegroundColor Yellow
Write-Host "==================================================" -ForegroundColor Cyan

Get-Process -Name "python", "python3", "py" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1

Write-Host "==================================================" -ForegroundColor Cyan
Write-Host " Starting PhotoBatch Pro Fresh..." -ForegroundColor Green
Write-Host "==================================================" -ForegroundColor Cyan

Set-Location $PSScriptRoot

$pyCmd = $null
if (Get-Command python -ErrorAction SilentlyContinue) {
    $pyCmd = "python"
} elseif (Get-Command py -ErrorAction SilentlyContinue) {
    $pyCmd = "py"
} elseif (Get-Command python3 -ErrorAction SilentlyContinue) {
    $pyCmd = "python3"
}

if ($pyCmd) {
    Write-Host "Server starting at http://127.0.0.1:5000" -ForegroundColor Green
    Write-Host "Press Ctrl+C to stop the server." -ForegroundColor Gray
    & $pyCmd app.py
} else {
    Write-Host "Error: Python was not found in PATH." -ForegroundColor Red
}
