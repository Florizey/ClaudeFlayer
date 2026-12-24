@echo off
rem Start ClaudeBot:  start-bot.cmd <server-ip> <port> <bot-name>     e.g. start-bot.cmd 192.168.1.20 25565 ClaudeBot
rem Also works with a server profile from metadata.json (start-bot.cmd local), or nothing for the default profile.
cd /d "%~dp0.."
set "PATH=%PATH%;C:\Program Files\nodejs"
if not exist cache\libraries ( echo Installing libraries... & node dependencies\install.js )
node bot.js %*
pause
