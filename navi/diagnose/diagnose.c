/*
 * GoPal-Deck – Test-App für Windows CE 5.0 (Medion GoPal P4440)
 *
 * Prüft:
 *   - Bildschirmauflösung und Touch (8 Kacheln, Tippen färbt sie)
 *   - welche Treiber/Systemdateien vorhanden sind (RNDIS, Winsock, …)
 *   - welche USB-Modi in der Registry eingetragen sind
 *   - die serielle USB-Verbindung zum PC (sendet HELLO, meldet Tipps, zeigt Empfangenes)
 *
 * Wird als MENU.EXE ins Hauptverzeichnis des internen Speichers gelegt
 * (Original vorher in MENU_ORIG.EXE umbenennen). Die Kachel „Original-Menü“
 * startet MENU_ORIG.EXE und beendet die Test-App.
 *
 * Schreibt alle Prüfergebnisse zusätzlich in gopal-diag.txt neben die EXE.
 * Nutzt nur coredll – läuft auch auf dem abgespeckten Windows CE Core.
 */

#include <windows.h>
#include <string.h>
#include <wchar.h>

#define COLS 4
#define ROWS 2
#define TILES (COLS * ROWS)
#define TILE_INFO 6
#define TILE_ORIG 7
#define TIMER_TICK 1
#define WM_APP_RX (WM_APP + 1)

static HWND g_hwnd;
static int g_w, g_h;
static int g_pressed = -1;
static int g_toggled[TILES];
static int g_showInfo = 0;

static WCHAR g_dir[MAX_PATH];         /* Ordner, in dem die EXE liegt (mit \ am Ende) */
static WCHAR g_diag[8192];            /* Prüfergebnisse */
static WCHAR g_status[128] = L"USB: noch nicht verbunden";
static WCHAR g_rx[128] = L"Empfangen: –";
static WCHAR g_comName[16];           /* z. B. L"COM9:" */

static HANDLE g_com = INVALID_HANDLE_VALUE;
static CRITICAL_SECTION g_comLock;
static unsigned g_helloCount = 0;

static const WCHAR *g_tileNames[TILES] = {
    L"1", L"2", L"3", L"4", L"5", L"6", L"Info", L"Original-Menü"
};

/* ---------- kleine Helfer ---------- */

/* Baut "<prefix> <zahl>\r\n" ohne wsprintfA (gibt es unter Windows CE nicht). */
static void fmtCmd(char *out, const char *prefix, unsigned n)
{
    char digits[12];
    int d = 0;
    strcpy(out, prefix);
    out += strlen(out);
    *out++ = ' ';
    do { digits[d++] = (char)('0' + n % 10); n /= 10; } while (n);
    while (d) *out++ = digits[--d];
    *out++ = '\r';
    *out++ = '\n';
    *out = 0;
}

static void diagAppend(const WCHAR *line)
{
    int len = wcslen(g_diag);
    int add = wcslen(line);
    if (len + add + 3 >= (int)(sizeof(g_diag) / sizeof(WCHAR))) return;
    wcscpy(g_diag + len, line);
    wcscat(g_diag, L"\r\n");
}

static void diagf(const WCHAR *fmt, ...)
{
    WCHAR buf[512];
    va_list ap;
    va_start(ap, fmt);
    wvsprintfW(buf, fmt, ap);
    va_end(ap);
    diagAppend(buf);
}

static int fileExists(const WCHAR *path)
{
    return GetFileAttributesW(path) != 0xFFFFFFFF;
}

static int containsNoCase(const WCHAR *hay, const WCHAR *needle)
{
    int n = wcslen(needle), h = wcslen(hay), i, j;
    for (i = 0; i + n <= h; i++) {
        for (j = 0; j < n; j++) {
            WCHAR a = hay[i + j], b = needle[j];
            if (a >= L'A' && a <= L'Z') a += 32;
            if (b >= L'A' && b <= L'Z') b += 32;
            if (a != b) break;
        }
        if (j == n) return 1;
    }
    return 0;
}

/* ---------- Prüfungen ---------- */

