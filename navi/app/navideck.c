/*
 * Navi-Deck – macht ein altes Windows-CE-Navi (getestet: Medion GoPal P4440) zum
 * USB-Touch-Display für das Handy-Deck-Plugin in OpenDeck.
 *
 * Das Navi ist bewusst „dumm“: Es zeigt nur Bildbereiche an, die der PC schickt,
 * und meldet Berührungen. Aufbau, Aussehen und Logik liegen im Plugin am PC.
 *
 * Verbindung: USB-Seriell (ActiveSync-Modus des Navis), am PC /dev/ttyUSB0.
 * Wird als MENU.EXE ins Hauptverzeichnis des internen Speichers gelegt; das
 * Original heißt dann MENU_ORIG.EXE. 5 Sekunden in die linke obere Ecke drücken
 * startet das Original-Menü wieder.
 *
 * Nutzt nur coredll und schreibt im Betrieb nichts in den Speicher, damit hartes
 * Abschalten (PC aus = Strom weg) nichts beschädigen kann.
 */

#include <windows.h>
#include <string.h>
#include <wchar.h>
#include "proto.h"

#define WM_APP_DIRTY (WM_APP + 1)
#define WM_APP_STATE (WM_APP + 2)
#define TIMER_UI 1
#define LINK_TIMEOUT_MS 8000
#define HELLO_EVERY_MS 2000
#define RESEND_MS 300
#define IDLE_MS 1500
#define CORNER 48
#define CORNER_HOLD_MS 5000
#define TXQ 32

/* ---------- Zustand ---------- */

static HWND g_hwnd;
static int g_w, g_h;
static WCHAR g_dir[MAX_PATH];
static WCHAR g_com[16];

static HDC g_memDC;
static HBITMAP g_dib;
static uint8_t *g_pixels; /* 16 Bit RGB565, von unten nach oben */
static int g_stride;
static CRITICAL_SECTION g_fbLock;

static HANDLE g_port = INVALID_HANDLE_VALUE;
static CRITICAL_SECTION g_txLock;

static volatile LONG g_linked = 0;       /* PC hat START geschickt und meldet sich */
static volatile DWORD g_lastRx = 0;      /* Zeitpunkt des letzten gültigen Rahmens */
static volatile DWORD g_rxBytes = 0, g_rxFrames = 0; /* Anzeige auf dem Warte-Bildschirm */
static DWORD g_baud = 0;                  /* tatsächlich eingestellte Geschwindigkeit */
#define RXLOG 24
static uint8_t g_rxLog[RXLOG];             /* die zuletzt empfangenen Bytes, zur Fehlersuche */
static int g_rxLogPos = 0;

/* Sendewarteschlange: Rahmen, die eine Bestätigung brauchen */
typedef struct {
    uint8_t type;
    uint8_t len;
    uint8_t payload[8];
} txitem;
static txitem g_txq[TXQ];
static int g_txHead = 0, g_txCount = 0;
static uint8_t g_txSeq = 1;
static int g_txWaiting = 0;              /* Kopf der Schlange gesendet, wartet auf ACK */
static uint8_t g_txWaitSeq = 0;
static DWORD g_txSentAt = 0;

/* Eckentaste für den Weg zurück zum Original-Menü */
static DWORD g_cornerSince = 0;

/* ---------- Bildspeicher ---------- */

