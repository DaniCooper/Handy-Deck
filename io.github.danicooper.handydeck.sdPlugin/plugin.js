// Handy-Deck – OpenDeck-Geräte-Plugin
// Meldet ein virtuelles Stream Deck mit frei wählbarer Tastenanzahl bei OpenDeck an
// und stellt es per Browser (HTTP + WebSocket) im Heimnetz für Handys bereit.
// Keine externen Abhängigkeiten, benötigt Node.js >= 22.
"use strict";

const fs = require("fs");
const path = require("path");
const http = require("http");
const os = require("os");
const crypto = require("crypto");
const qrcode = require("./lib/qrcode.js");
const createNavi = require("./navi.js");
const startSunshine = require("./lib/sunshine-start.js");
const power = require("./lib/power.js");
const diagnose = require("./lib/diagnose.js");
const screen = require("./lib/screen.js");

// Die eigentliche Konfiguration liegt außerhalb des Plugin-Ordners, damit sie ein
// Update (Neuinstallation über „Aus Datei installieren“) übersteht.
// config.json im Plugin-Ordner enthält nur die Standardwerte.
const DEFAULTS_PATH = path.join(__dirname, "config.json");
const CONFIG_DIR =
	process.platform === "win32"
		? path.join(process.env.APPDATA || os.homedir(), "handy-deck")
		: process.platform === "darwin"
			? path.join(os.homedir(), "Library", "Application Support", "handy-deck")
			: path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "handy-deck");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");
const DECK_PAGE = path.join(__dirname, "web", "index.html");
const SETTINGS_PAGE = path.join(__dirname, "web", "settings.html");
const MAX_SIZE = 16;
const MAX_PAGES = 10;
const MAX_KEYS = 256; // OpenDeck speichert Tastenpositionen als 8-Bit-Zahl
const maxPagesFor = (rows, columns) => Math.max(1, Math.min(MAX_PAGES, Math.floor(MAX_KEYS / (rows * columns))));
const ACTION_NEXT = "io.github.danicooper.handydeck.pagenext";
const ACTION_PREV = "io.github.danicooper.handydeck.pageprev";
const VERSION = (() => {
	try {
		return JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8")).Version || "0";
	} catch {
		return "0";
	}
})();

function log(...args) {
	console.log(new Date().toISOString().slice(11, 19), ...args);
}

// ---------- Konfiguration ----------
const clamp = (v, min, max, def) => {
	const n = parseInt(v, 10);
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

function cleanName(v) {
	return typeof v === "string" && v.trim() ? v.trim().slice(0, 40) : "Handy-Deck";
}

function newToken() {
	return crypto.randomBytes(6).toString("hex");
}

// ---------- Aussehen auf dem Handy ----------
const BG_PATH = path.join(CONFIG_DIR, "background.jpg");
const APPEARANCE_DEFAULTS = {
	bg: "gradient", // color | gradient | image
	color1: "#0b0b0f",
	color2: "#1d2333",
	angle: 135,
	image: 0, // Zeitstempel des Hintergrundbilds (0 = keins)
	dim: 35, // Abdunkeln in %
	blur: 0, // Unschärfe in px
	radius: 16, // Ecken in % der Tastengröße
	gap: 10, // Abstand in % der Tastengröße
	empty: "glass", // dark | glass | hidden
	shadow: true,
	nav: "arrows", // arrows | numbers – Seitenwechsel auf dem Handy
};

function cleanAppearance(a = {}, base = APPEARANCE_DEFAULTS) {
	const hex = (v, d) => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : d);
	const pick = (v, list, d) => (list.includes(v) ? v : d);
	const out = {
		bg: pick(a.bg, ["color", "gradient", "image"], base.bg),
		color1: hex(a.color1, base.color1),
		color2: hex(a.color2, base.color2),
		angle: clamp(a.angle, 0, 360, base.angle),
		image: Number.isFinite(a.image) && a.image >= 0 ? a.image : base.image,
		dim: clamp(a.dim, 0, 90, base.dim),
		blur: clamp(a.blur, 0, 30, base.blur),
		radius: clamp(a.radius, 0, 50, base.radius),
		gap: clamp(a.gap, 0, 40, base.gap),
		empty: pick(a.empty, ["dark", "glass", "hidden"], base.empty),
		shadow: typeof a.shadow === "boolean" ? a.shadow : base.shadow,
		nav: pick(a.nav, ["arrows", "numbers"], base.nav),
	};
	if (out.image && !fs.existsSync(BG_PATH)) out.image = 0;
	if (out.bg === "image" && !out.image) out.bg = base.bg === "image" ? "gradient" : base.bg;
	return out;
}

