@echo off
rem Start ClaudeBot. Optional argument: server profile name from config.json (default: defaultServer)
cd /d "%~dp0"
set "PATH=%PATH%;C:\Program Files\nodejs"
if not exist node_modules ( echo Installing dependencies... & call npm install --no-fund --no-audit )
node bot.js %*
pause