static int createFramebuffer(void)
{
    struct {
        BITMAPINFOHEADER h;
        DWORD masks[3];
    } bi;
    HDC screen;

    ZeroMemory(&bi, sizeof(bi));
    bi.h.biSize = sizeof(BITMAPINFOHEADER);
    bi.h.biWidth = g_w;
    bi.h.biHeight = g_h; /* positiv = von unten nach oben, überall unterstützt */
    bi.h.biPlanes = 1;
    bi.h.biBitCount = 16;
    bi.h.biCompression = BI_BITFIELDS;
    bi.masks[0] = 0xF800;
    bi.masks[1] = 0x07E0;
    bi.masks[2] = 0x001F;

    screen = GetDC(NULL);
    g_dib = CreateDIBSection(screen, (BITMAPINFO *)&bi, DIB_RGB_COLORS, (void **)&g_pixels, NULL, 0);
    g_memDC = CreateCompatibleDC(screen);
    ReleaseDC(NULL, screen);
    if (!g_dib || !g_memDC || !g_pixels) return 0;
    SelectObject(g_memDC, g_dib);
    g_stride = ((g_w * 2) + 3) & ~3;
    return 1;
}

/* Warte-Bildschirm, solange kein PC verbunden ist */
static void drawWaitScreen(const WCHAR *line2)
{
    RECT r;
    HBRUSH b;
    EnterCriticalSection(&g_fbLock);
    SetRect(&r, 0, 0, g_w, g_h);
    b = CreateSolidBrush(RGB(11, 11, 15));
    FillRect(g_memDC, &r, b);
    DeleteObject(b);
    SetBkMode(g_memDC, TRANSPARENT);
    SetTextColor(g_memDC, RGB(230, 230, 230));
    SetRect(&r, 0, g_h / 2 - 30, g_w, g_h / 2);
    DrawTextW(g_memDC, L"Navi-Deck", -1, &r, DT_CENTER | DT_SINGLELINE | DT_VCENTER);
    SetTextColor(g_memDC, RGB(150, 155, 170));
    SetRect(&r, 0, g_h / 2, g_w, g_h / 2 + 30);
    DrawTextW(g_memDC, line2, -1, &r, DT_CENTER | DT_SINGLELINE | DT_VCENTER);
    {
        /* Hilft bei der Fehlersuche: kommen Daten an, aber keine gültigen Rahmen? */
        WCHAR info[96];
        wsprintfW(info, L"Vom PC: %u Bytes, %u Rahmen, %u Baud", (unsigned)g_rxBytes, (unsigned)g_rxFrames, (unsigned)g_baud);
        WCHAR hex[RXLOG * 3 + 1];
        static const WCHAR digits[] = L"0123456789ABCDEF";
        int k, n = g_rxBytes < RXLOG ? (int)g_rxBytes : RXLOG;
        for (k = 0; k < n; k++) {
            uint8_t b = g_rxLog[(g_rxLogPos - n + k + RXLOG) % RXLOG];
            hex[k * 3] = digits[b >> 4];
            hex[k * 3 + 1] = digits[b & 15];
            hex[k * 3 + 2] = L' ';
        }
        hex[n * 3] = 0;
        SetTextColor(g_memDC, RGB(90, 95, 110));
        SetRect(&r, 0, g_h - 56, g_w, g_h - 32);
        DrawTextW(g_memDC, info, -1, &r, DT_CENTER | DT_SINGLELINE | DT_VCENTER);
        SetRect(&r, 0, g_h - 30, g_w, g_h - 6);
        DrawTextW(g_memDC, hex, -1, &r, DT_CENTER | DT_SINGLELINE | DT_VCENTER);
    }
    LeaveCriticalSection(&g_fbLock);
    InvalidateRect(g_hwnd, NULL, FALSE);
}

/* ---------- Senden ---------- */

static void portWrite(const uint8_t *data, size_t len)
{
    DWORD written;
    EnterCriticalSection(&g_txLock);
    if (g_port != INVALID_HANDLE_VALUE) {
        if (!WriteFile(g_port, data, (DWORD)len, &written, NULL)) {
            CloseHandle(g_port);
            g_port = INVALID_HANDLE_VALUE;
        }
    }
    LeaveCriticalSection(&g_txLock);
}

static void sendAck(uint8_t seq)
{
    uint8_t frame[PROTO_HEADER + 1 + 2];
    size_t n = proto_build(frame, MSG_ACK, 0, &seq, 1);
    portWrite(frame, n);
}