// ---------- Seiten: Name und Icon ----------
const PAGE_ICON_DIR = path.join(CONFIG_DIR, "page-icons");
const pageIconPath = (i) => path.join(PAGE_ICON_DIR, `${i}.png`);

function cleanPageMeta(list) {
	const out = [];
	for (let i = 0; i < MAX_PAGES; i++) {
		const m = (Array.isArray(list) && list[i]) || {};
		const name = typeof m.name === "string" ? m.name.trim().slice(0, 24) : "";
		// Emoji/kurzer Text: höchstens 4 Zeichen (Graphem-Cluster), keine Steuerzeichen
		let emoji = typeof m.emoji === "string" ? m.emoji.replace(/[\u0000-\u001f<>]/g, "").trim() : "";
		emoji = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(emoji)].slice(0, 4).map((g) => g.segment).join("");
		let image = Number.isFinite(m.image) && m.image > 0 ? m.image : 0;
		if (image && !fs.existsSync(pageIconPath(i))) image = 0;
		out.push({ name, emoji, image });
	}
	return out;
}

function readJson(file) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

function loadConfig() {
	const defaults = readJson(DEFAULTS_PATH) || {};
	const saved = readJson(CONFIG_PATH);
	const cfg = saved || { ...defaults };
	if (!saved) log(`Keine gespeicherten Einstellungen gefunden, lege ${CONFIG_PATH} an.`);
	cfg.name = cleanName(cfg.name);
	cfg.rows = clamp(cfg.rows, 1, MAX_SIZE, 4);
	cfg.columns = clamp(cfg.columns, 1, MAX_SIZE, 6);
	cfg.pages = clamp(cfg.pages, 1, maxPagesFor(cfg.rows, cfg.columns), 1);
	cfg.port = clamp(cfg.port, 1024, 65535, 8765);
	cfg.appearance = cleanAppearance(cfg.appearance);
	cfg.pageMeta = cleanPageMeta(cfg.pageMeta);
	let changed = !saved;
	if (typeof cfg.token !== "string" || !/^[A-Za-z0-9]{6,64}$/.test(cfg.token)) {
		cfg.token = newToken();
		changed = true;
	}
	if (changed) saveConfig(cfg);
	return cfg;
}

function saveConfig(cfg) {
	try {
		fs.mkdirSync(CONFIG_DIR, { recursive: true });
		const tmp = CONFIG_PATH + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
		fs.renameSync(tmp, CONFIG_PATH);
	} catch (e) {
		log("Konnte config.json nicht speichern:", e.message);
	}
}

const config = loadConfig();

// ---------- Gerätezustand ----------
// Jede Größe bekommt eine eigene Geräte-ID. So behält OpenDeck für jede Größe
// eigene Profile, und beim Umschalten geht keine Tastenbelegung verloren.
const deviceIdFor = (rows, columns) => `hd-${rows}x${columns}`;

let deviceId = null; // aktuell bei OpenDeck angemeldet
let images = [];
let brightness = 100;
const phones = new Set();
let navi = null; // Navi als USB-Display (siehe navi.js), wird unten gestartet

const keysPerPage = () => config.rows * config.columns;
const keyCount = () => keysPerPage() * config.pages;

// ---------- Links & QR-Codes ----------
function lanAddresses() {
	const addrs = [];
	for (const list of Object.values(os.networkInterfaces())) {
		for (const a of list || []) {
			if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) addrs.push(a.address);
		}
	}
	// Typische Heimnetz-Adressen zuerst, virtuelle Netze (Docker, Tailscale …) nach hinten
	const score = (ip) => (ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : ip.startsWith("172.") ? 2 : 3);
	return addrs.sort((a, b) => score(a) - score(b));
}

function phoneLinks() {
	return lanAddresses().map((ip) => `http://${ip}:${config.port}/?t=${config.token}`);
}

function makeQr(text) {
	const qr = qrcode(0, "M");
	qr.addData(text);
	qr.make();
	return qr;
}

function qrSvg(text) {
	const qr = makeQr(text);
	const n = qr.getModuleCount();
	const q = 4; // Ruhezone
	let d = "";
	for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 2 * q} ${n + 2 * q}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

