#!/bin/sh
# Starts the bot in the background. Everything it prints is the message for the user, word for word.
#   sh static-configs/start.sh                          the greeting: asks for ip, port and name
#   sh static-configs/start.sh <ip> <port> <name>       checks the dependencies, starts, reports success or failure
#   ... --install    the user agreed to install what is missing
#   ... --retry      the user wants another try: ends a bot that still runs first
# Exit code: 0 = the bot joined (now run wait.js), 2 = waiting for the user's answer, 1 = failed
HERE=$(cd "$(dirname "$0")" && pwd) || exit 1
install='' retry='' ip='' port='' name=''
for a in "$@"; do
  case $a in
    --install) install=--install ;;
    --retry) retry=--retry ;;
    *) if [ -z "$ip" ]; then ip=$a; elif [ -z "$port" ]; then port=$a; elif [ -z "$name" ]; then name=$a; fi ;;
  esac
done

if [ -z "$ip" ]; then
  printf "Hello, to start using the bot please specify:\n\n1. Server IP\n2. Server port\n3. Bot's name? (3-16 letters, digits or _)\n"
  exit 2
fi
case $port in ''|*[!0-9]*|??????*) echo 'Server port? (1-65535)'; exit 2 ;; esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then echo 'Server port? (1-65535)'; exit 2; fi
if ! printf '%s' "$name" | grep -Eq '^[A-Za-z0-9_]{3,16}$'; then echo "Bot's name? (3-16 letters, digits or _)"; exit 2; fi

QUIET=1 sh "$HERE/../dependencies/preflight.sh" $install || exit $?
exec node "$HERE/start.js" "$ip" "$port" "$name" $retry
