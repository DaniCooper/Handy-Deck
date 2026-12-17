# Handy-Deck – OpenDeck-Plugin

Macht jedes Handy mit Browser zu einem Stream Deck mit frei wählbarer Tastenanzahl.

## Einstellungen

In OpenDeck: **Plugins** → Zahnrad bei Handy-Deck. Dort Größe, Name, QR-Code und Zugangscode.
Direkt erreichbar am PC unter http://localhost:8765/settings

Jede Größe hat in OpenDeck ihre eigene Tastenbelegung.

Gespeichert wird unter `~/.config/handy-deck/config.json` (Windows: `%APPDATA%\handy-deck`), damit Updates die Einstellungen nicht überschreiben. Der Port (Standard 8765) lässt sich nur dort ändern, danach OpenDeck neu starten.

## Update

Neue Version über **Plugins → Aus Datei installieren** einspielen, ohne vorher zu löschen.

## Drittsoftware

`lib/qrcode.js` – QR Code Generator for JavaScript, © 2009 Kazuhiko Arase, MIT-Lizenz.