static void checkFiles(void)
{
    static const WCHAR *files[] = {
        L"rndisfn.dll", L"serialusbfn.dll", L"usbmsfn.dll", L"usbser.dll",
        L"ws2.dll", L"winsock.dll", L"tcpstk.dll", L"ndis.dll",
        L"aygshell.dll", L"imgdecmp.dll", L"imaging.dll", L"mscoree.dll",
        L"toolhelp.dll", L"repllog.exe", L"rapisrv.exe", L"explorer.exe"
    };
    int i;
    WCHAR path[MAX_PATH];
    diagAppend(L"== Dateien in \\Windows ==");
    for (i = 0; i < (int)(sizeof(files) / sizeof(files[0])); i++) {
        wsprintfW(path, L"\\Windows\\%s", files[i]);
        diagf(L"  %s: %s", files[i], fileExists(path) ? L"JA" : L"nein");
    }
}

static void checkUsbFunctionDrivers(void)
{
    HKEY key;
    WCHAR name[128], val[128];
    DWORD i, len, type, size;

    diagAppend(L"== HKLM\\Drivers\\USB\\FunctionDrivers ==");
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"Drivers\\USB\\FunctionDrivers", 0, 0, &key) != ERROR_SUCCESS) {
        diagAppend(L"  (Schlüssel nicht gefunden)");
        return;
    }
    size = sizeof(val);
    if (RegQueryValueExW(key, L"DefaultClientDriver", NULL, &type, (BYTE *)val, &size) == ERROR_SUCCESS)
        diagf(L"  DefaultClientDriver = %s", val);
    for (i = 0;; i++) {
        len = sizeof(name) / sizeof(WCHAR);
        if (RegEnumKeyExW(key, i, name, &len, NULL, NULL, NULL, NULL) != ERROR_SUCCESS) break;
        diagf(L"  Modus: %s", name);
    }
    RegCloseKey(key);
}

/* Sucht unter HKLM\Drivers\Active den Port des USB-Seriell-Treibers. */
static void findUsbSerialPort(void)
{
    HKEY active, sub;
    WCHAR subName[32], drvKey[200], portName[32];
    DWORD i, len, type, size;

    g_comName[0] = 0;
    diagAppend(L"== Aktive Treiber mit Port-Namen ==");
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"Drivers\\Active", 0, 0, &active) != ERROR_SUCCESS) {
        diagAppend(L"  (Drivers\\Active nicht lesbar)");
        return;
    }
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
        if (portName[0]) {
            diagf(L"  %s  <-  %s", portName, drvKey);
            if (!g_comName[0] && containsNoCase(portName, L"COM") &&
                (containsNoCase(drvKey, L"Serial_Class") || containsNoCase(drvKey, L"USBFN") ||
                 containsNoCase(drvKey, L"USB\\Function"))) {
                wcscpy(g_comName, portName);
            }
        }
    }
    RegCloseKey(active);
    diagf(L"  => USB-Seriell-Port: %s", g_comName[0] ? g_comName : L"(nicht gefunden)");
}

static void writeDiagFile(void)
{
    WCHAR path[MAX_PATH];
    HANDLE f;
    DWORD written;
    char buf[8192];
    int n;

    wsprintfW(path, L"%sgopal-diag.txt", g_dir);
    n = WideCharToMultiByte(CP_UTF8, 0, g_diag, -1, buf, sizeof(buf), NULL, NULL);
    if (n <= 0) return;
    f = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f == INVALID_HANDLE_VALUE) return;
    WriteFile(f, buf, n - 1, &written, NULL);
    CloseHandle(f);
}

/* ---------- serielle Verbindung ---------- */

static void comWrite(const char *s)
{
    DWORD written;
    EnterCriticalSection(&g_comLock);
    if (g_com != INVALID_HANDLE_VALUE) {
        if (!WriteFile(g_com, s, (DWORD)strlen(s), &written, NULL)) {
            CloseHandle(g_com);
            g_com = INVALID_HANDLE_VALUE;
            wsprintfW(g_status, L"USB: Schreibfehler %u – neuer Versuch", GetLastError());
        }
    }
    LeaveCriticalSection(&g_comLock);
}