function qrAscii(text) {
	const qr = makeQr(text);
	const n = qr.getModuleCount();
	const q = 2;
	const dark = (r, c) => r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c);
	const lines = [];
	for (let r = -q; r < n + q; r += 2) {
		let line = "";
		for (let c = -q; c < n + q; c++) {
			const top = dark(r, c), bottom = dark(r + 1, c);
			// Für dunkle Terminals: dunkle Module als Leerzeichen
			line += top && bottom ? " " : top ? "▄" : bottom ? "▀" : "█";
		}
		lines.push(line);
	}
	return lines.join("\n");
}

// ---------- Verbindung zu OpenDeck ----------
function parseArgs(argv) {
	const out = {};
	for (let i = 0; i < argv.length; i++) {
		if (argv[i].startsWith("-") && i + 1 < argv.length) out[argv[i].slice(1)] = argv[++i];
	}
	return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.port || !args.pluginUUID) {
	log("Dieses Plugin wird von OpenDeck gestartet und braucht -port und -pluginUUID.");
	process.exit(1);
}

let openDeckReady = false;
let serverReady = false;
const openDeck = new WebSocket(`ws://127.0.0.1:${args.port}`);

function sendToOpenDeck(obj) {
	if (openDeck.readyState === WebSocket.OPEN) openDeck.send(JSON.stringify(obj));
}

function registerDevice() {
	if (deviceId) sendToOpenDeck({ event: "deregisterDevice", payload: deviceId });
	deviceId = deviceIdFor(config.rows, config.columns);
	images = new Array(keyCount()).fill(null);
	sendToOpenDeck({
		event: "registerDevice",
		// Seiten werden in OpenDeck als zusätzliche Zeilen angehängt: Seite 1 = Zeilen 1…rows usw.
		// Dieselbe Geräte-ID wie ohne Seiten, damit bestehende Belegungen erhalten bleiben.
		payload: { id: deviceId, name: config.name, rows: config.rows * config.pages, columns: config.columns, encoders: 0, type: 7 },
	});
	log(`Gerät „${config.name}“ (${config.rows}×${config.columns}, ${config.pages} Seite(n), ${deviceId}) bei OpenDeck angemeldet.`);
}

function settingsUrl() {
	return `http://localhost:${config.port}/settings`;
}

function openSettings() {
	sendToOpenDeck({ event: "openUrl", payload: { url: settingsUrl() } });
}

// Beim allerersten Start die Einstellungsseite mit QR-Code automatisch öffnen
function maybeShowOnFirstStart() {
	if (!openDeckReady || !serverReady || config.qrShown) return;
	openSettings();
	config.qrShown = true;
	saveConfig(config);
}

openDeck.addEventListener("open", () => {
	sendToOpenDeck({ event: args.registerEvent || "registerPlugin", uuid: args.pluginUUID });
	registerDevice();
	openDeckReady = true;
	maybeShowOnFirstStart();
});

openDeck.addEventListener("message", (msg) => {
	let data;
	try {
		data = JSON.parse(typeof msg.data === "string" ? msg.data : msg.data.toString());
	} catch {
		return;
	}

	if (data.event === "showSettingsInterface") {
		openSettings();
		return;
	}
	if (data.device !== deviceId) return;

	if (data.event === "keyDown" && (data.action === ACTION_NEXT || data.action === ACTION_PREV)) {
		const c = data.payload && data.payload.coordinates;
		const position = c ? c.row * config.columns + c.column : -1;
		const msg = { t: "page", dir: data.action === ACTION_NEXT ? 1 : -1 };
		const target = lastPresser.get(position);
		// Nur das Gerät blättern, auf dem die Taste gedrückt wurde (in OpenDeck ausgelöst: alle)
		if (navi && target === navi.client) navi.handlePage(msg.dir);
		else if (target && phones.has(target)) wsSend(target, msg);
		else broadcast(msg);
		return;
	}

	if (data.event === "setImage") {
		if (data.position === null || data.position === undefined) {
			images.fill(null);
			broadcast({ t: "clear" });
		} else if (data.position < keyCount() && (!data.controller || data.controller === "Keypad")) {
			images[data.position] = data.image || null;
			broadcast({ t: "img", p: data.position, i: images[data.position] });
		}
	} else if (data.event === "setBrightness") {
		brightness = Math.max(0, Math.min(100, Number(data.brightness) || 0));
		broadcast({ t: "bright", v: brightness });
	}
});

openDeck.addEventListener("close", () => {
	log("Verbindung zu OpenDeck beendet – Plugin wird beendet.");
	process.exit(0);
});

