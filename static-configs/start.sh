#!/bin/sh
# Starts the bot on macOS, Linux and Windows with Git Bash. (Windows without it: start.cmd, which does the same.)
#   sh static-configs/start.sh                          the greeting: asks for ip, port and name
#   sh static-configs/start.sh <ip> <port> <name>       starts the bot, reports success or failure
#   ... --install    the user agreed to install Node.js
#   ... --retry      the user wants another try: ends a bot that still runs first
# Everything it prints is the message for the user, word for word. This file only makes sure Node.js is there; the rest
# is start.js. Exit code: 0 = the bot joined (now run wait.js), 2 = waiting for the user's answer, 1 = failed
HERE=$(cd "$(dirname "$0")" && pwd) || exit 1

if [ $# -eq 0 ]; then
  printf "Hello, to start using the bot please specify:\n\n1. Server IP\n2. Server port\n3. Bot's name? (3-16 letters, digits or _)\n"
  exit 2
fi

MIN=$(sed -n 's/.*"node": *">=\([0-9]*\).*/\1/p' "$HERE/../dependencies/package.json") # "engines" in package.json
missing=''
if ! command -v node >/dev/null 2>&1; then missing="Node.js $MIN or newer"
elif [ "$(node -p 'parseInt(process.versions.node)' 2>/dev/null || echo 0)" -lt "$MIN" ]; then missing="Node.js $MIN or newer (found $(node -v 2>/dev/null))"
elif ! command -v npm >/dev/null 2>&1; then missing='npm'
fi
[ -z "$missing" ] && exec node "$HERE/start.js" "$@"

case " $* " in
  *' --install '*) ;;
  *) printf "I'm missing the following dependencies\n\n%s\n\nShould I go forward and install them myself?\n" "$missing"; exit 2 ;;
esac
have() { command -v "$1" >/dev/null 2>&1; }
if [ -z "$TRIED" ] && { have brew || have winget; }; then # no password needed
  if have brew; then brew install node >&2
  else winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements >&2; PATH="$PATH:/c/Program Files/nodejs"; export PATH
  fi && TRIED=1 exec sh "$0" "$@"
fi
if [ -n "$TRIED" ] || have node; then cmd='' # the system's own package is too old
elif have apt-get; then cmd='sudo apt-get install nodejs npm'
elif have dnf; then cmd='sudo dnf install nodejs npm'
elif have pacman; then cmd='sudo pacman -S nodejs npm'
elif have zypper; then cmd='sudo zypper install nodejs npm'
elif have apk; then cmd='sudo apk add nodejs npm'
else cmd=''
fi
printf 'I cannot install this myself. Please install %s and tell me when it is done:\n\n%s\n' "$missing" "${cmd:-https://nodejs.org/en/download}"
exit 1
