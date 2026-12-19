#!/bin/sh
# Ende-zu-Ende-Test ohne Navi: Plugin-Seite (navi.js) gegen einen Simulator mit derselben
# proto.c wie die Navi-App, verbunden über ein Pseudo-Terminal. Braucht gcc, node und socat.
set -e
cd "$(dirname "$0")"
gcc -O2 -Wall -o sim sim.c ../app/proto.c
gcc -O2 -Wall -o fuzz fuzz.c ../app/proto.c && ./fuzz
for loss in 0 15; do node e2e.js "$loss"; done
