// Starthilfe: startet Sunshine über /sunshine?t=<Zugangscode>, falls es nicht läuft,
// und gibt den Zustand als Text zurück. Läuft Sunshine schon, passiert nichts.
"use strict";

const { execFile } = require("child_process");
const fs = require("fs");
const net = require("net");

const SUNSHINE_PORT = 47989;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Führt ein Programm aus (aus einem Flatpak heraus auf dem Host) und wirft nie einen Fehler
function run(cmd, args, timeout = 15000) {
	if (fs.existsSync("/.flatpak-info")) {
		args = ["--host", cmd, ...args];
		cmd = "flatpak-spawn";
	}
	const env = { ...process.env };
	if (!env.XDG_RUNTIME_DIR && process.getuid) env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`;
	return new Promise((resolve) => {
		execFile(cmd, args, { encoding: "utf8", timeout, env }, (err, stdout, stderr) => {
			resolve({ ok: !err, out: `${stdout || ""}${stderr || ""}`.trim() || (err ? (err.killed ? `Keine Antwort nach ${timeout / 1000} Sekunden.` : err.message) : "") });
		});
	});
}

function listening() {
	return new Promise((resolve) => {
		const s = net.connect({ host: "127.0.0.1", port: SUNSHINE_PORT, timeout: 1000 });
		const done = (v) => {
			s.destroy();
			resolve(v);
		};
		s.on("connect", () => done(true));
		s.on("error", () => done(false));
		s.on("timeout", () => done(false));
	});
}

// Name des Sunshine-Dienstes, oder undefined
async function findUnit() {
	const units = await run("systemctl", ["--user", "list-unit-files", "--no-legend", "--type=service"]);
	const names = units.out
		.split("\n")
		.map((l) => l.trim().split(/\s+/))
		.filter(([n, state]) => /sunshine/i.test(n || "") && !/@\.service$/.test(n) && state !== "masked")
		.map(([n]) => n);
	return names.find((n) => n === "sunshine.service") || names[0];
}

async function start() {
	if (process.platform !== "linux") return "Nur unter Linux verfügbar.";
	if (await listening()) return "Sunshine läuft bereits.";

	const lines = [];
	let unit = await findUnit();

	await run("pkill", ["-9", "-x", "sunshine"]); // hängende Reste beenden
	if (unit) {
		await run("systemctl", ["--user", "reset-failed", unit]);
		const r = await run("systemctl", ["--user", "restart", unit]);
		lines.push(`Dienst ${unit}: ${r.ok ? "gestartet" : "Fehler – " + r.out}`);
	} else {
		unit = "handydeck-sunshine.service";
		await run("systemctl", ["--user", "reset-failed", unit]);
		const r = await run("systemd-run", ["--user", "--collect", `--unit=${unit}`, "sunshine"]);
		lines.push(`Kein Dienst gefunden, direkt gestartet: ${r.ok ? "ok" : "Fehler – " + r.out}`);
	}

	let up = false;
	for (let i = 0; i < 15 && !up; i++) {
		await sleep(1000);
		up = await listening();
	}
	lines.unshift(up ? "Sunshine läuft wieder." : "Sunshine läuft NICHT.");
	if (!up) {
		lines.push("", "--- Sitzungen ---", (await run("loginctl", ["list-sessions", "--no-pager"])).out);
		lines.push("", "--- Protokoll ---", (await run("journalctl", ["--user", "-u", unit, "-n", "40", "--no-pager", "-o", "cat"])).out);
	}
	return lines.join("\n");
}

// Mehrere gleichzeitige Aufrufe teilen sich einen Startversuch
let running = null;
module.exports = () => (running ||= start().catch((e) => "Fehler: " + e.message).finally(() => (running = null)));

// Für die Taste auf dem Deck: true, wenn Sunshine hier startbar wäre, aber nicht läuft
module.exports.isDown = async () => process.platform === "linux" && !(await listening());
module.exports.run = run;
module.exports.findUnit = findUnit;
