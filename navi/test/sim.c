/*
 * Navi-Simulator für Linux: spricht über ein Pseudo-Terminal dasselbe Protokoll wie
 * die Navi-App (nutzt dieselbe proto.c) und schreibt den Bildspeicher in eine Datei.
 *
 *   sim <pty> <ausgabe.raw> <sekunden> <verlust%> [x,y,down_ms,up_ms ...]
 *
 * verlust%: so viele empfangene Rahmen und eigene Bestätigungen gehen absichtlich verloren
 * (prüft Wiederholungen und das Erkennen doppelter Rahmen).
 */
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#include "../app/proto.h"

#define W 480
#define H 272

static uint16_t fb[W * H];
static int fd;

static long now_ms(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000L + t.tv_nsec / 1000000L;
}

static void send_frame(uint8_t type, uint8_t seq, const uint8_t *p, uint16_t len)
{
    uint8_t out[PROTO_HEADER + 16 + 2];
    size_t n = proto_build(out, type, seq, p, len);
    if (write(fd, out, n) < 0) perror("write");
}

int main(int argc, char **argv)
{
    static proto_parser parser;
    proto_frame f;
    uint8_t buf[4096];
    int linked = 0, haveSeq = 0, blits = 0, dups = 0, starts = 0;
    uint8_t lastSeq = 0;
    long start, lastHello = 0, linkedAt = 0, lastRx = 0;
    int lost = 0;
    double loss;
    long rate;
    int touchCount, ti = 0, touchPhase = 0;
    uint8_t txSeq = 10;
    int txWaiting = 0;
    long txSentAt = 0;
    uint8_t txPayload[5];
    struct termios tio;

    if (argc < 5) { fprintf(stderr, "Aufruf: sim pty out.raw sekunden verlust%% [x,y,down,up ...]\n"); return 2; }
    fd = open(argv[1], O_RDWR | O_NOCTTY);
    if (fd < 0) { perror("open"); return 1; }
    tcgetattr(fd, &tio);
    cfmakeraw(&tio);
    tio.c_cc[VMIN] = 0;
    tio.c_cc[VTIME] = 1;
    tcsetattr(fd, TCSANOW, &tio);
    loss = atof(argv[4]) / 100.0;
    rate = getenv("SIM_RATE") ? atol(getenv("SIM_RATE")) : 0; /* Bytes pro Sekunde, 0 = unbegrenzt */
    touchCount = argc - 5;
    srand(1234);
    proto_parser_init(&parser);
    start = now_ms();

    while (now_ms() - start < atoi(argv[3]) * 1000L) {
        ssize_t got = read(fd, buf, rate ? 256 : sizeof(buf));
        if (rate && got > 0) usleep((useconds_t)(got * 1000000L / rate)); /* langsame Leitung nachbilden */
        long t = now_ms();
        int i, fromIdle = 0;
        static int idleReads = 0;
        if (got <= 0 && ++idleReads == 15) fromIdle = 1; /* VTIME 100 ms: 15 leere Lesungen = 1,5 s Pause (wie die App) */
        if (got > 0) idleReads = 0;
        for (i = 0; i < got || fromIdle; i++) {
            if (fromIdle) {
                if (!proto_idle(&parser, &f)) break;
            } else if (!proto_feed(&parser, buf[i], &f)) continue;
            if (loss > 0 && (double)rand() / RAND_MAX < loss) { lost++; continue; } /* Rahmen verloren */
            lastRx = t;
            if (f.type == MSG_ACK) {
                if (txWaiting && f.len && f.payload[0] == txSeq) txWaiting = 0;
                continue;
            }
            if (loss > 0 && (double)rand() / RAND_MAX < loss) lost++; /* Bestätigung verloren */
            else send_frame(MSG_ACK, 0, &f.seq, 1);
            if (f.type == MSG_START) {
                haveSeq = 1; lastSeq = f.seq; linked = 1; linkedAt = t; starts++;
                continue;
            }
            if (!linked) continue;
            if (haveSeq && f.seq == lastSeq) { dups++; continue; }
            haveSeq = 1; lastSeq = f.seq;
            if (f.type == MSG_BLIT) {
                int x, y, w, h;
                if (proto_apply_blit(f.payload, f.len, fb, W, H, W, 0, &x, &y, &w, &h)) blits++;
            }
        }
        if (linked && t - lastRx > 8000) { linked = 0; haveSeq = 0; txWaiting = 0; } /* wie die App */
        if (!linked && t - lastHello >= 2000) {
            uint8_t p[5] = {PROTO_VERSION, W & 255, W >> 8, H & 255, H >> 8};
            send_frame(MSG_HELLO, 0, p, 5);
            lastHello = t;
        }
        /* Berührungen nach Skript: x,y,runter_ms,hoch_ms (ab Verbindungsbeginn) */
        if (linked && ti < touchCount && !txWaiting) {
            int x, y, dms, ums;
            sscanf(argv[5 + ti], "%d,%d,%d,%d", &x, &y, &dms, &ums);
            if (touchPhase == 0 && t - linkedAt >= dms) {
                txPayload[0] = TOUCH_DOWN; wr16(txPayload + 1, x); wr16(txPayload + 3, y);
                txSeq++; txWaiting = 1; txSentAt = 0; touchPhase = 1;
            } else if (touchPhase == 1 && t - linkedAt >= ums) {
                txPayload[0] = TOUCH_UP; wr16(txPayload + 1, x); wr16(txPayload + 3, y);
                txSeq++; txWaiting = 1; txSentAt = 0; touchPhase = 0; ti++;
            }
        }
        if (txWaiting && t - txSentAt >= 300) {
            send_frame(MSG_TOUCH, txSeq, txPayload, 5);
            txSentAt = t;
        }
    }
    {
        FILE *o = fopen(argv[2], "wb");
        fwrite(fb, 2, W * H, o);
        fclose(o);
    }
    printf("starts=%d blits=%d duplikate=%d verloren=%d\n", starts, blits, dups, lost);
    return 0;
}
