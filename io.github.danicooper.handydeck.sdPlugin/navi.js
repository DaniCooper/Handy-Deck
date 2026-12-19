// Navi-Deck: altes Windows-CE-Navi (z. B. Medion GoPal P4440) als USB-Touch-Display
// für das Handy-Deck. Das Navi zeigt nur Bildbereiche an und meldet Berührungen;
// Aufbau, Aussehen und Tastenlogik passieren hier.
//
// Verbindung: USB-Seriell (Linux-Treiber „ipaq“, /dev/ttyUSBx). Protokoll siehe navi/README.md.
// Keine externen Abhängigkeiten. JPEG/SVG-Tastenbilder werden – falls installiert –
// mit ImageMagick („magick“) oder rsvg-convert umgerechnet, PNG direkt.
"use strict";

const fs = require("fs");
const path = require("path");
const { execFile, execFileSync } = require("child_process");
const png = require("./lib/png.js");
const { createRenderer } = require("./lib/navi-render.js");

const SYNC0 = 0xa5, SYNC1 = 0x5a, HEADER = 6, MAX_PAYLOAD = 33000;
const MSG_HELLO = 0x10, MSG_TOUCH = 0x11, MSG_ACK = 0x12;
const MSG_START = 0x20, MSG_BLIT = 0x21, MSG_PING = 0x22;
const TOUCH_DOWN = 0, TOUCH_UP = 2;
const ENC_RAW = 0, ENC_RLE = 1;
const BLIT_LIMIT = 3000; // kleine Rahmen: kommen über die langsame USB-Seriell-Leitung (ca. 9 KB/s) zuverlässig an

function crc16(buf, start, end) {
	let crc = 0xffff;
	for (let i = start; i < end; i++) {
		crc ^= buf[i] << 8;
		for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
	}
	return crc;
}

function buildFrame(type, seq, payload = Buffer.alloc(0)) {
	const f = Buffer.alloc(HEADER + payload.length + 2);
	f[0] = SYNC0; f[1] = SYNC1; f[2] = type; f[3] = seq;
	f.writeUInt16LE(payload.length, 4);
	payload.copy(f, HEADER);
	f.writeUInt16LE(crc16(f, 2, HEADER + payload.length), HEADER + payload.length);
	return f;
}

// Liest Rahmen aus einem Bytestrom (gleiches Verhalten wie proto.c auf dem Navi)
function createParser(onFrame) {
	let buf = Buffer.alloc(0);
	return (chunk) => {
		buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
		let i = 0;
		while (buf.length - i >= HEADER) {
			if (buf[i] !== SYNC0 || buf[i + 1] !== SYNC1) { i++; continue; }
			const len = buf.readUInt16LE(i + 4);
			if (len > MAX_PAYLOAD) { i++; continue; }
			if (buf.length - i < HEADER + len + 2) break;
			if (crc16(buf, i + 2, i + HEADER + len) === buf.readUInt16LE(i + HEADER + len)) {
				onFrame({ type: buf[i + 2], seq: buf[i + 3], payload: Buffer.from(buf.subarray(i + HEADER, i + HEADER + len)) });
				i += HEADER + len + 2;
			} else i++;
		}
		buf = buf.subarray(i);
	};
}

// RLE: Steuerbyte mit Bit 7 = Wiederholung ((c & 0x7F) + 1 mal), sonst c + 1 einzelne Pixel
function rleEncode(px) {
	const out = Buffer.alloc(px.length * 3 + 16);
	let o = 0, i = 0;
	while (i < px.length) {
		let run = 1;
		while (i + run < px.length && run < 128 && px[i + run] === px[i]) run++;
		if (run >= 3) {
			out[o++] = 0x80 | (run - 1);
			out.writeUInt16LE(px[i], o); o += 2;
			i += run;
			continue;
		}
		let lit = 0;
		const start = i;
		while (i < px.length && lit < 128) {
			if (i + 2 < px.length && px[i] === px[i + 1] && px[i] === px[i + 2]) break;
			i++; lit++;
		}
		out[o++] = lit - 1;
		for (let k = start; k < start + lit; k++) { out.writeUInt16LE(px[k], o); o += 2; }
	}
	return out.subarray(0, o);
}