static void comTryOpen(void)
{
    COMMTIMEOUTS to;
    DCB dcb;
    HANDLE h;

    if (g_com != INVALID_HANDLE_VALUE || !g_comName[0]) return;
    h = CreateFileW(g_comName, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, 0, NULL);
    if (h == INVALID_HANDLE_VALUE) {
        wsprintfW(g_status, L"USB: %s nicht offen (Fehler %u)", g_comName, GetLastError());
        return;
    }
    dcb.DCBlength = sizeof(dcb);
    if (GetCommState(h, &dcb)) {
        dcb.BaudRate = CBR_115200;
        dcb.ByteSize = 8;
        dcb.Parity = NOPARITY;
        dcb.StopBits = ONESTOPBIT;
        dcb.fOutxCtsFlow = FALSE;
        dcb.fOutxDsrFlow = FALSE;
        dcb.fDtrControl = DTR_CONTROL_ENABLE;
        dcb.fRtsControl = RTS_CONTROL_ENABLE;
        SetCommState(h, &dcb);
    }
    to.ReadIntervalTimeout = 50;
    to.ReadTotalTimeoutMultiplier = 0;
    to.ReadTotalTimeoutConstant = 200;
    to.WriteTotalTimeoutMultiplier = 0;
    to.WriteTotalTimeoutConstant = 1000;
    SetCommTimeouts(h, &to);

    EnterCriticalSection(&g_comLock);
    g_com = h;
    LeaveCriticalSection(&g_comLock);
    wsprintfW(g_status, L"USB: %s offen", g_comName);
}

/* Lesethread: sammelt Zeilen und schickt sie ans Fenster. */
static DWORD WINAPI comReader(LPVOID unused)
{
    char line[120];
    int pos = 0;
    (void)unused;
    for (;;) {
        HANDLE h;
        char c;
        DWORD got = 0;

        EnterCriticalSection(&g_comLock);
        h = g_com;
        LeaveCriticalSection(&g_comLock);
        if (h == INVALID_HANDLE_VALUE) { Sleep(300); continue; }

        if (!ReadFile(h, &c, 1, &got, NULL)) { Sleep(300); continue; }
        if (got == 0) continue;
        if (c == '\r') continue;
        if (c == '\n' || pos >= (int)sizeof(line) - 1) {
            WCHAR *w = (WCHAR *)LocalAlloc(LPTR, sizeof(WCHAR) * (pos + 1));
            line[pos] = 0;
            if (w) {
                MultiByteToWideChar(CP_ACP, 0, line, -1, w, pos + 1);
                PostMessageW(g_hwnd, WM_APP_RX, 0, (LPARAM)w);
            }
            pos = 0;
        } else {
            line[pos++] = c;
        }
    }
    return 0;
}

/* ---------- Oberfläche ---------- */

static void tileRect(int i, RECT *r)
{
    int areaH = g_h - 56;               /* unten Platz für zwei Statuszeilen */
    int tw = g_w / COLS, th = areaH / ROWS;
    int col = i % COLS, row = i / COLS, pad = 4;
    r->left = col * tw + pad;
    r->top = row * th + pad;
    r->right = (col + 1) * tw - pad;
    r->bottom = (row + 1) * th - pad;
}

static int tileAt(int x, int y)
{
    int i;
    RECT r;
    for (i = 0; i < TILES; i++) {
        tileRect(i, &r);
        if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return i;
    }
    return -1;
}

static void paint(HDC dc)
{
    RECT r;
    int i;
    HBRUSH bg = CreateSolidBrush(RGB(20, 22, 28));

    SetRect(&r, 0, 0, g_w, g_h);
    FillRect(dc, &r, bg);
    DeleteObject(bg);
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, RGB(235, 235, 235));

    if (g_showInfo) {
        SetRect(&r, 6, 4, g_w - 6, g_h - 4);
        DrawTextW(dc, g_diag, -1, &r, DT_LEFT | DT_TOP | DT_WORDBREAK);
        return;
    }

    for (i = 0; i < TILES; i++) {
        COLORREF col;
        HBRUSH b;
        if (i == g_pressed) col = RGB(250, 250, 250);
        else if (i == TILE_ORIG) col = RGB(150, 60, 60);
        else if (i == TILE_INFO) col = RGB(60, 90, 150);
        else if (g_toggled[i]) col = RGB(60, 170, 90);
        else col = RGB(70, 74, 86);
        b = CreateSolidBrush(col);
        tileRect(i, &r);
        FillRect(dc, &r, b);
        DeleteObject(b);
        SetTextColor(dc, i == g_pressed ? RGB(0, 0, 0) : RGB(235, 235, 235));
        DrawTextW(dc, g_tileNames[i], -1, &r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    }

    SetTextColor(dc, RGB(200, 200, 200));
    {
        WCHAR line[160];
        wsprintfW(line, L"%dx%d   %s", g_w, g_h, g_status);
        SetRect(&r, 6, g_h - 52, g_w - 6, g_h - 28);
        DrawTextW(dc, line, -1, &r, DT_LEFT | DT_SINGLELINE);
        SetRect(&r, 6, g_h - 26, g_w - 6, g_h - 2);
        DrawTextW(dc, g_rx, -1, &r, DT_LEFT | DT_SINGLELINE);
    }
}