// OpenDeck schickt beim Neuladen ein Close, schließt die Verbindung aber nicht selbst.
// Der Handshake bleibt dann hängen und "close" kommt nie – deshalb den Zustand prüfen.
let closingSince = 0;
setInterval(() => {
	if (openDeck.readyState === WebSocket.CLOSING || openDeck.readyState === WebSocket.CLOSED) {
		if (!closingSince) closingSince = Date.now();
		else if (Date.now() - closingSince > 800) {
			log("Verbindung zu OpenDeck geschlossen – Plugin wird beendet.");
			process.exit(0);
		}
	} else closingSince = 0;
}, 500).unref();

openDeck.addEventListener("error", (e) => {
	log("Fehler in der Verbindung zu OpenDeck:", e.message || e);
});

const lastPresser = new Map(); // Tastenposition -> Handy, das sie zuletzt gedrückt hat

function pressKey(position, down) {
	if (!deviceId || !Number.isInteger(position) || position < 0 || position >= keyCount()) return;
	sendToOpenDeck({ event: down ? "keyDown" : "keyUp", payload: { device: deviceId, position } });
}

// ---------- Einstellungen ändern ----------
function applySettings({ rows, columns, name, pages }) {
	const newRows = clamp(rows, 1, MAX_SIZE, config.rows);
	const newCols = clamp(columns, 1, MAX_SIZE, config.columns);
	const newPages = clamp(pages, 1, maxPagesFor(newRows, newCols), Math.min(config.pages, maxPagesFor(newRows, newCols)));
	const newName = name === undefined ? config.name : cleanName(name);
	const sizeChanged = newRows !== config.rows || newCols !== config.columns || newPages !== config.pages;
	const nameChanged = newName !== config.name;
	if (!sizeChanged && !nameChanged) return;

	releaseAllKeys();
	config.rows = newRows;
	config.pages = newPages;
	config.columns = newCols;
	config.name = newName;
	saveConfig(config);
	registerDevice();
	broadcast(fullState());
	sendToOpenDeck({ event: "rerenderImages", payload: deviceId });
}

function applyAppearance(changes) {
	config.appearance = cleanAppearance({ ...config.appearance, ...changes }, config.appearance);
	saveConfig(config);
	broadcast({ t: "look", look: config.appearance });
}

function isJpeg(buf) {
	return buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
}

function saveBackground(buf) {
	if (!isJpeg(buf)) throw new Error("Kein JPEG");
	fs.mkdirSync(CONFIG_DIR, { recursive: true });
	const tmp = BG_PATH + ".tmp";
	fs.writeFileSync(tmp, buf, { mode: 0o600 });
	fs.renameSync(tmp, BG_PATH);
	applyAppearance({ bg: "image", image: Date.now() });
}

function removeBackground() {
	try {
		fs.unlinkSync(BG_PATH);
	} catch {}
	const bg = config.appearance.bg === "image" ? "gradient" : config.appearance.bg;
	config.appearance = cleanAppearance({ ...config.appearance, image: 0, bg }, config.appearance);
	saveConfig(config);
	broadcast({ t: "look", look: config.appearance });
}

function sendBackground(res) {
	if (!config.appearance.image || !fs.existsSync(BG_PATH)) {
		res.writeHead(404);
		return res.end();
	}
	res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable" });
	fs.createReadStream(BG_PATH).pipe(res);
}

function broadcastPageMeta() {
	broadcast({ t: "pagemeta", meta: config.pageMeta });
}

function setPageMeta({ page, name, emoji }) {
	const i = clamp(page, 0, MAX_PAGES - 1, -1);
	if (i < 0) throw new Error("Seite fehlt");
	const next = config.pageMeta.map((m) => ({ ...m }));
	if (name !== undefined) next[i].name = name;
	if (emoji !== undefined) next[i].emoji = emoji;
	config.pageMeta = cleanPageMeta(next);
	saveConfig(config);
	broadcastPageMeta();
}

function isPng(buf) {
	return buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a;
}

function savePageIcon(i, buf) {
	if (!isPng(buf)) throw new Error("Kein PNG");
	fs.mkdirSync(PAGE_ICON_DIR, { recursive: true });
	const tmp = pageIconPath(i) + ".tmp";
	fs.writeFileSync(tmp, buf, { mode: 0o600 });
	fs.renameSync(tmp, pageIconPath(i));
	const next = config.pageMeta.map((m) => ({ ...m }));
	next[i].image = Date.now();
	config.pageMeta = cleanPageMeta(next);
	saveConfig(config);
	broadcastPageMeta();
}

function removePageIcon(i) {
	try {
		fs.unlinkSync(pageIconPath(i));
	} catch {}
	const next = config.pageMeta.map((m) => ({ ...m }));
	next[i].image = 0;
	next[i].emoji = "";
	config.pageMeta = cleanPageMeta(next);
	saveConfig(config);
	broadcastPageMeta();
}

