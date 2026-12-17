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

const DEVICE_ID = "hd-handydeck";
const CONFIG_PATH = path.join(__dirname, "config.json");
const PAGE_PATH = path.join(__dirname, "web", "index.html");

function log(...args) {
	console.log(new Date().toISOString().slice(11, 19), ...args);
}

// ---------- Konfiguration ----------
function loadConfig() {
	let cfg = {};
	try {
		cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
	} catch (e) {
		log("config.json nicht lesbar, nutze Standardwerte:", e.message);
	}
	const clamp = (v, min, max, def) => {
		const n = parseInt(v, 10);
		return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
	};
	cfg.name = typeof cfg.name === "string" && cfg.name.trim() ? cfg.name.trim() : "Handy-Deck";
	cfg.rows = clamp(cfg.rows, 1, 16, 4);
	cfg.columns = clamp(cfg.columns, 1, 16, 6);
	cfg.port = clamp(cfg.port, 1024, 65535, 8765);
	if (typeof cfg.token !== "string" || !/^[A-Za-z0-9]{6,64}$/.test(cfg.token)) {
		cfg.token = crypto.randomBytes(6).toString("hex");
		saveConfig(cfg);
	}
	return cfg;
}

function saveConfig(cfg) {
	try {
		fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n");
	} catch (e) {
		log("Konnte config.json nicht speichern:", e.message);
	}
}

const config = loadConfig();
const keyCount = config.rows * config.columns;

// ---------- Zustand ----------
const images = new Array(keyCount).fill(null); // data:-URLs je Taste
let brightness = 100;
const phones = new Set(); // verbundene Handy-Sockets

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
			// Helle Schrift auf dunklem Terminal: dunkle Module = Leerzeichen
			line += top && bottom ? " " : top ? "▄" : bottom ? "▀" : "█";
		}
		lines.push(line);
	}
	return lines.join("\n");
}

function escapeHtml(t) {
	return t.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
}