static void startOriginalMenu(void)
{
    WCHAR path[MAX_PATH];
    PROCESS_INFORMATION pi;
    wsprintfW(path, L"%sMENU_ORIG.EXE", g_dir);
    if (CreateProcessW(path, NULL, NULL, NULL, FALSE, 0, NULL, NULL, NULL, &pi)) {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        PostQuitMessage(0);
    } else {
        wsprintfW(g_status, L"MENU_ORIG.EXE nicht startbar (Fehler %u)", GetLastError());
        InvalidateRect(g_hwnd, NULL, FALSE);
    }
}

static LRESULT CALLBACK wndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
    switch (msg) {
    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC dc = BeginPaint(hwnd, &ps);
        paint(dc);
        EndPaint(hwnd, &ps);
        return 0;
    }
    case WM_ERASEBKGND:
        return 1;
    case WM_LBUTTONDOWN: {
        int x = (short)LOWORD(lp), y = (short)HIWORD(lp);
        if (g_showInfo) { g_showInfo = 0; InvalidateRect(hwnd, NULL, FALSE); return 0; }
        g_pressed = tileAt(x, y);
        if (g_pressed >= 0) {
            char s[24];
            fmtCmd(s, "DOWN", (unsigned)g_pressed);
            comWrite(s);
        }
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    }
    case WM_LBUTTONUP: {
        int t = g_pressed;
        g_pressed = -1;
        if (t >= 0) {
            char s[24];
            fmtCmd(s, "UP", (unsigned)t);
            comWrite(s);
            if (t == TILE_ORIG) { startOriginalMenu(); return 0; }
            if (t == TILE_INFO) g_showInfo = 1;
            else g_toggled[t] = !g_toggled[t];
        }
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    }
    case WM_TIMER:
        comTryOpen();
        if (g_com != INVALID_HANDLE_VALUE) {
            char s[32];
            fmtCmd(s, "HELLO", ++g_helloCount);
            comWrite(s);
        }
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    case WM_APP_RX: {
        WCHAR *w = (WCHAR *)lp;
        wcscpy(g_rx, L"Empfangen: ");
        wcsncat(g_rx, w, 100);
        LocalFree(w);
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    }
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

    /* Ordner der EXE ermitteln */
    GetModuleFileNameW(NULL, g_dir, MAX_PATH);
    for (i = wcslen(g_dir) - 1; i >= 0 && g_dir[i] != L'\\'; i--) ;
    g_dir[i + 1] = 0;

    InitializeCriticalSection(&g_comLock);
    g_w = GetSystemMetrics(SM_CXSCREEN);
    g_h = GetSystemMetrics(SM_CYSCREEN);

    diagAppend(L"GoPal-Deck Test-App – Prüfergebnisse");
    diagf(L"Bildschirm: %d x %d", g_w, g_h);
    diagf(L"Ordner der App: %s", g_dir);
    checkFiles();
    checkUsbFunctionDrivers();
    findUsbSerialPort();
    diagAppend(L"(Tippen schließt diese Ansicht)");
    writeDiagFile();

    ZeroMemory(&wc, sizeof(wc));
    wc.lpfnWndProc = wndProc;
    wc.hInstance = inst;
    wc.lpszClassName = L"GoPalDeckTest";
    RegisterClassW(&wc);

    g_hwnd = CreateWindowExW(0, wc.lpszClassName, L"GoPal-Deck Test", WS_POPUP | WS_VISIBLE,
                             0, 0, g_w, g_h, NULL, NULL, inst, NULL);
    if (!g_hwnd) return 1;
    SetForegroundWindow(g_hwnd);

    CreateThread(NULL, 0, comReader, NULL, 0, NULL);
    SetTimer(g_hwnd, TIMER_TICK, 2000, NULL);

    while (GetMessageW(&m, NULL, 0, 0)) {
        TranslateMessage(&m);
        DispatchMessageW(&m);
    }
    return 0;
}
