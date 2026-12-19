# Handy-Deck

Ein Geräte-Plugin für [OpenDeck](https://github.com/nekename/OpenDeck), das jedes Handy mit Browser zu einem Stream Deck macht – mit frei wählbarer Tastenanzahl, ohne App, Konto oder Abo.

Alle Plugins, die in OpenDeck laufen (auch viele originale Elgato-Stream-Deck-Plugins), funktionieren auf dem Handy-Deck ganz normal.

## Funktionen

- Virtuelles Stream Deck mit bis zu 16 × 16 Tasten (Standard: 4 × 6)
- Größe direkt in OpenDeck umstellen (Plugins → Zahnrad bei Handy-Deck), live ohne Neustart
- Mehrere Seiten wie beim Stream Deck: Pfeile und Seitenpunkte auf dem Handy, Aktionen „Nächste Seite“/„Vorherige Seite“ für beliebige Tasten; jedes Handy blättert für sich
- Jede Größe hat ihre eigene Tastenbelegung – beim Zurückwechseln ist sie wieder da
- Bedienung im Handy-Browser, auch als Verknüpfung auf dem Startbildschirm im Vollbild
- Verbinden per QR-Code auf der Einstellungsseite
- Zugangscode jederzeit neu erzeugen (trennt alle Handys)
- Zugangscode im Link, damit niemand sonst im WLAN Tasten drücken kann
- Aussehen einstellbar: Hintergrund als Farbe, Verlauf oder eigenes Bild (mit Abdunkeln und Unschärfe), Tastenecken, Abstände, leere Tasten als Glas/dunkel/unsichtbar, Schatten – live auf dem Handy
- Multitouch, Vibration beim Drücken, Helligkeit aus OpenDeck
- Gehaltene Tasten werden losgelassen, wenn die Verbindung abbricht
- Keine externen Abhängigkeiten, nur Node.js ≥ 22

## Installation

1. Plugin-Datei bauen:
   ```sh
   zip -r Handy-Deck.streamDeckPlugin io.github.danicooper.handydeck.sdPlugin
   ```
2. In OpenDeck: **Plugins → Aus Datei installieren** und `Handy-Deck.streamDeckPlugin` auswählen.
3. Beim ersten Start öffnet sich am PC die Einstellungsseite mit QR-Code. Mit dem Handy scannen und den Link im Browser öffnen.
4. In OpenDeck erscheint das Gerät „Handy-Deck“. Dort Aktionen auf die Tasten ziehen.

### Update

Neue Version einfach wieder über **Plugins → Aus Datei installieren** einspielen – vorher nichts löschen. OpenDeck ersetzt das Plugin, Tastenbelegung und Einstellungen bleiben erhalten.

Mit Git geht es im Terminal in einem Schritt: `scripts/handydeck-update.fish` nach `~/.config/fish/functions/` kopieren und danach einfach `handydeck-update` ausführen. Das Skript holt die neueste Version und lädt nur das Plugin neu (`--reload-plugin`) – OpenDeck läuft weiter, ungespeicherte Änderungen gehen nicht verloren. Als Taste über „Run Command“:

```sh
setsid -f fish -c 'handydeck-update; and notify-send "Handy-Deck" "Update installiert"; or notify-send "Handy-Deck" "Update fehlgeschlagen"' >/tmp/handydeck-update.log 2>&1
```

> OpenDeck speichert Tastenänderungen nur alle 30 Sekunden oder beim normalen Beenden. OpenDeck daher nie mit `flatpak kill` beenden, sonst gehen die letzten Änderungen verloren.

### Firewall

Falls eine Firewall aktiv ist, muss der Port freigegeben werden, z. B. mit ufw:

```sh
sudo ufw allow from 192.168.0.0/24 to any port 8765 proto tcp
```

## Auf dem Handy einrichten

- **Android (Chrome):** QR-Code scannen, Link öffnen, über ⋮ → „Zum Startbildschirm hinzufügen“ ablegen. Der ⛶-Knopf unten rechts schaltet in den Vollbildmodus.
- **iPhone (Safari):** QR-Code scannen, Link in Safari öffnen, über Teilen → „Zum Home-Bildschirm“ ablegen. Vom Home-Bildschirm gestartet läuft das Deck ohne Safari-Leisten; die Tasten halten Abstand zu Dynamic Island/Notch und Home-Balken.

Damit das Display an bleibt: Android in den Entwickleroptionen „Wach bleiben“ (beim Laden), iPhone unter Einstellungen → Anzeige & Helligkeit → Automatische Sperre. Die Browser-Funktion dafür ist im Heimnetz ohne HTTPS nicht verfügbar. Vibration beim Tippen gibt es nur auf Android, Safari unterstützt sie nicht.

### Android-App (optional)

Statt im Browser läuft das Deck auch als kleine App (`android/`, ca. 50 KB). Vorteile: echtes Vollbild, Bildschirm bleibt an, Vibration beim Tippen.

1. `Handy-Deck.apk` auf das Handy laden und installieren (Installation aus unbekannten Quellen erlauben).
2. App öffnen, auf **QR-Code scannen** tippen und den QR-Code aus den Plugin-Einstellungen scannen (eingebauter Scanner, beide QR-Codes funktionieren). Alternativ in den Plugin-Einstellungen auf **Android-App** umschalten und mit der normalen Kamera scannen, oder den Link einfügen.
3. Zurück-Taste in der App: Neu laden, mit anderem PC verbinden, beenden.

Fertige Dateien (Plugin + APK) gibt es unter **Releases**. Sie werden von der GitHub Action `release.yml` gebaut, sobald ein Tag `v…` gepusht wird (`git tag v1.3.0 && git push origin v1.3.0`). Einmalig nötig: Repo-Secret `ANDROID_KEYSTORE_B64` mit dem Signierschlüssel (`gh secret set ANDROID_KEYSTORE_B64 < <(base64 -w0 ~/.config/handy-deck/android-signing.jks)`).

Selbst bauen (ohne Gradle): `android/build.sh`. Benötigt Android-SDK-Plattform 23, `aapt`, `dx`, `zipalign`, `apksigner`. Der Signierschlüssel liegt außerhalb des Repos (`~/.config/handy-deck/android-signing.jks`); für Updates immer denselben verwenden.

## Altes Navi als Display (optional, Linux)

Ein altes Navi mit Windows CE (getestet: Medion GoPal P4440) lässt sich per USB als zusätzliches Handy-Deck nutzen – gleiche Tasten, gleiches Aussehen, Strom und Daten über ein Kabel. Anleitung, Bau der Navi-App und Protokoll: [`navi/README.md`](navi/README.md).

## Einstellungen

In OpenDeck unter **Plugins** auf das Zahnrad bei Handy-Deck klicken. Es öffnet sich die Einstellungsseite (`http://localhost:8765/settings`, nur am PC erreichbar) mit:

- Größe: Vorlagen (2×3, 3×5, 4×6, 4×8, 5×8, 8×8) oder eigene Zeilen/Spalten, dazu die Anzahl der Seiten (bis 10, höchstens 256 Tasten insgesamt)
- Gerätename in OpenDeck
- Aussehen auf dem Handy mit Live-Vorschau (Hintergrundbild wird beim Hochladen automatisch verkleinert)
- QR-Code zum Verbinden und Anzeige der verbundenen Handys
- Neuen Zugangscode erzeugen

Die Einstellungen (und ein eventuelles Hintergrundbild `background.jpg`) werden außerhalb des Plugin-Ordners gespeichert, damit sie Updates überstehen:

- Linux: `~/.config/handy-deck/config.json`
- Windows: `%APPDATA%\handy-deck\config.json`
- macOS: `~/Library/Application Support/handy-deck/config.json`

Änderungen direkt in der Datei werden nach einem Neustart von OpenDeck übernommen. Die `config.json` im Plugin-Ordner enthält nur die Standardwerte für die erste Einrichtung.

| Feld      | Bedeutung                                       | Standard   |
|-----------|-------------------------------------------------|------------|
| `name`    | Gerätename in OpenDeck                          | Handy-Deck |
| `rows`    | Zeilen (1–16)                                   | 4          |
| `columns` | Spalten (1–16)                                  | 6          |
| `port`    | Port des Webservers im Heimnetz                 | 8765       |
| `token`   | Zugangscode im Link (wird automatisch erzeugt)  | –          |


## Aufbau

| Datei            | Inhalt                                                                 |
|------------------|------------------------------------------------------------------------|
| `plugin.js`      | Verbindung zu OpenDeck, Webserver, WebSocket-Server, Einstellungs-API  |
| `web/index.html` | Oberfläche auf dem Handy                                               |
| `web/settings.html` | Einstellungsseite am PC                                             |
| `web/look.css`, `web/look.js` | Gemeinsame Darstellung für Handy und Vorschau             |
| `manifest.json`  | Plugin-Beschreibung für OpenDeck (Gerätenamensraum `hd`)               |
| `navi.js`        | Altes Navi als USB-Display (siehe `navi/README.md`)                    |
| `lib/navi-render.js`, `lib/png.js` | Oberfläche fürs Navi zeichnen, PNG lesen/schreiben   |
| `lib/qrcode.js`  | QR-Code-Erzeugung                                                      |

## Seiten

Mit mehr als einer Seite wird das Gerät in OpenDeck entsprechend höher: Bei 4×6 mit 3 Seiten sind Zeilen 1–4 Seite 1, Zeilen 5–8 Seite 2 und Zeilen 9–12 Seite 3. Seiten hinzufügen lässt bestehende Belegungen unverändert; beim Entfernen gehen die Belegungen der weggefallenen Seiten verloren.

Auf dem Handy blätterst du mit den Pfeilen links/rechts (am Ende geht es wieder von vorn los). Alternativ lassen sich unter *Aussehen → Seitenwechsel* **Seitenzahlen** einstellen: Alle Seitennummern stehen am Rand (links die erste, rechts die zweite Hälfte), die aktuelle ist hervorgehoben, Antippen springt direkt zur Seite. Unter **Seiten** in den Einstellungen bekommt jede Seite ein Icon (Emoji aus der Auswahl, eigenes Emoji oder eigenes Bild, wird auf 128 px verkleinert) und einen Namen. Im Modus „Seitenzahlen“ steht dann das Icon mit kleiner Seitennummer am Rand; der Name wird beim Wechseln kurz oben eingeblendet. Icons liegen unter `~/.config/handy-deck/page-icons/`.

Die Aktionen **Nächste Seite** und **Vorherige Seite** (Kategorie „Handy-Deck“) lassen sich wie beim Stream Deck auf Tasten legen – gedrückt blättert nur das Handy, auf dem sie gedrückt wurden.

## Sicherheit

- Die Handy-Oberfläche braucht den Zugangscode im Link.
- Die Einstellungsseite ist nur vom PC selbst erreichbar (Loopback-Adresse und Host-Prüfung gegen DNS-Rebinding) und schützt Änderungen mit einem Sitzungsschlüssel gegen fremde Webseiten im Browser.

## Drittsoftware

- `android/src/com/google/zxing/` – QR-Erkennung aus [ZXing](https://github.com/zxing/zxing) (nur Lesen), Apache-Lizenz 2.0, siehe `LICENSE-zxing.txt`.
- `io.github.danicooper.handydeck.sdPlugin/lib/qrcode.js` – QR Code Generator for JavaScript, © 2009 Kazuhiko Arase, MIT-Lizenz.