function qrPage() {
	const links = phoneLinks();
	const blocks = links.length
		? links
				.map(
					(l, i) => `<section${i ? ' class="alt"' : ""}>
	<div class="qr">${qrSvg(l)}</div>
	<p class="link">${escapeHtml(l)}</p>
</section>`
				)
				.join("\n")
		: "<p>Keine Netzwerkadresse gefunden – ist der PC mit dem Netzwerk verbunden?</p>";
	return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta http-equiv="refresh" content="5">
<title>${escapeHtml(config.name)} – Handy verbinden</title>
<style>
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;background:#111;color:#ddd;font-family:system-ui,sans-serif;text-align:center}
h1{margin:0;font-size:24px}
.qr{width:300px;height:300px;margin:0 auto;border-radius:12px;overflow:hidden}
.qr svg{width:100%;height:100%;display:block}
.link{font-family:monospace;font-size:14px;color:#aaa;user-select:all}
.alt .qr{width:160px;height:160px;opacity:.75}
.hint{max-width:440px;color:#999;font-size:14px;line-height:1.5}
.ok{color:#7ddc9b}
</style></head><body>
<h1>${escapeHtml(config.name)} verbinden</h1>
<p class="${phones.size ? "ok" : "hint"}">${phones.size ? `${phones.size} Handy${phones.size > 1 ? "s" : ""} verbunden ✓` : "Noch kein Handy verbunden."}</p>
${blocks}
<p class="hint">QR-Code mit der Handy-Kamera scannen und den Link in Chrome öffnen. Dann über ⋮ → „Zum Startbildschirm hinzufügen“ ablegen.${links.length > 1 ? " Der große Code ist die wahrscheinlichste Heimnetz-Adresse." : ""}</p>
<p class="hint">Diese Seite ist nur am PC erreichbar: <code>http://localhost:${config.port}/qr</code></p>
</body></html>`;
}

function isLocalRequest(req) {
	const a = req.socket.remoteAddress || "";
	return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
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

// Beim allerersten Start die QR-Seite automatisch im Browser öffnen
function maybeShowQrOnFirstStart() {
	if (!openDeckReady || !serverReady || config.qrShown) return;
	sendToOpenDeck({ event: "openUrl", payload: { url: `http://localhost:${config.port}/qr` } });
	config.qrShown = true;
	saveConfig(config);
}

const openDeck = new WebSocket(`ws://127.0.0.1:${args.port}`);

function sendToOpenDeck(obj) {
	if (openDeck.readyState === WebSocket.OPEN) openDeck.send(JSON.stringify(obj));
}

openDeck.addEventListener("open", () => {
	sendToOpenDeck({ event: args.registerEvent || "registerPlugin", uuid: args.pluginUUID });
	sendToOpenDeck({
		event: "registerDevice",
		payload: {
			id: DEVICE_ID,
			name: config.name,
			rows: config.rows,
			columns: config.columns,
			encoders: 0,
			type: 7,
		},
	});
	log(`Gerät „${config.name}“ mit ${config.rows}×${config.columns} Tasten bei OpenDeck angemeldet.`);
	openDeckReady = true;
	maybeShowQrOnFirstStart();
});

openDeck.addEventListener("message", (msg) => {
	let data;
	try {
		data = JSON.parse(typeof msg.data === "string" ? msg.data : msg.data.toString());
	} catch {
		return;
	}
	if (data.device && data.device !== DEVICE_ID) return;

	if (data.event === "setImage") {
		if (data.position === null || data.position === undefined) {
			images.fill(null);
			broadcast({ t: "clear" });
		} else if (data.position < keyCount && (!data.controller || data.controller === "Keypad")) {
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

openDeck.addEventListener("error", (e) => {
	log("Fehler in der Verbindung zu OpenDeck:", e.message || e);
});

function pressKey(position, down) {
	if (!Number.isInteger(position) || position < 0 || position >= keyCount) return;
	sendToOpenDeck({ event: down ? "keyDown" : "keyUp", payload: { device: DEVICE_ID, position } });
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
}

function fullState() {
	return { t: "state", name: config.name, rows: config.rows, columns: config.columns, images, bright: brightness };
}

function handlePhoneSocket(socket) {
	let buffer = Buffer.alloc(0);
	let fragments = [];
	const pressed = new Set();

	phones.add(socket);
	log(`Handy verbunden (${phones.size} aktiv).`);
	wsSend(socket, fullState());
	// Aktuelle Bilder von OpenDeck neu anfordern, falls noch keine vorliegen
	sendToOpenDeck({ event: "rerenderImages", payload: DEVICE_ID });

	const cleanup = () => {
		if (!phones.delete(socket)) return;
		for (const p of pressed) pressKey(p, false); // keine „hängenden“ Tasten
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
const manifestJson = JSON.stringify({
	name: config.name,
	short_name: config.name,
	start_url: `/?t=${config.token}`,
	display: "fullscreen",
	orientation: "landscape",
	background_color: "#000000",
	theme_color: "#000000",
	icons: [{ src: "/icon.png", sizes: "144x144", type: "image/png" }],
});

function tokenOk(url) {
	return url.searchParams.get("t") === config.token;
}

const server = http.createServer((req, res) => {
	const url = new URL(req.url, "http://x");
	if (url.pathname === "/") {
		if (!tokenOk(url)) {
			res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
			return res.end("Falscher oder fehlender Zugangscode. Nutze den Link aus dem Plugin-Log.");
		}
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
		return fs.createReadStream(PAGE_PATH).pipe(res);
	}
	if (url.pathname === "/qr") {
		if (!isLocalRequest(req)) {
			res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
			return res.end("Die QR-Seite ist nur am PC selbst erreichbar.");
		}
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
		return res.end(qrPage());
	}
	if (url.pathname === "/manifest.webmanifest") {
		res.writeHead(200, { "Content-Type": "application/manifest+json" });
		return res.end(manifestJson);
	}
	if (url.pathname === "/icon.png") {
		res.writeHead(200, { "Content-Type": "image/png" });
		return fs.createReadStream(path.join(__dirname, "icons", "plugin@2x.png")).pipe(res);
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

server.on("error", (e) => {
	log(`Webserver konnte nicht starten (Port ${config.port}):`, e.message);
});

server.listen(config.port, "0.0.0.0", () => {
	const links = phoneLinks();
	log(`Handy-Deck läuft. QR-Code am PC: http://localhost:${config.port}/qr`);
	log("Oder direkt auf dem Handy öffnen:");
	for (const l of links.length ? links : [`http://<IP-des-PCs>:${config.port}/?t=${config.token}`]) log("  " + l);
	if (links.length) console.log("\n" + qrAscii(links[0]) + "\n");
	serverReady = true;
	maybeShowQrOnFirstStart();
});

process.on("SIGTERM", () => process.exit(0));
