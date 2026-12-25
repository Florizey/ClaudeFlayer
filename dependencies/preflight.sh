#!/bin/sh
# Checks everything the bot needs; run it before every start. A shell script, because Node.js itself may be missing
# (on Windows run it in Git Bash). Usage: sh dependencies/preflight.sh [--install]     (static-configs/start.sh runs it)
#   - npm libraries (package.json): missing ones are installed into cache/shared without asking
#   - system programs (Node.js, npm): only reported; --install installs them, after the player said yes
# Exit code: 0 = ready, 2 = a system program needs the player's permission, 1 = installing the libraries failed
HERE=$(cd "$(dirname "$0")" && pwd) || exit 1

# The minimum Node.js version is "engines" in package.json
MIN=$(sed -n 's/.*"node": *">=\([0-9]*\).*/\1/p' "$HERE/package.json")
[ -n "$MIN" ] || { echo 'package.json: engines.node (">=NN") is missing'; exit 1; }

depends=''
if ! command -v node >/dev/null 2>&1; then
  depends="Node.js $MIN or newer"
else
  major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)
  if [ "${major:-0}" -lt "$MIN" ]; then depends="Node.js $MIN or newer (found $(node -v 2>/dev/null))"
  elif ! command -v npm >/dev/null 2>&1; then depends='npm'
  fi
fi

if [ -n "$depends" ]; then
  if command -v brew >/dev/null 2>&1; then cmd='brew install node'
  elif command -v winget >/dev/null 2>&1; then cmd='winget install OpenJS.NodeJS.LTS'
  elif command -v apt-get >/dev/null 2>&1; then cmd='sudo apt-get install nodejs npm'
  elif command -v dnf >/dev/null 2>&1; then cmd='sudo dnf install nodejs npm'
  elif command -v pacman >/dev/null 2>&1; then cmd='sudo pacman -S nodejs npm'
  else cmd='download it from https://nodejs.org'
  fi
  if [ "$1" = --install ]; then
    case $cmd in
      brew*|winget*) $cmd >&2 && hash -r && exec sh "$0" ;;
    esac
    printf 'I cannot install this myself, please run this and tell me when it is done:\n\n%s\n' "$cmd"
    exit 1
  fi
  printf "I'm missing the following dependencies\n\n%s\n\nShould I go forward and install them myself?\n" "$depends"
  exit 2
fi

node "$HERE/install.js" --if-missing || { printf '🔴 **Failed**\n\nInstalling the npm libraries failed, see the output above.\n\nShall I try one more time?\n'; exit 1; }
[ "$QUIET" ] || echo 'all dependencies are installed'
