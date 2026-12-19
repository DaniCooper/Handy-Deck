#!/bin/sh
# Baut MENU.EXE für das Navi. Braucht den Cross-Compiler CeGCC (arm-mingw32ce-gcc),
# siehe navi/README.md. Pfad zum Compiler bei Bedarf mit CEGCC=… vorgeben.
set -e
cd "$(dirname "$0")"
CEGCC="${CEGCC:-$HOME/.local/cegcc}"
"$CEGCC/bin/arm-mingw32ce-gcc" -O2 -Wall -o MENU.EXE navideck.c proto.c
"$CEGCC/bin/arm-mingw32ce-strip" MENU.EXE
echo "Fertig: $(pwd)/MENU.EXE"