function sendPageIcon(res, i) {
	if (!(i >= 0 && i < MAX_PAGES) || !config.pageMeta[i].image) {
		res.writeHead(404);
		return res.end();
	}
	res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=31536000, immutable" });
	fs.createReadStream(pageIconPath(i)).pipe(res);
}

function regenerateToken() {
	config.token = newToken();
	saveConfig(config);
	// Alle Handys trennen – sie brauchen den neuen Link
	for (const s of [...phones]) {
		wsSend(s, { t: "revoked" });
		s.end();
	}
	log("Neuer Zugangscode erzeugt. Alle Handys wurden getrennt.");
}

// ---------- Minimaler WebSocket-Server fürs Handy (RFC 6455) ----------
function wsSend(socket, obj) {
	if (socket.destroyed) return;
	const payload = Buffer.from(JSON.stringify(obj));
	const len = payload.length;
	let header;
	if (len < 126) {
		header = Buffer.from([0x81, len]);
	} else if (len < 65536) {
		header = Buffer.alloc(4);
		header[0] = 0x81;
		header[1] = 126;
		header.writeUInt16BE(len, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x81;
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(len), 2);
	}
	socket.write(Buffer.concat([header, payload]));
}

function wsControl(socket, opcode, payload = Buffer.alloc(0)) {
	if (socket.destroyed) return;
	socket.write(Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]));
}

function broadcast(obj) {
	for (const s of phones) wsSend(s, obj);
	if (navi) navi.onMessage(obj);
}

function fullState() {
	return { t: "state", v: VERSION, name: config.name, rows: config.rows, columns: config.columns, pages: config.pages, pageMeta: config.pageMeta, images, bright: brightness, look: config.appearance };
}

const pressedBySocket = new Map();

function releaseAllKeys() {
	for (const pressed of pressedBySocket.values()) {
		for (const p of pressed) pressKey(p, false);
		pressed.clear();
	}
}

function handlePhoneSocket(socket) {
	let buffer = Buffer.alloc(0);
	let fragments = [];
	const pressed = new Set();
	pressedBySocket.set(socket, pressed);

	phones.add(socket);
	log(`Handy verbunden (${phones.size} aktiv).`);
	wsSend(socket, fullState());
	sendToOpenDeck({ event: "rerenderImages", payload: deviceId });

	const cleanup = () => {
		if (!phones.delete(socket)) return;
		for (const p of pressed) pressKey(p, false); // keine „hängenden“ Tasten
		pressedBySocket.delete(socket);
		for (const [p, s] of lastPresser) if (s === socket) lastPresser.delete(p);
		log(`Handy getrennt (${phones.size} aktiv).`);
	};

	socket.on("data", (chunk) => {
		buffer = Buffer.concat([buffer, chunk]);
		while (buffer.length >= 2) {
			const fin = (buffer[0] & 0x80) !== 0;
			const opcode = buffer[0] & 0x0f;
			const masked = (buffer[1] & 0x80) !== 0;
			let len = buffer[1] & 0x7f;
			let offset = 2;
			if (len === 126) {
				if (buffer.length < 4) return;
				len = buffer.readUInt16BE(2);
				offset = 4;
			} else if (len === 127) {
				if (buffer.length < 10) return;
				const big = buffer.readBigUInt64BE(2);
				if (big > 1_000_000n) return socket.destroy();
				len = Number(big);
				offset = 10;
			}
			if (!masked) return socket.destroy(); // Clients müssen maskieren
			if (buffer.length < offset + 4 + len) return;
			const mask = buffer.subarray(offset, offset + 4);
			const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + len));
			for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
			buffer = buffer.subarray(offset + 4 + len);

			if (opcode === 0x8) {
				wsControl(socket, 0x8);
				socket.end();
				return;
			} else if (opcode === 0x9) {
				wsControl(socket, 0xa, payload.subarray(0, 125));
			} else if (opcode === 0x1 || opcode === 0x0) {
				fragments.push(payload);
				if (!fin) continue;
				const text = Buffer.concat(fragments).toString("utf8");
				fragments = [];
				let msg;
				try {
					msg = JSON.parse(text);
				} catch {
					continue;
				}
				if (msg.t === "down") {
					pressed.add(msg.p);
					lastPresser.set(msg.p, socket);
					pressKey(msg.p, true);
				} else if (msg.t === "up") {
					pressed.delete(msg.p);
					pressKey(msg.p, false);
				} else if (msg.t === "ping") {
					wsSend(socket, { t: "pong" });
				}
			}
		}
	});
	socket.on("close", cleanup);
	socket.on("end", cleanup);
	socket.on("error", cleanup);
}

