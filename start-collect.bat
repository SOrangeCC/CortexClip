@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-collect.ps1" %*
if errorlevel 1 (
    echo.
    echo [CortexClip] Launcher exited with an error. Press any key to close...
    pause >nul
)