/* Legt einen Rahmen in die Warteschlange (aus jedem Thread aufrufbar). */
static void enqueue(uint8_t type, const uint8_t *payload, uint8_t len)
{
    EnterCriticalSection(&g_txLock);
    if (g_txCount < TXQ) {
        txitem *t = &g_txq[(g_txHead + g_txCount) % TXQ];
        t->type = type;
        t->len = len;
        memcpy(t->payload, payload, len);
        g_txCount++;
    }
    LeaveCriticalSection(&g_txLock);
}

/* Schickt den Kopf der Warteschlange (erneut), wenn er fällig ist. */
static void pumpTx(void)
{
    uint8_t frame[PROTO_HEADER + 8 + 2];
    size_t n = 0;
    DWORD now = GetTickCount();

    EnterCriticalSection(&g_txLock);
    if (g_txCount && (!g_txWaiting || now - g_txSentAt >= RESEND_MS)) {
        txitem *t = &g_txq[g_txHead];
        if (!g_txWaiting) {
            g_txWaitSeq = g_txSeq++;
            if (g_txSeq == 0) g_txSeq = 1;
        }
        n = proto_build(frame, t->type, g_txWaitSeq, t->payload, t->len);
        g_txWaiting = 1;
        g_txSentAt = now;
    }
    LeaveCriticalSection(&g_txLock);
    if (n) portWrite(frame, n);
}

static void onAck(uint8_t seq)
{
    EnterCriticalSection(&g_txLock);
    if (g_txWaiting && seq == g_txWaitSeq) {
        g_txWaiting = 0;
        g_txHead = (g_txHead + 1) % TXQ;
        g_txCount--;
    }
    LeaveCriticalSection(&g_txLock);
}

static void dropPendingTouches(void)
{
    EnterCriticalSection(&g_txLock);
    g_txCount = 0;
    g_txWaiting = 0;
    LeaveCriticalSection(&g_txLock);
}

static void sendHello(void)
{
    uint8_t p[5];
    uint8_t frame[PROTO_HEADER + 5 + 2];
    size_t n;
    p[0] = PROTO_VERSION;
    wr16(p + 1, (uint16_t)g_w);
    wr16(p + 3, (uint16_t)g_h);
    /* HELLO geht ohne Warteschlange raus und wird regelmäßig wiederholt, bis der PC startet */
    n = proto_build(frame, MSG_HELLO, 0, p, 5);
    portWrite(frame, n);
}

/* ---------- Empfangen ---------- */

static void handleBlit(const uint8_t *p, uint16_t len)
{
    int x = 0, y = 0, w = 0, h = 0, ok;
    EnterCriticalSection(&g_fbLock);
    ok = proto_apply_blit(p, len, (uint16_t *)g_pixels, g_w, g_h, g_stride / 2, 1, &x, &y, &w, &h);
    LeaveCriticalSection(&g_fbLock);
    if (ok && w > 0) PostMessageW(g_hwnd, WM_APP_DIRTY, (WPARAM)((x << 16) | y), (LPARAM)((w << 16) | h));
}

static void setLinked(int on)
{
    int changed;
    EnterCriticalSection(&g_txLock);
    changed = (g_linked != on);
    g_linked = on;
    LeaveCriticalSection(&g_txLock);
    if (changed) PostMessageW(g_hwnd, WM_APP_STATE, on, 0);
}

static void handleFrame(const proto_frame *f, int *haveSeq, uint8_t *lastSeq)
{
    g_lastRx = GetTickCount();
    if (f->type == MSG_ACK) {
        if (f->len >= 1) onAck(f->payload[0]);
        return;
    }
    sendAck(f->seq);
    if (f->type == MSG_START) {
        *haveSeq = 1;
        *lastSeq = f->seq;
        dropPendingTouches();
        setLinked(1);
        return;
    }
    if (!g_linked) return; /* erst nach START gilt die Sitzung */
    if (*haveSeq && f->seq == *lastSeq) return; /* Wiederholung, schon verarbeitet */
    *haveSeq = 1;
    *lastSeq = f->seq;
    if (f->type == MSG_BLIT) handleBlit(f->payload, f->len);
    /* MSG_PING: nur bestätigen */
}