// ---------- HTTP-Server ----------
// Einstellungen sind nur vom PC selbst erreichbar. Zusätzlich schützen Host-Prüfung
// (gegen DNS-Rebinding) und ein Sitzungsschlüssel (gegen fremde Webseiten im Browser).
const CSRF = crypto.randomBytes(16).toString("hex");

function isLocalRequest(req) {
	const a = req.socket.remoteAddress || "";
	const fromLoopback = a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
	const host = (req.headers.host || "").toLowerCase();
	const okHost = host === `localhost:${config.port}` || host === `127.0.0.1:${config.port}`;
	return fromLoopback && okHost;
}

function tokenOk(url) {
	return url.searchParams.get("t") === config.token;
}

function sendJson(res, status, obj) {
	res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
	res.end(JSON.stringify(obj));
}

function readBuffer(req, limit) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on("data", (c) => {
			size += c.length;
			if (size > limit) {
				reject(new Error("zu groß"));
				req.destroy();
			} else chunks.push(c);
		});
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

function readBody(req, limit = 10_000) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on("data", (c) => {
			size += c.length;
			if (size > limit) {
				reject(new Error("zu groß"));
				req.destroy();
			} else chunks.push(c);
		});
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}

function settingsState() {
	const links = phoneLinks();
	return {
		name: config.name,
		rows: config.rows,
		pages: config.pages,
		maxPages: MAX_PAGES,
		maxKeys: MAX_KEYS,
		columns: config.columns,
		max: MAX_SIZE,
		port: config.port,
		phones: phones.size,
		look: config.appearance,
		pageMeta: config.pageMeta,
		links: links.map((l) => ({ url: l, svg: qrSvg(l) })),
		// Für die Android-App: koppelt direkt beim Scannen mit der Kamera
		appLinks: links.map((l) => {
			const u = `handydeck://connect?u=${encodeURIComponent(l)}`;
			return { url: u, svg: qrSvg(u) };
		}),
	};
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, "http://x");

	// --- Übergabe an eine neuere Instanz (nur vom PC selbst, mit Zugangscode) ---
	if (url.pathname === "/internal/handover") {
		if (req.method !== "POST" || !isLoopback(req) || req.headers["x-handydeck-handover"] !== config.token) {
			res.writeHead(403);
			return res.end();
		}
		res.writeHead(200);
		res.end();
		return shutdownForHandover();
	}

	// --- Starthilfe für Sunshine (nur mit Zugangscode) ---
	if (url.pathname === "/screen") {
		const html = (status, body) => {
			res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
			res.end(body);
		};
		if (!tokenOk(url)) return html(403, screen.result("Falscher oder fehlender Zugangscode."));
		if (!screen.trusted(req.socket.remoteAddress)) return html(403, screen.result("Nur über Tailscale erreichbar."));
		if (req.method !== "POST") return html(200, screen.form(`/screen?t=${encodeURIComponent(config.token)}`));
		try {
			const data = new URLSearchParams((await readBuffer(req, 4096)).toString("utf8"));
			const password = data.get("p") || "";
			const action = { ssh: screen.enableSsh, screen: screen.bringBack }[data.get("do")];
			if (!action) return html(400, screen.result("Unbekannte Aktion."));
			return html(200, screen.result(await action(password)));
		} catch (e) {
			return html(500, screen.result("Fehler: " + e.message));
		}
	}
	if (url.pathname === "/diagnose") {
		const ok = tokenOk(url);
		const text = ok ? await diagnose() : "Falscher oder fehlender Zugangscode.";
		res.writeHead(ok ? 200 : 403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
		return res.end(text);
	}
	if (url.pathname === "/power") {
		if (!tokenOk(url)) return sendJson(res, 403, {});
		if (req.method !== "POST") return sendJson(res, 200, await power.info());
		log("PC wird über das Deck ausgeschaltet.");
		return sendJson(res, 200, await power.off());
	}
	if (url.pathname === "/sunshine/status") {
		if (!tokenOk(url)) return sendJson(res, 403, {});
		return sendJson(res, 200, { down: await startSunshine.isDown() });
	}
	if (url.pathname === "/sunshine") {
		const ok = tokenOk(url);
		const text = ok ? await startSunshine() : "Falscher oder fehlender Zugangscode.";
		res.writeHead(ok ? 200 : 403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
		return res.end(text);
	}

	// --- Handy-Oberfläche ---
	if (url.pathname === "/") {
		if (!tokenOk(url)) {
			res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
			return res.end("Falscher oder fehlender Zugangscode. Scanne den QR-Code in den Plugin-Einstellungen neu.");
		}
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
		return res.end(fs.readFileSync(DECK_PAGE, "utf8").replaceAll("__VERSION__", VERSION));
	}
	if (url.pathname === "/manifest.webmanifest") {
		res.writeHead(200, { "Content-Type": "application/manifest+json" });
		return res.end(
			JSON.stringify({
				name: config.name,
				short_name: config.name,
				start_url: `/?t=${config.token}`,
				display: "fullscreen",
				orientation: "landscape",
				background_color: "#000000",
				theme_color: "#000000",
				icons: [{ src: "/icon.png", sizes: "144x144", type: "image/png" }],
			})
		);
	}
	if (url.pathname === "/look.css" || url.pathname === "/look.js") {
		const type = url.pathname.endsWith(".css") ? "text/css" : "text/javascript";
		res.writeHead(200, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" });
		return fs.createReadStream(path.join(__dirname, "web", url.pathname.slice(1))).pipe(res);
	}
	if (url.pathname === "/pageicon") {
		if (!tokenOk(url)) {
			res.writeHead(403);
			return res.end();
		}
		return sendPageIcon(res, parseInt(url.searchParams.get("p"), 10));
	}
	if (url.pathname === "/bg") {
		if (!tokenOk(url)) {
			res.writeHead(403);
			return res.end();
		}
		return sendBackground(res);
	}
	if (url.pathname === "/icon.png") {
		res.writeHead(200, { "Content-Type": "image/png" });
		return fs.createReadStream(path.join(__dirname, "icons", "plugin@2x.png")).pipe(res);
	}

	// --- Einstellungen (nur am PC) ---
	if (url.pathname === "/settings" || url.pathname === "/qr" || url.pathname.startsWith("/api/")) {
		if (!isLocalRequest(req)) {
			res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
			return res.end("Die Einstellungen sind nur am PC selbst unter http://localhost erreichbar.");
		}
		if (url.pathname === "/api/bg" && req.method === "GET") return sendBackground(res); // Vorschau, nur lesend
		if (url.pathname === "/api/pageicon" && req.method === "GET") return sendPageIcon(res, parseInt(url.searchParams.get("p"), 10));
		if (url.pathname === "/qr") {
			res.writeHead(302, { Location: "/settings" });
			return res.end();
		}
		if (url.pathname === "/settings" && req.method === "GET") {
			res.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				"X-Frame-Options": "DENY",
			});
			return res.end(fs.readFileSync(SETTINGS_PAGE, "utf8").replace("__CSRF__", CSRF));
		}
		if (req.headers["x-handydeck-csrf"] !== CSRF) return sendJson(res, 403, { error: "Sitzung abgelaufen – Seite neu laden." });

		if (url.pathname === "/api/state" && req.method === "GET") return sendJson(res, 200, settingsState());
		if (url.pathname === "/api/settings" && req.method === "POST") {
			try {
				const body = JSON.parse(await readBody(req));
				applySettings(body);
				return sendJson(res, 200, settingsState());
			} catch (e) {
				return sendJson(res, 400, { error: "Ungültige Eingabe." });
			}
		}
		if (url.pathname === "/api/appearance" && req.method === "POST") {
			try {
				applyAppearance(JSON.parse(await readBody(req)));
				return sendJson(res, 200, settingsState());
			} catch {
				return sendJson(res, 400, { error: "Ungültige Eingabe." });
			}
		}
		if (url.pathname === "/api/pagemeta" && req.method === "POST") {
			try {
				setPageMeta(JSON.parse(await readBody(req)));
				return sendJson(res, 200, settingsState());
			} catch {
				return sendJson(res, 400, { error: "Ungültige Eingabe." });
			}
		}
		if (url.pathname === "/api/pageicon" && req.method === "POST") {
			const i = clamp(url.searchParams.get("p"), 0, MAX_PAGES - 1, -1);
			try {
				if (i < 0) throw new Error("Seite fehlt");
				savePageIcon(i, await readBuffer(req, 512 * 1024));
				return sendJson(res, 200, settingsState());
			} catch (e) {
				return sendJson(res, 400, { error: "Bild konnte nicht gespeichert werden (" + e.message + ")." });
			}
		}
		if (url.pathname === "/api/pageicon/remove" && req.method === "POST") {
			try {
				const { page } = JSON.parse(await readBody(req));
				const i = clamp(page, 0, MAX_PAGES - 1, -1);
				if (i < 0) throw new Error();
				removePageIcon(i);
				return sendJson(res, 200, settingsState());
			} catch {
				return sendJson(res, 400, { error: "Ungültige Eingabe." });
			}
		}
		if (url.pathname === "/api/background" && req.method === "POST") {
			try {
				saveBackground(await readBuffer(req, 8 * 1024 * 1024));
				return sendJson(res, 200, settingsState());
			} catch (e) {
				return sendJson(res, 400, { error: "Bild konnte nicht gespeichert werden (" + e.message + ")." });
			}
		}
		if (url.pathname === "/api/background/remove" && req.method === "POST") {
			removeBackground();
			return sendJson(res, 200, settingsState());
		}
		if (url.pathname === "/api/token" && req.method === "POST") {
			regenerateToken();
			return sendJson(res, 200, settingsState());
		}
		return sendJson(res, 404, { error: "Unbekannt." });
	}

	res.writeHead(404);
	res.end();
});

