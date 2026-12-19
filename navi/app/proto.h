/*
 * Navi-Deck – Übertragungsprotokoll zwischen Navi und PC (ohne Windows-Abhängigkeiten,
 * damit es auch unter Linux getestet werden kann).
 *
 * Rahmen:  A5 5A | Typ (1) | Folgenummer (1) | Länge (2, LE) | Nutzdaten | CRC16 (2, LE)
 * Die CRC (CCITT, Start 0xFFFF) läuft über Typ, Folgenummer, Länge und Nutzdaten.
 * Jeder gültige Rahmen außer ACK wird mit ACK(Folgenummer) bestätigt und vom Sender
 * so lange wiederholt, bis die Bestätigung kommt.
 */
#ifndef NAVI_PROTO_H
#define NAVI_PROTO_H

#include <stddef.h>
#include <stdint.h>

#define PROTO_VERSION 1
#define PROTO_SYNC0 0xA5
#define PROTO_SYNC1 0x5A
#define PROTO_HEADER 6
#define PROTO_MAX_PAYLOAD 16384 /* größter BLIT: 9 + 480 * 16 * 2 = 15369 */

/* Navi -> PC */
#define MSG_HELLO 0x10 /* u8 Version, u16 Breite, u16 Höhe */
#define MSG_TOUCH 0x11 /* u8 Art (0 = runter, 2 = hoch), u16 x, u16 y */
#define MSG_ACK 0x12   /* u8 bestätigte Folgenummer (in beide Richtungen) */

/* PC -> Navi */
#define MSG_START 0x20 /* Sitzung beginnt: Navi vergisst alte Folgenummern */
#define MSG_BLIT 0x21  /* u16 x, u16 y, u16 b, u16 h, u8 Kodierung, Pixel */
#define MSG_PING 0x22  /* hält die Verbindung wach */

#define ENC_RAW 0
#define ENC_RLE 1

#define TOUCH_DOWN 0
#define TOUCH_UP 2

uint16_t proto_crc16(const uint8_t *data, size_t len);

/* Baut einen Rahmen in out (Platz: PROTO_HEADER + len + 2). Gibt die Länge zurück. */
size_t proto_build(uint8_t *out, uint8_t type, uint8_t seq, const uint8_t *payload, uint16_t len);

typedef struct {
    uint8_t buf[PROTO_HEADER + PROTO_MAX_PAYLOAD + 2];
    size_t have;
    size_t consumed; /* Länge des zuletzt gelieferten Rahmens, wird beim nächsten Byte entfernt */
} proto_parser;

typedef struct {
    uint8_t type;
    uint8_t seq;
    uint16_t len;
    const uint8_t *payload;
} proto_frame;

void proto_parser_init(proto_parser *p);

/*
 * Bei einer Pause im Datenstrom aufrufen: Ein angefangener Rahmen kann dann nicht mehr
 * vollständig werden (der PC wartet nach jedem Rahmen auf die Bestätigung). Er wird
 * verworfen und im Gelesenen nach dem nächsten Rahmen gesucht. Gibt 1 zurück, solange
 * dabei gültige Rahmen gefunden werden – also in einer Schleife aufrufen.
 */
int proto_idle(proto_parser *p, proto_frame *f);

/*
 * Füttert ein Byte. Gibt 1 zurück, wenn ein vollständiger, gültiger Rahmen in *f liegt
 * (gültig bis zum nächsten Aufruf). Nach fehlerhaften Bytes sucht der Parser im schon
 * Gelesenen den nächsten Rahmenanfang, damit keine folgenden Rahmen verloren gehen.
 */
int proto_feed(proto_parser *p, uint8_t byte, proto_frame *f);

/*
 * Entpackt RLE-Pixel (16 Bit, LE) in dst (count Pixel).
 * Steuerbyte c: Bit 7 gesetzt = (c & 0x7F) + 1 Wiederholungen des folgenden Pixels,
 * sonst c + 1 einzelne Pixel. Gibt die Anzahl geschriebener Pixel zurück.
 */
size_t proto_rle_decode(const uint8_t *src, size_t srclen, uint16_t *dst, size_t count);

/*
 * Wendet einen BLIT-Rahmen auf einen 16-Bit-Bildspeicher an.
 * stride: Pixel pro Zeile im Speicher, bottom_up: 1 = Zeile 0 liegt unten (Windows-DIB).
 * Gibt 1 zurück und setzt den Bereich (*x, *y, *w, *h), wenn der Rahmen gültig war.
 */
int proto_apply_blit(const uint8_t *payload, uint16_t len, uint16_t *fb, int fbw, int fbh, int stride,
                     int bottom_up, int *x, int *y, int *w, int *h);

static inline uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static inline void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }

#endif
