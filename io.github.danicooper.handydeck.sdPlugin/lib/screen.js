// Holt die eigene Desktop-Sitzung zurück in den Vordergrund, wenn der PC auf eine andere
// Konsole (tty) gewechselt hat, und startet danach Sunshine.
// Der Besitzer meldet sich dafür mit seinem Passwort bei sudo an. Es geht nur über die
// Standardeingabe an sudo, wird nicht gespeichert oder protokolliert und nur über Tailscale
// oder vom PC selbst angenommen. Ausgeführt wird ausschließlich "loginctl activate <Sitzung>"
// oder, über den Knopf „SSH einschalten“, "systemctl enable --now sshd".
"use strict";

const { spawn } = require("child_process");
const net = require("net");
const startSunshine = require("./sunshine-start.js");
const { run } = startSunshine;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Tailscale (100.64.0.0/10, verschlüsselt) oder der PC selbst – nicht das offene Heimnetz
function trusted(addr) {
	const a = String(addr || "").replace(/^::ffff:/, "");
	const m = a.match(/^100\.(\d+)\./);
	return a === "127.0.0.1" || a === "::1" || (!!m && +m[1] >= 64 && +m[1] <= 127);
}

async function sessionId() {
	const { out } = await run("loginctl", ["show-user", String(process.getuid()), "-p", "Display", "--value"], 8000);
	return /^\w+$/.test(out) ? out : null;
}

const isActive = async (id) => (await run("loginctl", ["show-session", id, "-p", "Active", "--value"], 8000)).out === "yes";

function sudo(command, password) {
	return new Promise((resolve) => {
		const p = spawn("sudo", ["-k", "-S", "-p", "", ...command], { stdio: ["pipe", "ignore", "pipe"] });
		let err = "";
		const timer = setTimeout(() => p.kill(), 20000);
		p.stderr.on("data", (d) => (err += d));
		p.stdin.on("error", () => {});
		p.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, out: e.message }); });
		p.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, out: err.trim() }); });
		p.stdin.end(password + "\n");
	});
}

async function bringBack(password) {
	if (process.platform !== "linux") return "Nur unter Linux verfügbar.";
	const id = await sessionId();
	if (!id) return "Keine Desktop-Sitzung gefunden.";
	if (!(await isActive(id))) {
		if (!password) return "Bitte das Passwort eingeben.";
		const r = await sudo(["loginctl", "activate", id], password);
		if (!r.ok) return "Hat nicht geklappt:\n" + (r.out || "unbekannter Fehler");
		let ok = false;
		for (let i = 0; i < 6 && !ok; i++) {
			await sleep(500);
			ok = await isActive(id);
		}
		if (!ok) return "Befehl ausgeführt, der Desktop ist aber noch nicht im Vordergrund.";
		await sleep(1500);
	}
	return "Desktop ist im Vordergrund.\n\n" + (await startSunshine());
}

const sshOpen = () =>
	new Promise((resolve) => {
		const s = net.connect({ host: "127.0.0.1", port: 22, timeout: 1000 });
		const done = (v) => { s.destroy(); resolve(v); };
		s.on("connect", () => done(true));
		s.on("error", () => done(false));
		s.on("timeout", () => done(false));
	});

async function enableSsh(password) {
	if (process.platform !== "linux") return "Nur unter Linux verfügbar.";
	if (!password) return "Bitte das Passwort eingeben.";
	const r = await sudo(["systemctl", "enable", "--now", "sshd"], password);
	if (!r.ok) return "Hat nicht geklappt:\n" + (r.out || "unbekannter Fehler");
	await sleep(1000);
	return (await sshOpen()) ? "SSH ist eingeschaltet." : "Befehl ausgeführt, SSH antwortet aber nicht auf Port 22.";
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function page(body) {
	return `<!DOCTYPE html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>PC-Hilfe</title><style>
body{margin:0 auto;max-width:480px;padding:32px 20px;background:#111;color:#eee;font:17px/1.5 system-ui,sans-serif}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.45 ui-monospace,monospace}
input,button{box-sizing:border-box;width:100%;padding:14px;margin-top:12px;border-radius:12px;border:1px solid #555;font:inherit}
input{background:#222;color:#fff}button{background:#ffb300;color:#111;font-weight:700}
</style><h2>PC-Hilfe</h2>${body}</html>`;
}

const form = (action) => page(`<p>Passwort eingeben und einen Knopf antippen, bitte nur einmal. Es kann bis zu 30 Sekunden dauern.</p>
<p>Linux verlangt dafür dein Anmeldepasswort vom PC. Es wird nur an sudo auf deinem PC übergeben und nicht gespeichert.</p>
<form method="post" action="${esc(action)}">
<input type="password" name="p" placeholder="Passwort vom PC" autocomplete="off" autocapitalize="off" autocorrect="off" required>
<button name="do" value="ssh">SSH einschalten</button>
<button name="do" value="screen">Desktop zurückholen</button></form>`);

const result = (text) => page(`<pre>${esc(text)}</pre>`);

module.exports = { trusted, bringBack, enableSsh, form, result };
