#include "proto.h"
#include <string.h>

uint16_t proto_crc16(const uint8_t *data, size_t len)
{
    uint16_t crc = 0xFFFF;
    size_t i;
    int b;
    for (i = 0; i < len; i++) {
        crc ^= (uint16_t)(data[i] << 8);
        for (b = 0; b < 8; b++) crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
    }
    return crc;
}

size_t proto_build(uint8_t *out, uint8_t type, uint8_t seq, const uint8_t *payload, uint16_t len)
{
    uint16_t crc;
    out[0] = PROTO_SYNC0;
    out[1] = PROTO_SYNC1;
    out[2] = type;
    out[3] = seq;
    wr16(out + 4, len);
    if (len) memcpy(out + PROTO_HEADER, payload, len);
    crc = proto_crc16(out + 2, (size_t)4 + len);
    wr16(out + PROTO_HEADER + len, crc);
    return (size_t)PROTO_HEADER + len + 2;
}

void proto_parser_init(proto_parser *p) { p->have = 0; p->consumed = 0; }

/* Verwirft das erste Byte und sucht im bereits Gelesenen den nächsten möglichen Rahmenanfang.
   So geht nach einem kaputten Byte kein folgender Rahmen verloren. */
static void resync(proto_parser *p)
{
    size_t j;
    for (j = 1; j < p->have; j++)
        if (p->buf[j] == PROTO_SYNC0 && (j + 1 == p->have || p->buf[j + 1] == PROTO_SYNC1)) break;
    memmove(p->buf, p->buf + j, p->have - j);
    p->have -= j;
}

/* Prüft, ob vorne im Puffer ein vollständiger Rahmen liegt: 1 = gültig, 0 = noch unvollständig,
   -1 = ungültig (dann wird neu synchronisiert). */
static int check(proto_parser *p, proto_frame *f)
{
    uint16_t len;
    size_t total;
    if (p->have < 2) return 0;
    if (p->buf[0] != PROTO_SYNC0 || p->buf[1] != PROTO_SYNC1) return -1;
    if (p->have < PROTO_HEADER) return 0;
    len = rd16(p->buf + 4);
    if (len > PROTO_MAX_PAYLOAD) return -1;
    total = (size_t)PROTO_HEADER + len + 2;
    if (p->have < total) return 0;
    if (proto_crc16(p->buf + 2, (size_t)4 + len) != rd16(p->buf + PROTO_HEADER + len)) return -1;
    f->type = p->buf[2];
    f->seq = p->buf[3];
    f->len = len;
    f->payload = p->buf + PROTO_HEADER;
    return 1;
}

int proto_idle(proto_parser *p, proto_frame *f)
{
    int r;
    if (p->consumed) {
        memmove(p->buf, p->buf + p->consumed, p->have - p->consumed);
        p->have -= p->consumed;
        p->consumed = 0;
    }
    while (p->have) {
        r = check(p, f);
        if (r == 1) {
            p->consumed = (size_t)PROTO_HEADER + f->len + 2;
            return 1;
        }
        resync(p); /* unvollständig oder ungültig: vorderes Byte verwerfen, weitersuchen */
    }
    return 0;
}

int proto_feed(proto_parser *p, uint8_t byte, proto_frame *f)
{
    int r;
    if (p->consumed) {
        /* zuletzt gelieferten Rahmen entfernen, Rest (nach Neusynchronisieren möglich) behalten */
        memmove(p->buf, p->buf + p->consumed, p->have - p->consumed);
        p->have -= p->consumed;
        p->consumed = 0;
    }
    if (p->have == 0 && byte != PROTO_SYNC0) return 0;
    if (p->have >= sizeof(p->buf)) resync(p);
    p->buf[p->have++] = byte;
    for (;;) {
        r = check(p, f);
        if (r == 0) return 0;
        if (r < 0) {
            resync(p);
            if (p->have == 0) return 0;
            continue;
        }
        /* gültig: Rahmen bleibt bis zum nächsten Aufruf vorne im Puffer liegen */
        p->consumed = (size_t)PROTO_HEADER + f->len + 2;
        return 1;
    }
}

size_t proto_rle_decode(const uint8_t *src, size_t srclen, uint16_t *dst, size_t count)
{
    size_t si = 0, di = 0;
    while (si < srclen && di < count) {
        uint8_t c = src[si++];
        if (c & 0x80) {
            size_t n = (size_t)(c & 0x7F) + 1;
            uint16_t px;
            if (si + 2 > srclen) break;
            px = rd16(src + si);
            si += 2;
            while (n-- && di < count) dst[di++] = px;
        } else {
            size_t n = (size_t)c + 1;
            while (n-- && di < count && si + 2 <= srclen) {
                dst[di++] = rd16(src + si);
                si += 2;
            }
        }
    }
    return di;
}

int proto_apply_blit(const uint8_t *p, uint16_t len, uint16_t *fb, int fbw, int fbh, int stride,
                     int bottom_up, int *ox, int *oy, int *ow, int *oh)
{
    int x, y, w, h, enc, row, i;
    const uint8_t *data;
    size_t dlen, si = 0;
    uint16_t px = 0;
    int run = 0, lit = 0;

    if (len < 9) return 0;
    x = rd16(p);
    y = rd16(p + 2);
    w = rd16(p + 4);
    h = rd16(p + 6);
    enc = p[8];
    data = p + 9;
    dlen = (size_t)len - 9;
    if (w <= 0 || h <= 0 || x + w > fbw || y + h > fbh) return 0;
    if (enc == 0 && dlen < (size_t)w * h * 2) return 0;
    if (enc != 0 && enc != 1) return 0;

    for (row = 0; row < h; row++) {
        uint16_t *dst = fb + (size_t)(bottom_up ? (fbh - 1 - (y + row)) : (y + row)) * stride + x;
        for (i = 0; i < w; i++) {
            if (enc == 0) {
                dst[i] = rd16(data + ((size_t)row * w + i) * 2);
                continue;
            }
            if (!run && !lit) {
                uint8_t c;
                if (si >= dlen) return 1;
                c = data[si++];
                if (c & 0x80) {
                    if (si + 2 > dlen) return 1;
                    run = (c & 0x7F) + 1;
                    px = rd16(data + si);
                    si += 2;
                } else {
                    lit = c + 1;
                }
            }
            if (run) {
                dst[i] = px;
                run--;
            } else {
                if (si + 2 > dlen) return 1;
                dst[i] = rd16(data + si);
                si += 2;
                lit--;
            }
        }
    }
    *ox = x; *oy = y; *ow = w; *oh = h;
    return 1;
}
