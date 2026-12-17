# Handy-Deck – OpenDeck-Plugin

Macht jedes Handy mit Browser zu einem Stream Deck mit frei wählbarer Tastenanzahl.
Alle Elgato-/OpenAction-Plugins in OpenDeck funktionieren darauf ganz normal.

## Einstellungen (config.json)

| Feld      | Bedeutung                                  | Standard   |
|-----------|--------------------------------------------|------------|
| `name`    | Gerätename in OpenDeck                     | Handy-Deck |
| `rows`    | Zeilen (1–16)                              | 4          |
| `columns` | Spalten (1–16)                             | 6          |
| `port`    | Port des Webservers im Heimnetz            | 8765       |
| `token`   | Zugangscode im Link (wird automatisch erzeugt) | –      |

Nach einer Änderung OpenDeck neu starten.

Ordner bei der Flatpak-Version:
`~/.var/app/me.amankhanna.opendeck/config/opendeck/plugins/io.github.danicooper.handydeck.sdPlugin/`

## Handy verbinden

Beim ersten Start öffnet sich am PC automatisch eine Seite mit QR-Code.
Später jederzeit wieder erreichbar unter: http://localhost:8765/qr
(Diese Seite ist nur am PC selbst abrufbar.)

Der Link steht außerdem samt QR-Code im Plugin-Log:
`~/.var/app/me.amankhanna.opendeck/data/opendeck/logs/plugins/io.github.danicooper.handydeck.sdPlugin.log`

Format: `http://<IP-des-PCs>:8765/?t=<token>`

## Drittsoftware

`lib/qrcode.js` – QR Code Generator for JavaScript, © 2009 Kazuhiko Arase, MIT-Lizenz.
