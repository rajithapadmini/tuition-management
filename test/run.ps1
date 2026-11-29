$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

$fnm = Get-Command fnm -ErrorAction SilentlyContinue
if ($fnm) {
    (& $fnm.Source env --shell powershell | Out-String) | Invoke-Expression
    & $fnm.Source use 22
} else {
    $fnmPath = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter fnm.exe -Recurse -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
    if (-not $fnmPath) {
        throw 'fnm is required. Run: winget install --id Schniz.fnm --exact'
    }
    (& $fnmPath env --shell powershell | Out-String) | Invoke-Expression
    & $fnmPath use 22
}

node --test test/*.test.js
