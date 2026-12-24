@echo off
rem Start ClaudeBot. Optional argument: server profile name from metadata.json (default: defaultServer)
cd /d "%~dp0"
set "PATH=%PATH%;C:\Program Files\nodejs"
if not exist cache\libraries ( echo Installing libraries... & node dependencies\install.js )
node bot.js %*
pause