/* Sucht den COM-Port des USB-Seriell-Treibers (beim P4440: COM9:). */
static void findPort(void)
{
    HKEY active, sub;
    WCHAR subName[32], drvKey[200], portName[32];
    DWORD i, len, type, size;

    wcscpy(g_com, L"COM9:");
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"Drivers\\Active", 0, 0, &active) != ERROR_SUCCESS) return;
    for (i = 0;; i++) {
        len = sizeof(subName) / sizeof(WCHAR);
        if (RegEnumKeyExW(active, i, subName, &len, NULL, NULL, NULL, NULL) != ERROR_SUCCESS) break;
        if (RegOpenKeyExW(active, subName, 0, 0, &sub) != ERROR_SUCCESS) continue;
        drvKey[0] = portName[0] = 0;
        size = sizeof(drvKey);
        RegQueryValueExW(sub, L"Key", NULL, &type, (BYTE *)drvKey, &size);
        size = sizeof(portName);
        RegQueryValueExW(sub, L"Name", NULL, &type, (BYTE *)portName, &size);
        RegCloseKey(sub);
        if (portName[0] == L'C' && portName[1] == L'O' && portName[2] == L'M' && wcsstr(drvKey, L"Serial_Class")) {
            wcscpy(g_com, portName);
            break;
        }
    }
    RegCloseKey(active);
}

static int openPort(void)
{
    COMMTIMEOUTS to;
    DCB dcb;
    HANDLE h = CreateFileW(g_com, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, 0, NULL);
    if (h == INVALID_HANDLE_VALUE) return 0;
    dcb.DCBlength = sizeof(dcb);
    if (GetCommState(h, &dcb)) {
        /* Der USB-Seriell-Treiber bremst womöglich auf die eingestellte Geschwindigkeit:
           so schnell wie möglich einstellen, notfalls stufenweise zurück */
        static const DWORD rates[] = {921600, 460800, 230400, 115200};
        int k;
        dcb.ByteSize = 8;
        dcb.Parity = NOPARITY;
        dcb.StopBits = ONESTOPBIT;
        /* Reine Binärdaten: nichts verwerfen, nichts ersetzen, keine Flusssteuerung.
           Windows CE verwirft sonst je nach Voreinstellung Null-Bytes (fNull) oder
           schluckt XON/XOFF-Zeichen – dann kommen Rahmen vom PC nie heil an. */
        dcb.fBinary = TRUE;
        dcb.fParity = FALSE;
        dcb.fNull = FALSE;
        dcb.fErrorChar = FALSE;
        dcb.fAbortOnError = FALSE;
        dcb.fOutX = FALSE;
        dcb.fInX = FALSE;
        dcb.fTXContinueOnXoff = TRUE;
        dcb.fDsrSensitivity = FALSE;
        dcb.fOutxCtsFlow = FALSE;
        dcb.fOutxDsrFlow = FALSE;
        dcb.fDtrControl = DTR_CONTROL_ENABLE;
        dcb.fRtsControl = RTS_CONTROL_ENABLE;
        for (k = 0; k < 4; k++) {
            dcb.BaudRate = rates[k];
            if (SetCommState(h, &dcb)) break;
        }
        if (GetCommState(h, &dcb)) g_baud = dcb.BaudRate;
    }
    to.ReadIntervalTimeout = 20;
    to.ReadTotalTimeoutMultiplier = 0;
    to.ReadTotalTimeoutConstant = 50;
    to.WriteTotalTimeoutMultiplier = 0;
    to.WriteTotalTimeoutConstant = 1000;
    SetCommTimeouts(h, &to);
    EnterCriticalSection(&g_txLock);
    g_port = h;
    LeaveCriticalSection(&g_txLock);
    return 1;
}

