# Navi-Deck – altes Navi als Stream Deck

Macht ein altes Navi mit Windows CE zum USB-Touch-Display für das Handy-Deck. Es zeigt dieselben Tasten, Seiten und dasselbe Aussehen wie auf dem Handy, nur ohne WLAN und ohne Akku-Sorgen: Strom und Daten kommen über ein einziges USB-Kabel vom PC.

Getestet mit dem **Medion GoPal P4440 M20 (MD 98530)**, Windows CE 5.0, 480×272.

## So funktioniert es

- Das Navi ist bewusst „dumm“: Die App (`app/`) zeigt nur Bildbereiche an, die der PC schickt, und meldet Berührungen.
- Das Handy-Deck-Plugin (`navi.js`) zeichnet die Oberfläche (`lib/navi-render.js`), schickt nur geänderte Bereiche und leitet Tipps als Tastendrücke an OpenDeck weiter.
- Verbindung: USB-Seriell im ActiveSync-Modus des Navis. Linux erkennt das Navi mit dem eingebauten Treiber `ipaq` als `/dev/ttyUSB0`. Das Plugin sucht das Gerät selbst und verbindet sich automatisch neu.

Das Navi blättert unabhängig vom Handy. Die Aktionen „Nächste Seite“/„Vorherige Seite“ blättern das Gerät, auf dem die Taste gedrückt wurde.

## Voraussetzungen

- **Linux** am PC (Windows wird für das Navi noch nicht unterstützt).
- Der Benutzer muss auf `/dev/ttyUSB*` zugreifen dürfen. Unter Arch/CachyOS:
  ```sh
  sudo usermod -aG uucp $USER
  ```
  Danach ab- und wieder anmelden. Auch mit OpenDeck als Flatpak nötig: Das Plugin läuft über `flatpak-spawn --host` außerhalb der Sandbox.
- Optional: ImageMagick (`magick`) oder `rsvg-convert` für Tastenbilder im JPEG- oder SVG-Format und für ein eigenes Hintergrundbild. PNG-Bilder gehen ohne Zusatzprogramme.

## App bauen

Die App braucht den Cross-Compiler [CeGCC](https://github.com/MaxKellermann/cegcc-build). Einmalig bauen (unter Arch/CachyOS getestet; die zusätzlichen Schalter sind für neuere GCC-Versionen nötig):

```sh
git clone https://github.com/MaxKellermann/cegcc-build ~/Projekte/cegcc-build
cd ~/Projekte/cegcc-build && git submodule update --init --depth 1
sed -i 's/--disable-werror$/--disable-werror --disable-gdb --disable-gdbserver --disable-sim --disable-readline --disable-libdecnumber/' build.sh
mkdir -p ~/.local/cegcc/arm-mingw32ce/include
cp -r w32api/include/. mingw/include/. ~/.local/cegcc/arm-mingw32ce/include/
mkdir -p ~/Projekte/cegcc-out && cd ~/Projekte/cegcc-out
env CFLAGS="-O2 -w -std=gnu11 -fpermissive -Wno-error=implicit-function-declaration -Wno-error=incompatible-pointer-types -Wno-error=int-conversion" \
    CXXFLAGS="-O2 -w -std=gnu++14 -fpermissive" CFLAGS_FOR_TARGET="-O2" CXXFLAGS_FOR_TARGET="-O2" \
    ~/Projekte/cegcc-build/build.sh --prefix=$HOME/.local/cegcc -j$(nproc)
```

Dann die App:

```sh
navi/app/build.sh
```

## Aufs Navi bringen

1. Navi anschließen und **Massenspeicher** wählen.
2. Im Hauptverzeichnis `MENU.EXE` in `MENU_ORIG.EXE` umbenennen (vorher am besten den ganzen Speicher sichern).
3. `navi/app/MENU.EXE` ins Hauptverzeichnis kopieren, Navi auswerfen und neu starten.

Das Navi zeigt „Warte auf PC …“, bis das Plugin es übernimmt. Danach im **ActiveSync-Modus** angeschlossen lassen (die Abfrage beim Anstecken wählt ihn nach ein paar Sekunden von selbst).

**Zurück zum Original-Menü:** 5 Sekunden in die linke obere Ecke drücken. Dort kann man das Navi wieder als Massenspeicher anschließen.

## Diagnose

`diagnose/diagnose.c` ist ein Prüfprogramm (ebenfalls als `MENU.EXE` zu starten): Es zeigt Auflösung und Touch, prüft vorhandene Systemdateien und USB-Modi, findet den USB-Seriell-Port und testet die Verbindung mit Klartext (`HELLO n`, `DOWN n`, `UP n`). Ergebnisse stehen in `gopal-diag.txt` neben der EXE.

```sh
~/.local/cegcc/bin/arm-mingw32ce-gcc -O2 -Wall -o MENU.EXE navi/diagnose/diagnose.c
```

Ergebnis beim GoPal P4440: USB-Seriell auf `COM9:`, kein RNDIS-Treiber, Netzwerk-Unterbau (Winsock, TCP/IP, NDIS) vorhanden, keine Bild-Bibliotheken und kein .NET.

## Protokoll

Rahmen: `A5 5A | Typ | Folgenummer | Länge (2, LE) | Nutzdaten | CRC16-CCITT (2, LE)`. Jeder Rahmen außer `ACK` wird mit `ACK(Folgenummer)` bestätigt und wiederholt, bis die Bestätigung kommt. Doppelte Rahmen werden an der Folgenummer erkannt.

| Typ | Richtung | Inhalt |
|---|---|---|
| `0x10 HELLO` | Navi → PC | Version, Breite, Höhe (alle 2 s, bis der PC antwortet) |
| `0x11 TOUCH` | Navi → PC | Art (0 = runter, 2 = hoch), x, y |
| `0x12 ACK` | beide | bestätigte Folgenummer |
| `0x20 START` | PC → Navi | neue Sitzung, alte Folgenummern vergessen |
| `0x21 BLIT` | PC → Navi | x, y, Breite, Höhe, Kodierung (0 = roh, 1 = RLE), Pixel in RGB565 |
| `0x22 PING` | PC → Navi | hält die Verbindung wach (ohne Lebenszeichen nach 5 s zeigt das Navi wieder „Warte auf PC“) |

RLE: Steuerbyte mit gesetztem Bit 7 = `(c & 0x7F) + 1` Wiederholungen des folgenden Pixels, sonst `c + 1` einzelne Pixel.

## Test ohne Navi

`navi/test/run.sh` baut einen Simulator mit derselben `proto.c` wie die App und verbindet ihn über ein Pseudo-Terminal mit `navi.js`. Geprüft werden Tastendrücke, Blättern, Live-Änderungen und das Bild pixelgenau, auch mit 15 % verlorenen Rahmen. Braucht `gcc`, `node` und `socat`.

## Grenzen

- Nur ein Finger (der Touchscreen ist resistiv).
- Glas-Effekt und Unschärfe hinter leeren Tasten werden nicht nachgebildet, das Hintergrundbild wird vom PC vorab weichgezeichnet. Der Seitenname wird beim Blättern nicht eingeblendet, Emoji-Seitensymbole erscheinen als Seitenzahl.
- 65.536 Farben: Farbverläufe können leicht stufig wirken.