function blitPayload(frame, W, x, y, w, h) {
	const px = new Uint16Array(w * h);
	for (let r = 0; r < h; r++) px.set(frame.subarray((y + r) * W + x, (y + r) * W + x + w), r * w);
	return { payload: blitBytes(px, x, y, w, h), blit: { x, y, w, h, px } };
}

function blitBytes(px, x, y, w, h) {
	const rle = rleEncode(px);
	const useRle = rle.length < px.length * 2;
	const data = useRle ? rle : Buffer.from(px.buffer, px.byteOffset, px.byteLength);
	const head = Buffer.alloc(9);
	head.writeUInt16LE(x, 0); head.writeUInt16LE(y, 2); head.writeUInt16LE(w, 4); head.writeUInt16LE(h, 6);
	head[8] = useRle ? ENC_RLE : ENC_RAW;
	return Buffer.concat([head, data]);
}

// Geänderte Bereiche finden: in Bändern zu 16 Zeilen, jeweils die geänderten Spalten.
// valid: 1 = Pixel ist auf dem Navi bekannt (sonst immer senden)
function diffRects(prev, next, W, H, valid) {
	const rects = [];
	const BAND = 16;
	for (let y0 = 0; y0 < H; y0 += BAND) {
		const y1 = Math.min(H, y0 + BAND);
		let minX = W, maxX = -1;
		for (let y = y0; y < y1; y++) {
			const row = y * W;
			for (let x = 0; x < W; x++)
				if (!prev || (valid && !valid[row + x]) || prev[row + x] !== next[row + x]) {
					if (x < minX) minX = x;
					if (x > maxX) maxX = x;
				}
		}
		if (maxX >= minX) rects.push({ x: minX, y: y0, w: maxX - minX + 1, h: y1 - y0 });
	}
	return rects;
}

// ---------- Bilder umrechnen ----------
function parseDataUrl(src) {
	const m = /^data:([^;,]+)?((?:;[^;,]+)*?)(;base64)?,(.*)$/s.exec(src || "");
	if (!m) return null;
	const mime = (m[1] || "").toLowerCase();
	const body = m[3] ? Buffer.from(m[4], "base64") : Buffer.from(decodeURIComponent(m[4]), "utf8");
	return { mime, body };
}

function runConverter(cmd, args, input) {
	return new Promise((resolve) => {
		const child = execFile(cmd, args, { encoding: "buffer", maxBuffer: 32 * 1024 * 1024, timeout: 10000 }, (err, stdout) => {
			resolve(err ? null : stdout);
		});
		child.on("error", () => resolve(null));
		if (input) child.stdin.end(input);
	});
}

async function convertToPng(body, mime, size) {
	const isSvg = mime.includes("svg");
	const s = String(Math.max(16, size * 2));
	if (isSvg) {
		const out = await runConverter("rsvg-convert", ["-w", s, "-h", s, "-a", "-f", "png"], body);
		if (out && png.isPng(out)) return out;
	}
	const out = await runConverter("magick", ["-background", "none", isSvg ? "svg:-" : "-", "-resize", `${s}x${s}`, "png:-"], body);
	return out && png.isPng(out) ? out : null;
}

