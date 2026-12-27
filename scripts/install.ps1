# Android Mirroring CLI installer for Windows (PowerShell)
$ErrorActionPreference = "Stop"

$RepoDir = Split-Path -Parent $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js (>= 18) is required. Install it from https://nodejs.org/"
    exit 1
}

Write-Host "Installing dependencies in $RepoDir..."
Push-Location (Join-Path $RepoDir "server")
try {
    npm install --omit=dev
} finally {
    Pop-Location
}

Push-Location $RepoDir
try {
    npm link
} finally {
    Pop-Location
}

Write-Host ""
Write-Host "Installed! Run from any terminal:"
Write-Host "  android-mirroring"
Write-Host "  android-mirroring --host 0.0.0.0 --port 8000"