static DWORD WINAPI linkThread(LPVOID unused)
{
    static proto_parser parser;
    static uint8_t rx[4096];
    proto_frame f;
    int haveSeq = 0;
    uint8_t lastSeq = 0;
    DWORD lastHello = 0;
    DWORD lastByteAt = 0;
    int idleDone = 1;
    (void)unused;

    proto_parser_init(&parser);
    for (;;) {
        HANDLE h;
        DWORD got = 0, i, now;

        EnterCriticalSection(&g_txLock);
        h = g_port;
        LeaveCriticalSection(&g_txLock);
        if (h == INVALID_HANDLE_VALUE) {
            setLinked(0);
            if (!openPort()) { Sleep(1000); continue; }
            proto_parser_init(&parser);
            haveSeq = 0;
            lastHello = 0;
            continue;
        }

        if (ReadFile(h, rx, sizeof(rx), &got, NULL)) {
            /* Lange Pause (400 ms): Ein angefangener Rahmen kann dann nicht mehr vollständig werden,
               weil der PC nach jedem Rahmen auf die Bestätigung wartet. Also im Gelesenen den
               nächsten echten Rahmen suchen. */
            if (got) {
                lastByteAt = GetTickCount();
                idleDone = 0;
            } else if (!idleDone && GetTickCount() - lastByteAt >= IDLE_MS) {
                idleDone = 1;
                while (proto_idle(&parser, &f)) {
                    g_rxFrames++;
                    handleFrame(&f, &haveSeq, &lastSeq);
                }
            }
            g_rxBytes += got;
            for (i = 0; i < got; i++) {
                g_rxLog[g_rxLogPos] = rx[i];
                g_rxLogPos = (g_rxLogPos + 1) % RXLOG;
            }
            for (i = 0; i < got; i++)
                if (proto_feed(&parser, rx[i], &f)) {
                    g_rxFrames++;
                    handleFrame(&f, &haveSeq, &lastSeq);
                }
        } else {
            EnterCriticalSection(&g_txLock);
            if (g_port == h) { CloseHandle(h); g_port = INVALID_HANDLE_VALUE; }
            LeaveCriticalSection(&g_txLock);
            continue;
        }

        now = GetTickCount();
        if (g_linked && now - g_lastRx > LINK_TIMEOUT_MS) {
            setLinked(0);
            haveSeq = 0;
            dropPendingTouches();
        }
        if (!g_linked && now - lastHello >= HELLO_EVERY_MS) {
            sendHello();
            lastHello = now;
        }
        if (g_linked) pumpTx();
    }
    return 0;
}

/* ---------- Fenster ---------- */

static void startOriginalMenu(void)
{
    WCHAR path[MAX_PATH];
    PROCESS_INFORMATION pi;
    wcscpy(path, g_dir);
    wcscat(path, L"MENU_ORIG.EXE");
    if (CreateProcessW(path, NULL, NULL, NULL, FALSE, 0, NULL, NULL, NULL, &pi)) {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        PostQuitMessage(0);
    } else {
        drawWaitScreen(L"MENU_ORIG.EXE nicht gefunden");
    }
}

static void touch(int kind, int x, int y)
{
    uint8_t p[5];
    if (!g_linked) return;
    p[0] = (uint8_t)kind;
    wr16(p + 1, (uint16_t)(x < 0 ? 0 : x));
    wr16(p + 3, (uint16_t)(y < 0 ? 0 : y));
    enqueue(MSG_TOUCH, p, 5);
}

