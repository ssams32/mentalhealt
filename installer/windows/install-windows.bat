@echo off
setlocal
cd /d "%~dp0"

set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS_EXE%" set "PS_EXE=powershell.exe"

if not exist "%~dp0install-windows.ps1" (
    "%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -Command "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Write-Host ([regex]::Unescape('\n[\uC548\uB0B4] \uAC19\uC740 \uD3F4\uB354\uC5D0 install-windows.ps1 \uD30C\uC77C\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.\n\uC555\uCD95 \uD30C\uC77C \uC548\uC5D0\uC11C \uBC14\uB85C \uC2E4\uD589\uD558\uC168\uB2E4\uBA74, \uBA3C\uC800 \uBC14\uD0D5\uD654\uBA74\uC5D0 [\uBAA8\uB450 \uC555\uCD95 \uD480\uAE30]\uB97C \uD55C \uB4A4 \uD3F4\uB354 \uC548\uC5D0\uC11C \uB2E4\uC2DC \uC2E4\uD589\uD574 \uC8FC\uC138\uC694.\n')) -ForegroundColor Yellow; [void](Read-Host ([regex]::Unescape('\uCC3D\uC744 \uB2EB\uC73C\uB824\uBA74 Enter \uD0A4\uB97C \uB204\uB974\uC138\uC694')))"
    exit /b 1
)

"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-windows.ps1" %*
exit /b %ERRORLEVEL%
