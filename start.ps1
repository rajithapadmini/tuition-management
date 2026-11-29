$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$fnm = Get-Command fnm -ErrorAction SilentlyContinue
if (-not $fnm) {
    $fnmPath = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter fnm.exe -Recurse -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
    if (-not $fnmPath) {
        throw 'fnm is not installed. Run: winget install --id Schniz.fnm --exact'
    }
} else {
    $fnmPath = $fnm.Source
}

(& $fnmPath env --shell powershell | Out-String) | Invoke-Expression
& $fnmPath install 22
& $fnmPath use 22

Write-Host "Using Node $(& node --version)" -ForegroundColor Cyan

if (-not (Test-Path 'node_modules\express\package.json')) {
    Write-Host 'Dependencies are missing. Running npm ci...' -ForegroundColor Yellow
    npm ci
}

npm start