static LRESULT CALLBACK wndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
    switch (msg) {
    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC dc = BeginPaint(hwnd, &ps);
        EnterCriticalSection(&g_fbLock);
        BitBlt(dc, ps.rcPaint.left, ps.rcPaint.top, ps.rcPaint.right - ps.rcPaint.left,
               ps.rcPaint.bottom - ps.rcPaint.top, g_memDC, ps.rcPaint.left, ps.rcPaint.top, SRCCOPY);
        LeaveCriticalSection(&g_fbLock);
        EndPaint(hwnd, &ps);
        return 0;
    }
    case WM_ERASEBKGND:
        return 1;
    case WM_APP_DIRTY: {
        RECT r;
        int x = (int)(wp >> 16), y = (int)(wp & 0xFFFF), w = (int)(lp >> 16), h = (int)(lp & 0xFFFF);
        SetRect(&r, x, y, x + w, y + h);
        InvalidateRect(hwnd, &r, FALSE);
        return 0;
    }
    case WM_APP_STATE:
        if (!wp) drawWaitScreen(L"Warte auf PC ...");
        return 0;
    case WM_LBUTTONDOWN: {
        int x = (short)LOWORD(lp), y = (short)HIWORD(lp);
        SetCapture(hwnd);
        g_cornerSince = (x < CORNER && y < CORNER) ? GetTickCount() : 0;
        touch(TOUCH_DOWN, x, y);
        return 0;
    }
    case WM_MOUSEMOVE: {
        int x = (short)LOWORD(lp), y = (short)HIWORD(lp);
        if (g_cornerSince && !(x < CORNER && y < CORNER)) g_cornerSince = 0;
        return 0;
    }
    case WM_LBUTTONUP: {
        int x = (short)LOWORD(lp), y = (short)HIWORD(lp);
        ReleaseCapture();
        g_cornerSince = 0;
        touch(TOUCH_UP, x, y);
        return 0;
    }
    case WM_TIMER:
        {
            static DWORD shownBytes = 0xFFFFFFFF;
            if (!g_linked && shownBytes != g_rxBytes) {
                shownBytes = g_rxBytes;
                drawWaitScreen(L"Warte auf PC ...");
            }
        }
        if (g_cornerSince && GetTickCount() - g_cornerSince >= CORNER_HOLD_MS) {
            g_cornerSince = 0;
            startOriginalMenu();
        }
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

int WINAPI WinMain(HINSTANCE inst, HINSTANCE prev, LPWSTR cmd, int show)
{
    WNDCLASSW wc;
    MSG m;
    int i;
    (void)prev; (void)cmd; (void)show;

    GetModuleFileNameW(NULL, g_dir, MAX_PATH);
    for (i = (int)wcslen(g_dir) - 1; i >= 0 && g_dir[i] != L'\\'; i--) ;
    g_dir[i + 1] = 0;

    InitializeCriticalSection(&g_fbLock);
    InitializeCriticalSection(&g_txLock);
    g_w = GetSystemMetrics(SM_CXSCREEN);
    g_h = GetSystemMetrics(SM_CYSCREEN);

    ZeroMemory(&wc, sizeof(wc));
    wc.lpfnWndProc = wndProc;
    wc.hInstance = inst;
    wc.lpszClassName = L"NaviDeck";
    RegisterClassW(&wc);
    g_hwnd = CreateWindowExW(0, wc.lpszClassName, L"Navi-Deck", WS_POPUP | WS_VISIBLE, 0, 0, g_w, g_h,
                             NULL, NULL, inst, NULL);
    if (!g_hwnd || !createFramebuffer()) return 1;
    SetForegroundWindow(g_hwnd);
    drawWaitScreen(L"Warte auf PC ...");

    findPort();
    CreateThread(NULL, 0, linkThread, NULL, 0, NULL);
    SetTimer(g_hwnd, TIMER_UI, 250, NULL);

    while (GetMessageW(&m, NULL, 0, 0)) {
        TranslateMessage(&m);
        DispatchMessageW(&m);
    }
    return 0;
}
