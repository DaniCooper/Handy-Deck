# Handy-Deck

Ein Geräte-Plugin für [OpenDeck](https://github.com/nekename/OpenDeck), das jedes Handy mit Browser zu einem Stream Deck macht – mit frei wählbarer Tastenanzahl, ohne App, Konto oder Abo.

Alle Plugins, die in OpenDeck laufen (auch viele originale Elgato-Stream-Deck-Plugins), funktionieren auf dem Handy-Deck ganz normal.

## Funktionen

- Virtuelles Stream Deck mit bis zu 16 × 16 Tasten (Standard: 4 × 6)
- Bedienung im Handy-Browser, auch als Verknüpfung auf dem Startbildschirm im Vollbild
- Verbinden per QR-Code (`http://localhost:8765/qr` am PC)
- Zugangscode im Link, damit niemand sonst im WLAN Tasten drücken kann
- Multitouch, Vibration beim Drücken, Helligkeit aus OpenDeck
- Gehaltene Tasten werden losgelassen, wenn die Verbindung abbricht
- Keine externen Abhängigkeiten, nur Node.js ≥ 22

## Installation

1. Plugin-Datei bauen:
   ```sh
   zip -r Handy-Deck.streamDeckPlugin io.github.danicooper.handydeck.sdPlugin
   ```
2. In OpenDeck: **Plugins → Aus Datei installieren** und `Handy-Deck.streamDeckPlugin` auswählen.
3. Beim ersten Start öffnet sich am PC eine Seite mit QR-Code. Mit dem Handy scannen und den Link im Browser öffnen.
4. In OpenDeck erscheint das Gerät „Handy-Deck“. Dort Aktionen auf die Tasten ziehen.

Falls eine Firewall aktiv ist, muss der Port freigegeben werden, z. B. mit ufw:

```sh
sudo ufw allow from 192.168.0.0/24 to any port 8765 proto tcp
```

## Einstellungen

In `config.json` im Plugin-Ordner (danach OpenDeck neu starten):

| Feld      | Bedeutung                                       | Standard   |
|-----------|-------------------------------------------------|------------|
| `name`    | Gerätename in OpenDeck                          | Handy-Deck |
| `rows`    | Zeilen (1–16)                                   | 4          |
| `columns` | Spalten (1–16)                                  | 6          |
| `port`    | Port des Webservers im Heimnetz                 | 8765       |
| `token`   | Zugangscode im Link (wird automatisch erzeugt)  | –          |

Plugin-Ordner bei der Flatpak-Version von OpenDeck:
`~/.var/app/me.amankhanna.opendeck/config/opendeck/plugins/io.github.danicooper.handydeck.sdPlugin/`

## Aufbau

| Datei            | Inhalt                                                                 |
|------------------|------------------------------------------------------------------------|
| `plugin.js`      | Verbindung zu OpenDeck, Webserver, WebSocket-Server, QR-Seite          |
| `web/index.html` | Oberfläche auf dem Handy                                               |
| `manifest.json`  | Plugin-Beschreibung für OpenDeck (Gerätenamensraum `hd`)               |
| `lib/qrcode.js`  | QR-Code-Erzeugung                                                      |

## Drittsoftware

`lib/qrcode.js` – QR Code Generator for JavaScript, © 2009 Kazuhiko Arase, MIT-Lizenz.