server.on("upgrade", (req, socket) => {
	const url = new URL(req.url, "http://x");
	const key = req.headers["sec-websocket-key"];
	if (url.pathname !== "/ws" || !key || !tokenOk(url)) {
		socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
		return;
	}
	const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
	socket.write(
		"HTTP/1.1 101 Switching Protocols\r\n" +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			`Sec-WebSocket-Accept: ${accept}\r\n\r\n`
	);
	socket.setNoDelay(true);
	handlePhoneSocket(socket);
});

// ---------- Übergabe an eine neuere Instanz ----------
// Bei der Flatpak-Version beendet OpenDeck beim Neuladen nur den Vermittler (flatpak-spawn),
// nicht dieses Programm. Die neue Instanz bittet die alte deshalb, sich zu beenden.

function isLoopback(req) {
	const a = req.socket.remoteAddress || "";
	return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

function shutdownForHandover() {
	log("Neuere Instanz übernimmt – diese Instanz wird beendet.");
	server.close();
	if (navi) navi.stop(); // USB-Anschluss für die neue Instanz freigeben
	for (const s of [...phones]) s.destroy(); // Handys verbinden sich gleich mit der neuen Instanz
	try {
		openDeck.close();
	} catch {}
	setTimeout(() => process.exit(0), 300);
}

function requestHandover() {
	return new Promise((resolve) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port: config.port,
				path: "/internal/handover",
				method: "POST",
				headers: { "X-HandyDeck-Handover": config.token },
				timeout: 2000,
			},
			(res) => {
				res.resume();
				resolve(res.statusCode === 200);
			}
		);
		req.on("error", () => resolve(false));
		req.on("timeout", () => {
			req.destroy();
			resolve(false);
		});
		req.end();
	});
}

