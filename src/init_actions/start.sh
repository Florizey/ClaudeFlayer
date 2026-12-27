#!/bin/sh
# Launcher for Linux and Mac: starts the bot with a server IP, port and bot name.
#   sh src/init_actions/start.sh                       checks the dependencies, then asks for ip, port and name
#   sh src/init_actions/start.sh <ip> <port> <name>    starts the bot, reports success or failure
#   ... --install    the user agreed to install Node.js
#   ... --retry      the user wants another try: ends a bot that still runs first
# This file only makes sure Node.js is there, the rest is start.js. All it prints is the message for the user, word for word.
# Exit code: 0 the bot joined, now listen; 2 waiting for the user's answer; 1 failed
HERE=$(cd "$(dirname "$0")" && pwd) || exit 1
MIN=$(sed -n 's/.*"node": *">=\([0-9]*\).*/\1/p' "$HERE/../../package.json")
have() { command -v "$1" >/dev/null 2>&1; }

missing=''
if ! have node; then missing="Node.js $MIN or newer"
elif [ "$(node -p 'parseInt(process.versions.node)')" -lt "$MIN" ]; then missing="Node.js $MIN or newer (found $(node -v))"
elif ! have npm; then missing='npm'
fi
[ -z "$missing" ] && exec node "$HERE/start.js" "$@"

case " $* " in *' --install '*) ;; *)
  printf "I'm missing the following dependencies\n\n%s\n\nShould I go forward and install them myself?\n" "$missing"; exit 2 ;;
esac
if [ -z "$TRIED" ] && have brew; then brew install node >&2 && TRIED=1 exec sh "$0" "$@"; fi # needs no password

manual='https://nodejs.org/en/download'
if [ -z "$TRIED" ] && ! have node; then # else the package of the system is too old
  for m in 'apt-get install' 'dnf install' 'pacman -S' 'zypper install' 'apk add'; do have "${m%% *}" && manual="sudo $m nodejs npm" && break; done
fi
printf 'I cannot install this myself. Please install %s and tell me when it is done:\n\n%s\n' "$missing" "$manual"
exit 1
