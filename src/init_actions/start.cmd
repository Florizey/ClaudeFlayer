@rem Launcher for Windows: starts the bot with a server IP, port and bot name. Arguments and exit codes: see start.sh.
@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "MIN=22"
for /f %%v in ('powershell -NoProfile -Command "(Get-Content ..\..\package.json -Raw | ConvertFrom-Json).engines.node -replace '\D',''"') do set "MIN=%%v"

:check
where node >nul 2>nul || goto missing
node -e "process.exit(parseInt(process.versions.node) < %MIN% ? 1 : 0)" || goto missing
where npm >nul 2>nul || goto missing
node start.js %*
exit /b %errorlevel%

:missing
echo %* | findstr /c:"--install" >nul && goto install
echo I'm missing the following dependencies
echo.
echo Node.js %MIN% or newer
echo.
echo Should I go forward and install them myself?
exit /b 2

:install
if defined TRIED goto manual
where winget >nul 2>nul || goto manual
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements 1>&2
set "TRIED=1"
set "PATH=%ProgramFiles%\nodejs;%PATH%"
goto check

:manual
echo I cannot install this myself. Please install Node.js %MIN% or newer and tell me when it is done:
echo.
echo https://nodejs.org/en/download
exit /b 1