let listenAttempts = 0;
let handoverAsked = false;

function startServer() {
	listenAttempts++;
	server.listen(config.port, "0.0.0.0");
}

server.on("error", async (e) => {
	if (e.code !== "EADDRINUSE") {
		log(`Webserver konnte nicht starten (Port ${config.port}):`, e.message);
		return;
	}
	if (!handoverAsked) {
		handoverAsked = true;
		const ok = await requestHandover();
		log(ok ? "Ältere Instanz läuft noch – sie wird beendet, übernehme Port …"
			: `Port ${config.port} ist belegt. Läuft noch eine alte Handy-Deck-Version, OpenDeck einmal neu starten.`);
	}
	// Erneut versuchen: anfangs schnell, danach alle 5 Sekunden
	setTimeout(startServer, listenAttempts < 20 ? 250 : 5000);
});

server.on("listening", () => {
	const links = phoneLinks();
	log(`Handy-Deck läuft. Einstellungen und QR-Code am PC: ${settingsUrl()}`);
	log(`Gespeicherte Einstellungen: ${CONFIG_PATH}`);
	log("Oder direkt auf dem Handy öffnen:");
	for (const l of links.length ? links : [`http://<IP-des-PCs>:${config.port}/?t=${config.token}`]) log("  " + l);
	if (links.length) console.log("\n" + qrAscii(links[0]) + "\n");
	serverReady = true;
	maybeShowOnFirstStart();
});
startServer();

navi = createNavi({
	log,
	getState: fullState,
	pressKey: (p, down, who) => {
		if (down) lastPresser.set(p, who);
		pressKey(p, down);
	},
	bgPath: BG_PATH,
	pageIconPath,
});

process.on("SIGTERM", () => process.exit(0));