module.exports = function createNavi(ctx) {
	// ctx: log, getState(), pressKey(p, down), requestRerender(), bgPath, pageIconPath(i)
	const log = (...a) => ctx.log("[Navi]", ...a);
	const client = { navi: true }; // Kennung für „zuletzt gedrückt“ im Plugin

	if (process.platform !== "linux") {
		return { client, onMessage() {}, handlePage() {}, stop() {} };
	}

	let state = ctx.getState();
	let page = 0;
	let pressed = null; // { kind, i | page, p }
	const pressedKeys = new Set();

	// Bild-Cache: Quelle -> { width, height, data } | { pending } | { failed }
	const cache = new Map();
	let warnedConverter = false;
	let bgCache = { key: "", img: null };
	let iconCache = new Map();

	let renderer = null;
	let link = null; // aktuelle Verbindung

	// ---------- Zustand vom Plugin ----------
	function onMessage(m) {
		if (m.t === "state") state = m;
		else if (m.t === "img" && state) state.images[m.p] = m.i;
		else if (m.t === "clear" && state) state.images = state.images.map(() => null);
		else if (m.t === "pagemeta" && state) { state.pageMeta = m.meta; iconCache = new Map(); }
		else if (m.t === "look" && state) state.look = m.look;
		else if (m.t === "bright" && state) state.bright = m.v;
		else if (m.t === "page") return handlePage(m.dir);
		else return;
		if (state && page >= state.pages) page = 0;
		scheduleRender();
	}

	function handlePage(dir) {
		goTo(page + dir);
	}

	function goTo(n) {
		if (!state || state.pages < 2) return;
		page = ((n % state.pages) + state.pages) % state.pages;
		scheduleRender();
	}

	// ---------- Bilder ----------
	function keySize() {
		return renderer && state ? renderer.layout({ ...state, page }).size : 64;
	}

	function imageFor(src) {
		if (!src) return null;
		const hit = cache.get(src);
		if (hit) return hit.data ? hit : { placeholder: true };
		const parsed = parseDataUrl(src);
		if (!parsed) { cache.set(src, { failed: true }); return { placeholder: true }; }
		if (png.isPng(parsed.body)) {
			try {
				const img = png.decode(parsed.body);
				remember(src, img);
				return img;
			} catch {
				cache.set(src, { failed: true });
				return { placeholder: true };
			}
		}
		cache.set(src, { pending: true });
		convertToPng(parsed.body, parsed.mime, keySize()).then((out) => {
			if (out) {
				try { remember(src, png.decode(out)); } catch { cache.set(src, { failed: true }); }
			} else {
				cache.set(src, { failed: true });
				if (!warnedConverter) {
					warnedConverter = true;
					log(`Tastenbild im Format ${parsed.mime || "?"} – zum Anzeigen ImageMagick oder rsvg-convert installieren.`);
				}
			}
			scheduleRender();
		});
		return { placeholder: true };
	}

	function remember(src, img) {
		cache.set(src, img);
		if (cache.size > 400) cache.delete(cache.keys().next().value);
	}

	function backgroundImage() {
		const look = state.look || {};
		if (look.bg !== "image" || !look.image || !renderer) return null;
		const key = `${look.image}|${look.blur}|${renderer.width}x${renderer.height}`;
		if (bgCache.key === key) return bgCache.img;
		bgCache = { key, img: null };
		const { width: W, height: H } = renderer;
		const args = [ctx.bgPath, "-resize", `${W}x${H}^`, "-gravity", "center", "-extent", `${W}x${H}`];
		if (look.blur) args.push("-blur", `0x${Math.max(0.5, look.blur / 2)}`);
		args.push("png:-");
		runConverter("magick", args, null).then((out) => {
			if (bgCache.key !== key) return;
			if (out && png.isPng(out)) {
				try { bgCache.img = png.decode(out); } catch {}
			} else log("Hintergrundbild braucht ImageMagick („magick“) – bis dahin Farbverlauf.");
			scheduleRender();
		});
		return null;
	}

	function pageIcon(i) {
		if (iconCache.has(i)) return iconCache.get(i);
		let img = null;
		const meta = state.pageMeta && state.pageMeta[i];
		if (meta && meta.image) {
			try { img = png.decode(fs.readFileSync(ctx.pageIconPath(i))); } catch {}
		}
		iconCache.set(i, img);
		return img;
	}

	// ---------- Zeichnen und Senden ----------
	let renderTimer = null;

	// Höchstens alle 150 ms neu zeichnen (z. B. bei Systemwerten, die sich ständig ändern),
	// nach einer Berührung sofort.
	let lastRenderAt = 0;
	function scheduleRender(urgent = false) {
		if (!link || !link.started) return;
		if (urgent) {
			clearTimeout(renderTimer);
			renderTimer = null;
			return renderNow();
		}
		if (renderTimer) return;
		renderTimer = setTimeout(() => {
			renderTimer = null;
			renderNow();
		}, Math.max(15, 150 - (Date.now() - lastRenderAt)));
	}

	function renderNow() {
		if (!link || !link.started || !state) return;
		const kpp = state.rows * state.columns;
		const base = page * kpp;
		const view = {
			rows: state.rows,
			columns: state.columns,
			pages: state.pages,
			page,
			look: state.look,
			bright: state.bright,
			pressed,
			images: Array.from({ length: kpp }, (_, i) => imageFor(state.images[base + i])),
			bgImage: null,
			pageIcons: [],
		};
		view.bgImage = backgroundImage();
		for (let i = 0; i < state.pages; i++) view.pageIcons.push(pageIcon(i));
		lastRenderAt = Date.now();
		const frame = renderer.render(view);
		const { width: W, height: H } = renderer;

		// Ausgangspunkt: was das Navi sicher hat, plus der Rahmen, der gerade unterwegs ist.
		// Alle anderen noch nicht gesendeten Bildrahmen sind veraltet und fliegen raus –
		// so gewinnt immer der neueste Stand, und eine Berührung wird sofort sichtbar.
		const expected = link.acked.slice();
		const valid = link.valid.slice();
		const inFlight = link.waiting && link.queue[0];
		if (inFlight && inFlight.blit) applyBlit(expected, valid, W, inFlight.blit);
		link.queue = link.queue.filter((item, i) => !item.blit || (i === 0 && link.waiting));

		// Höchstens so viele Zeilen pro Rahmen, dass auch unkomprimierte Pixel hineinpassen
		const maxRows = Math.max(1, Math.floor((BLIT_LIMIT - 9) / (W * 2)));
		for (const r of diffRects(expected, frame, W, H, valid)) {
			for (let y = r.y; y < r.y + r.h; y += maxRows) {
				const { payload, blit } = blitPayload(frame, W, r.x, y, r.w, Math.min(maxRows, r.y + r.h - y));
				link.send(MSG_BLIT, payload, blit);
			}
		}
	}

	function applyBlit(buf, valid, W, b) {
		for (let r = 0; r < b.h; r++) {
			buf.set(b.px.subarray(r * b.w, (r + 1) * b.w), (b.y + r) * W + b.x);
			valid.fill(1, (b.y + r) * W + b.x, (b.y + r) * W + b.x + b.w);
		}
	}

	// ---------- Berührungen ----------
	function onTouch(kind, x, y) {
		if (!state || !renderer) return;
		const view = { ...state, page };
		if (kind === TOUCH_DOWN) {
			if (pressed) release();
			const hit = renderer.hitTest(view, x, y);
			if (!hit) {
				log(`Tipp bei ${x},${y} trifft keine Taste.`);
				return;
			}
			if (hit.kind === "key") {
				const p = page * state.rows * state.columns + hit.i;
				log(`Tipp: Taste ${p} gedrückt.`);
				flushPendingUp(p); // noch ausstehendes Loslassen derselben Taste zuerst melden
				pressed = { kind: "key", i: hit.i, p, at: Date.now() };
				pressedKeys.add(p);
				ctx.pressKey(p, true, client);
			} else if (hit.kind === "prev" || hit.kind === "next") {
				pressed = { kind: hit.kind };
				goTo(page + (hit.kind === "next" ? 1 : -1));
			} else if (hit.kind === "num") {
				pressed = { kind: "num", page: hit.page };
				goTo(hit.page);
			}
			scheduleRender(true);
		} else if (kind === TOUCH_UP) {
			if (pressed && pressed.kind === "key") log(`Tipp: Taste ${pressed.p} losgelassen.`);
			release();
			scheduleRender(true);
		}
	}

	// Jede Taste mindestens so lange gedrückt melden wie ein echter Finger: Kommen „runter“
	// und „hoch“ fast gleichzeitig an, lösen manche Aktionen in OpenDeck sonst nicht aus.
	const MIN_HOLD_MS = 100;
	const pendingUps = new Map(); // Position -> Timer

	function flushPendingUp(p) {
		const t = pendingUps.get(p);
		if (!t) return;
		clearTimeout(t);
		pendingUps.delete(p);
		ctx.pressKey(p, false, client);
	}

	function release() {
		if (pressed && pressed.kind === "key") {
			const p = pressed.p;
			pressedKeys.delete(p);
			const wait = MIN_HOLD_MS - (Date.now() - pressed.at);
			if (wait > 0) {
				pendingUps.set(p, setTimeout(() => {
					pendingUps.delete(p);
					ctx.pressKey(p, false, client);
				}, wait));
			} else ctx.pressKey(p, false, client);
		}
		pressed = null;
	}

	function releaseAll() {
		for (const p of [...pendingUps.keys()]) flushPendingUp(p);
		for (const p of pressedKeys) ctx.pressKey(p, false, client);
		pressedKeys.clear();
		pressed = null;
	}

	// ---------- Verbindung ----------
	let lastOpenError = "";
	function openFailed(dev, msg) {
		// Nur einmal melden, nicht bei jedem Suchlauf
		if (lastOpenError === dev + msg) return null;
		lastOpenError = dev + msg;
		log(`${dev} lässt sich nicht öffnen: ${msg}`);
		return null;
	}

	function openLink(dev) {
		try {
			fs.accessSync(dev, fs.constants.R_OK | fs.constants.W_OK);
		} catch {
			let group = "";
			try { group = execFileSync("stat", ["-c", "%G", dev], { encoding: "utf8" }).trim(); } catch {}
			return openFailed(dev, `keine Rechte – Benutzer in die Gruppe „${group || "uucp"}“ aufnehmen und neu anmelden.`);
		}
		// Erst öffnen, dann einstellen: Linux setzt die Einstellungen von USB-Seriell-Geräten
		// zurück, sobald niemand sie mehr geöffnet hat. Daher bleibt dieser eine Zugang
		// (lesen und schreiben) die ganze Zeit offen.
		let wfd;
		try {
			wfd = fs.openSync(dev, fs.constants.O_RDWR | fs.constants.O_NOCTTY);
		} catch (e) {
			return openFailed(dev, e.message);
		}
		try {
			execFileSync("stty", ["-F", dev, "raw", "-echo", "-echoe", "-echok", "-echoctl", "-echoke", "-ixon", "-ixoff", "-crtscts", "clocal"], { stdio: "ignore" });
			const mode = execFileSync("stty", ["-F", dev, "-a"], { encoding: "utf8" });
			const bad = ["echo", "icanon", "opost", "isig"].filter((f) => new RegExp(`(^|\\s)${f}(\\s|$)`).test(mode));
			if (bad.length) log(`Warnung: ${dev} ist nicht roh eingestellt (${bad.join(", ")} noch aktiv).`);
		} catch (e) {
			try { fs.closeSync(wfd); } catch {}
			return openFailed(dev, "Einstellen mit stty fehlgeschlagen (" + e.message.split("\n")[0] + ")");
		}
		lastOpenError = "";
		const rs = fs.createReadStream(dev, { fd: wfd, autoClose: false, highWaterMark: 65536 });

		const L = {
			dev,
			started: false,
			queue: [],
			seq: Math.floor(Math.random() * 250) + 1,
			waiting: null, // { seq, sentAt, tries }
			lastRx: Date.now(),
			lastTouchSeq: -1,
			writing: Promise.resolve(),
			closed: false,
			send(type, payload, blit = null) {
				this.queue.push({ type, payload, blit });
				pump();
			},
		};

		const write = (buf) => {
			if (L.closed) return;
			L.writing = L.writing.then(
				() => new Promise((resolve) => fs.write(wfd, buf, (err) => { if (err) close("Schreibfehler: " + err.code); resolve(); }))
			);
		};

		function pump() {
			if (L.closed || !L.queue.length) return;
			const now = Date.now();
			const head = L.queue[0];
			// Erst wiederholen, wenn das Navi sicher fertig ist: Übertragung (mit mindestens 3 KB/s
			// gerechnet) plus 1,5 s, die das Navi auf angefangene Rahmen wartet
			const wait = 2500 + head.payload.length / 3;
			if (L.waiting && now - L.waiting.sentAt < wait) return;
			if (!L.waiting) {
				L.seq = L.seq >= 255 ? 1 : L.seq + 1;
				L.waiting = { seq: L.seq, sentAt: now, tries: 0 };
			} else {
				L.waiting.sentAt = now;
				if (++L.waiting.tries > 30) return close("keine Antwort");
			}
			write(buildFrame(head.type, L.waiting.seq, head.payload));
		}

		function onFrame(f) {
			L.lastRx = Date.now();
			if (f.type === MSG_ACK) {
				if (L.waiting && f.payload[0] === L.waiting.seq) {
					const done = L.queue.shift();
					L.waiting = null;
					if (done.type === MSG_START) log("Navi hat die Sitzung bestätigt, zeichne Tasten …");
					if (done.blit) {
						applyBlit(L.acked, L.valid, renderer.width, done.blit);
						L.sentBytes += done.payload.length;
					}
					if (!L.queue.length && !L.complete && L.valid.every((v) => v)) {
						L.complete = true;
						log(`Ganzes Bild übertragen: ${Math.round(L.sentBytes / 1024)} KB in ${Date.now() - L.startedAt} ms.`);
					}
					if (L.queue.length) pump();
				}
				return;
			}
			if (f.type === MSG_HELLO) {
				// Navi (neu) gestartet: Sitzung beginnen und alles neu zeichnen
				const W = f.payload.readUInt16LE(1), H = f.payload.readUInt16LE(3);
				if (!renderer || renderer.width !== W || renderer.height !== H) renderer = createRenderer(W, H);
				releaseAll();
				L.queue = [];
				L.waiting = null;
				L.acked = new Uint16Array(W * H);
				L.valid = new Uint8Array(W * H); // noch nichts bekannt: alles senden
				L.complete = false;
				L.sentBytes = 0;
				L.startedAt = Date.now();
				L.started = true;
				L.lastTouchSeq = -1;
				log(`Navi verbunden (${W}×${H}) über ${dev}.`);
				L.send(MSG_START, Buffer.alloc(0));
				state = ctx.getState();
				setTimeout(renderNow, 0);
				return;
			}
			write(buildFrame(MSG_ACK, 0, Buffer.from([f.seq])));
			if (f.type === MSG_TOUCH && L.started) {
				if (f.seq === L.lastTouchSeq) return; // Wiederholung
				L.lastTouchSeq = f.seq;
				onTouch(f.payload[0], f.payload.readUInt16LE(1), f.payload.readUInt16LE(3));
			}
		}

		const parse = createParser(onFrame);
		rs.on("data", parse);
		rs.on("error", (e) => close("Lesefehler: " + e.code));
		rs.on("close", () => close("getrennt"));

		const timer = setInterval(() => {
			if (L.closed) return;
			pump();
			if (L.started && !L.queue.length && Date.now() - L.lastRx > 1000) L.send(MSG_PING, Buffer.alloc(0));
			if (L.started && Date.now() - L.lastRx > 12000) {
				L.started = false;
				releaseAll();
				log("Navi antwortet nicht mehr – warte auf neue Anmeldung.");
			}
		}, 250);

		function close(reason) {
			if (L.closed) return;
			L.closed = true;
			clearInterval(timer);
			releaseAll();
			try { rs.destroy(); } catch {}
			try { fs.closeSync(wfd); } catch {}
			if (link === L) link = null;
			log(`Verbindung zu ${dev} beendet (${reason}).`);
		}
		L.close = close;
		log(`${dev} geöffnet, warte auf das Navi …`);
		return L;
	}

	// USB-Seriell-Geräte des „ipaq“-Treibers suchen (Windows-CE-Geräte im ActiveSync-Modus)
	function findDevice() {
		// Für andere Treiber oder Tests: Gerät fest vorgeben
		const forced = process.env.HANDYDECK_NAVI_DEV;
		if (forced) return fs.existsSync(forced) ? forced : null;
		let names = [];
		try { names = fs.readdirSync("/sys/class/tty").filter((n) => n.startsWith("ttyUSB")); } catch { return null; }
		for (const n of names) {
			try {
				const driver = path.basename(fs.realpathSync(`/sys/class/tty/${n}/device/driver`));
				if (driver === "ipaq") return `/dev/${n}`;
			} catch {}
		}
		return null;
	}

	const scan = setInterval(() => {
		if (link) return;
		const dev = findDevice();
		if (dev) link = openLink(dev);
	}, 2000);
	scan.unref();

	function stop() {
		clearInterval(scan);
		if (link) link.close("Plugin beendet");
	}

	return { client, onMessage, handlePage, stop };
};

// Für Tests
module.exports._internal = { buildFrame, createParser, rleEncode, blitPayload, diffRects, crc16 };
