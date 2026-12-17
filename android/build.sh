#!/usr/bin/env bash
# Baut die Handy-Deck-App ohne Gradle, nur mit den Android-SDK-Werkzeugen.
#
# Benötigt (Ubuntu/Debian):  apt install android-sdk-platform-23 aapt dalvik-exchange zipalign apksigner
# Benötigt (Arch/CachyOS):   Android SDK mit platforms/android-23 und build-tools, Pfad über ANDROID_SDK setzen
#
# Signierschlüssel: HANDYDECK_KEYSTORE (Standard: ~/.config/handy-deck/android-signing.jks)
# Wird beim ersten Bauen erzeugt. Für Updates immer denselben Schlüssel verwenden,
# sonst muss die App vor der Installation deinstalliert werden. NICHT ins Repo legen.
set -euo pipefail
cd "$(dirname "$0")"

SDK="${ANDROID_SDK:-/usr/lib/android-sdk}"
PLATFORM="$SDK/platforms/android-23/android.jar"
find_tool() { command -v "$1" 2>/dev/null || ls "$SDK"/build-tools/*/"$1" 2>/dev/null | tail -1; }
AAPT="$(find_tool aapt)"
DX="$(find_tool dx)"
ZIPALIGN="$(find_tool zipalign)"
APKSIGNER="$(find_tool apksigner)"
KEYSTORE="${HANDYDECK_KEYSTORE:-$HOME/.config/handy-deck/android-signing.jks}"
KS_PASS="${HANDYDECK_KEYSTORE_PASS:-android}"

for t in "$PLATFORM" "$AAPT" "$DX" "$ZIPALIGN" "$APKSIGNER"; do
	[ -e "$t" ] || { echo "Fehlt: $t" >&2; exit 1; }
done

rm -rf build
mkdir -p build/gen build/classes

echo "› Ressourcen"
"$AAPT" package -f -m -J build/gen -M AndroidManifest.xml -S res -I "$PLATFORM"

echo "› Java kompilieren"
javac --release 8 -nowarn -Xlint:-options -encoding UTF-8 -classpath "$PLATFORM" -d build/classes \
	$(find src build/gen -name '*.java')

echo "› Dex"
"$DX" --dex --min-sdk-version=23 --output=build/classes.dex build/classes

echo "› APK packen"
"$AAPT" package -f -M AndroidManifest.xml -S res -I "$PLATFORM" -F build/unsigned.apk
(cd build && "$AAPT" add unsigned.apk classes.dex >/dev/null)
"$ZIPALIGN" -f -p 4 build/unsigned.apk build/aligned.apk

if [ ! -f "$KEYSTORE" ]; then
	echo "› Neuer Signierschlüssel: $KEYSTORE"
	mkdir -p "$(dirname "$KEYSTORE")"
	keytool -genkeypair -keystore "$KEYSTORE" -storepass "$KS_PASS" -keypass "$KS_PASS" \
		-alias handydeck -keyalg RSA -keysize 2048 -validity 10000 \
		-dname "CN=Handy-Deck, O=Dani" >/dev/null
	chmod 600 "$KEYSTORE"
fi

echo "› Signieren"
"$APKSIGNER" sign --ks "$KEYSTORE" --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
	--ks-key-alias handydeck --out build/Handy-Deck.apk build/aligned.apk
"$APKSIGNER" verify build/Handy-Deck.apk

echo "✓ build/Handy-Deck.apk ($(du -h build/Handy-Deck.apk | cut -f1))"
