// Ende-zu-Ende-Test (aus navi/test/run.sh): navi.js (PC-Seite) <-> Simulator mit proto.c (Navi-Seite) über ein Pseudo-Terminal
const path = require("path");
const P = path.join(__dirname, "../../io.github.danicooper.handydeck.sdPlugin") + "/";
const SIM = path.join(__dirname, "sim");
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const png = require(P + "lib/png.js");
const { createRenderer, rgb565ToRgba } = require(P + "lib/navi-render.js");
const loss = process.argv[2] || "0";

const socat = spawn("socat", ["-d", "-d", "pty,raw,echo=0,link=/tmp/naviA", "pty,raw,echo=0,link=/tmp/naviB"]);
setTimeout(run, 800);

function icon(k) {
	const s = 72, d = new Uint8Array(s * s * 4);
	for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
		const o = (y * s + x) * 4;
		d[o] = (k * 70) % 256; d[o + 1] = 90 + ((x + y) % 120); d[o + 2] = 220 - k * 15; d[o + 3] = Math.hypot(x - 36, y - 36) < 33 ? 255 : 0;
	}
	return "data:image/png;base64," + png.encode(s, s, d).toString("base64");
}
const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#e33"/></svg>');

function run() {
	process.env.HANDYDECK_NAVI_DEV = "/tmp/naviA";
	const images = Array(72).fill(null);
	[0, 3, 8].forEach((i) => (images[i] = icon(i)));
	images[5] = svg;
	[24, 25, 30, 47].forEach((i) => (images[i] = icon(i)));
	const look = { bg: "gradient", color1: "#0b0b0f", color2: "#1d2333", angle: 135, radius: 16, gap: 10, empty: "glass", shadow: true, nav: "arrows" };
	const state = { t: "state", rows: 4, columns: 6, pages: 3, pageMeta: [], images, bright: 100, look };
	const presses = [];
	const navi = require(P + "navi.js")({
		log: (...a) => console.log("  plugin:", ...a),
		getState: () => state,
		pressKey: (p, down) => presses.push(`${down ? "down" : "up"} ${p}`),
		bgPath: "/nonexistent",
		pageIconPath: () => "/nonexistent",
	});
	const R = createRenderer(480, 272);
	const L = R.layout({ ...state, page: 0 });
	const k3 = L.keys[3];
	const tap = (r, d, u) => `${Math.round(r.x + r.w / 2)},${Math.round(r.y + r.h / 2)},${d},${u}`;
	// 1. Taste 3 auf Seite 1 drücken, 2. auf „weiter“ tippen, 3. Taste 0 auf Seite 2 (= Position 24)
	const args = ["/tmp/naviB", "/tmp/fb.raw", Number(loss) > 0 ? "30" : "14", loss, tap(k3, 3000, 3400), tap(L.next, 5000, 5300), tap(L.keys[0], 7500, 7900)];
	const t0 = Date.now();
	const sim = spawn(SIM, args, { stdio: ["ignore", "pipe", "inherit"] });
	setTimeout(() => navi.onMessage({ t: "img", p: 31, i: icon(31) }), 9000); // Live-Änderung während der Sitzung
	sim.stdout.on("data", (d) => process.stdout.write("  sim: " + d));
	sim.on("exit", () => {
		console.log("  Tasten an OpenDeck:", presses.join(", "));
		const raw = fs.readFileSync("/tmp/fb.raw");
		const got = new Uint16Array(raw.buffer, raw.byteOffset, raw.length / 2);
		fs.writeFileSync("/tmp/navi-sim.png", png.encode(480, 272, rgb565ToRgba(got)));
		// Erwartet: Seite 2, nichts gedrückt
		const dec = (s) => (s ? png.decode(Buffer.from(s.split(",")[1], "base64")) : null);
		const imgs = Array.from({ length: 24 }, (_, i) => dec(images[24 + i]));
		const exp = R.render({ ...state, page: 1, pressed: null, images: imgs, pageIcons: [] });
		let diff = 0;
		for (let i = 0; i < exp.length; i++) if (exp[i] !== got[i]) diff++;
		console.log(`  Pixel abweichend vom Erwartungsbild: ${diff} von ${exp.length}`);
		const ok = presses.join(",") === "down 3,up 3,down 24,up 24" && diff === 0;
		console.log(ok ? "TEST OK" : "TEST FEHLGESCHLAGEN", `(${Date.now() - t0} ms, Verlust ${loss}%)`);
		navi.stop();
		socat.kill();
		process.exit(ok ? 0 : 1);
	});
}
