$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BackendDir = Join-Path $RepoRoot "backend"
$VenvDir = Join-Path $BackendDir ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$EnvFile = Join-Path $RepoRoot ".env.collect"

function Find-Python310Plus {
    $candidates = @(
        @{ Exe = "py"; Args = @("-3") },
        @{ Exe = "python"; Args = @() },
        @{ Exe = "python3"; Args = @() }
    )
    foreach ($cand in $candidates) {
        $cmd = Get-Command $cand.Exe -ErrorAction SilentlyContinue
        if (-not $cmd) { continue }
        try {
            $ver = & $cand.Exe @($cand.Args + @("-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')")) 2>$null
            if ($LASTEXITCODE -eq 0 -and $ver) {
                $parts = $ver.Trim().Split(".")
                if ([int]$parts[0] -eq 3 -and [int]$parts[1] -ge 10) {
                    return @{ Exe = $cand.Exe; Args = $cand.Args; Version = $ver.Trim() }
                }
            }
        } catch {
        }
    }
    throw "Python 3.10+ not found. Please install Python 3.10-3.14 and add it to PATH."
}

function Load-DotEnvFile($Path) {
    if (-not (Test-Path $Path)) { return }
    Write-Host "[CortexClip] Loading config from $Path" -ForegroundColor Cyan
    foreach ($rawLine in Get-Content -Path $Path -Encoding UTF8) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith("#")) { continue }
        $idx = $line.IndexOf("=")
        if ($idx -le 0) { continue }
        $key = $line.Substring(0, $idx).Trim()
        $val = $line.Substring($idx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            if ($val.Length -ge 2) { $val = $val.Substring(1, $val.Length - 2) }
        }
        if ($key) {
            [Environment]::SetEnvironmentVariable($key, $val, "Process")
        }
    }
}

Write-Host "=== CortexClip Data Collector Launcher ===" -ForegroundColor Green

$py = Find-Python310Plus
Write-Host "[CortexClip] Using $($py.Exe) (Python $($py.Version))"

if (-not (Test-Path $VenvPython)) {
    Write-Host "[CortexClip] Creating virtual environment at $VenvDir ..."
    & $py.Exe @($py.Args + @("-m", "venv", $VenvDir))
    if ($LASTEXITCODE -ne 0) { throw "Failed to create backend\.venv" }
}

$depsOk = $false
try {
    & $VenvPython -c "import fastapi, uvicorn, mss, PIL" 2>$null
    if ($LASTEXITCODE -eq 0) { $depsOk = $true }
} catch {
    $depsOk = $false
}

if (-not $depsOk) {
    Write-Host "[CortexClip] Installing backend dependencies (.[api,capture]) ..." -ForegroundColor Cyan
    Push-Location $BackendDir
    try {
        & $VenvPython -m pip install --disable-pip-version-check -e ".[api,capture]"
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[CortexClip] Retrying pip install with Tsinghua PyPI mirror ..." -ForegroundColor Yellow
            & $VenvPython -m pip install --disable-pip-version-check -i https://pypi.tuna.tsinghua.edu.cn/simple -e ".[api,capture]"
            if ($LASTEXITCODE -ne 0) { throw "pip install failed" }
        }
    } finally {
        Pop-Location
    }
}

Load-DotEnvFile $EnvFile

if (-not $env:CORTEX_FFMPEG) {
    $ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
    if (-not $ff -and (Test-Path "C:\ffmpeg\bin\ffmpeg.exe")) {
        $env:CORTEX_FFMPEG = "C:\ffmpeg\bin\ffmpeg.exe"
    }
}
if (-not $env:CORTEX_FFPROBE) {
    $fp = Get-Command ffprobe -ErrorAction SilentlyContinue
    if (-not $fp -and (Test-Path "C:\ffmpeg\bin\ffprobe.exe")) {
        $env:CORTEX_FFPROBE = "C:\ffmpeg\bin\ffprobe.exe"
    }
}

Write-Host "[CortexClip] Running environment preflight (doctor) ..."
Push-Location $BackendDir
try {
    & $VenvPython -m app.cli.main doctor | Out-Host
} catch {
    Write-Host "[CortexClip] Preflight reported warnings; continuing." -ForegroundColor Yellow
} finally {
    Pop-Location
}

$ServerUrl = "http://127.0.0.1:8000"
$TerminalUrl = "$ServerUrl/terminal"
Write-Host "[CortexClip] Starting backend server at $ServerUrl ..." -ForegroundColor Green
Write-Host "[CortexClip] Console URL: $TerminalUrl (switch top-right toggle to Live to start recording)" -ForegroundColor Cyan
Write-Host "[CortexClip] Press Ctrl+C to stop." -ForegroundColor DarkGray

Start-Job -ScriptBlock {
    param($CheckUrl, $OpenUrl)
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 300
        try {
            $resp = Invoke-WebRequest -Uri "$CheckUrl/api/sessions" -UseBasicParsing -TimeoutSec 1
            if ($resp.StatusCode -eq 200) {
                Start-Process $OpenUrl
                break
            }
        } catch {
        }
    }
} -ArgumentList $ServerUrl, $TerminalUrl | Out-Null

Push-Location $BackendDir
try {
    & $VenvPython -u -m app.api.server
} finally {
    Pop-Location
}
