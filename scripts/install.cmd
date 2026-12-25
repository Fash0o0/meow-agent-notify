@echo off
setlocal
chcp 65001 >nul
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set "MEOW_EXIT_CODE=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %MEOW_EXIT_CODE%
