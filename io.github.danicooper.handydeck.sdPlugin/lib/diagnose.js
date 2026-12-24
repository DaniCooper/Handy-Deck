// Zustandsbericht für /diagnose?t=<Zugangscode>. Liest nur, ändert nichts.
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { run, findUnit } = require("./sunshine-start.js");
const { autologin } = require("./power.js");

// Ende der eigenen Protokolldatei von Sunshine (normal installiert oder als Flatpak)
function sunshineLog() {
	const files = [
		".config/sunshine/sunshine.log",
		".var/app/dev.lizardbyte.app.Sunshine/config/sunshine/sunshine.log",
	].map((f) => path.join(os.homedir(), f));
	const parts = [];
	for (const f of files) {
		try {
			const time = fs.statSync(f).mtime.toLocaleString("de-DE");
			parts.push(`${f} (${time})\n` + fs.readFileSync(f, "utf8").trim().split("\n").slice(-45).join("\n"));
		} catch {}
	}
	return parts.join("\n\n") || "(keine Protokolldatei gefunden)";
}

// Programme, die im Kernel festhängen (Zustand D), und alles rund um Sunshine
async function processes() {
	const { out } = await run("ps", ["-eo", "pid,stat,etime,wchan:24,args"], 8000);
	return out
		.split("\n")
		.filter((l, i) => i === 0 || /^\s*\d+\s+D/.test(l) || (/sunshine/i.test(l) && !/journalctl|systemctl/.test(l)))
		.map((l) => l.slice(0, 160))
		.slice(0, 25)
		.join("\n");
}

module.exports = async function diagnose() {
	if (process.platform !== "linux") return "Nur unter Linux verfügbar.";
	const unit = await findUnit();
	const session = (await run("loginctl", ["show-user", String(process.getuid()), "-p", "Display", "--value"], 8000)).out;
	const steps = [
		["Desktop-Sitzung", "loginctl", ["show-session", session, "-p", "Active", "-p", "State", "-p", "Type", "-p", "Desktop", "-p", "LockedHint", "-p", "Timestamp"]],
		["Systemstart", "uptime", ["-s"]],
		["Grafikkarte", "nvidia-smi", ["--query-gpu=name,driver_version,utilization.gpu,memory.used,memory.total", "--format=csv"]],
		["Kernel-Fehler", "journalctl", ["-k", "-b", "-p", "3", "-n", "20", "--no-pager", "-o", "short"]],
		["AnyDesk-ID", "anydesk", ["--get-id"]],
		["AnyDesk-Status", "anydesk", ["--get-status"]],
		["AnyDesk-Prozesse (leer = läuft nicht)", "pgrep", ["-ax", "anydesk"]],
		["Laufzeit und Last", "uptime", []],
		["Sitzungen", "loginctl", ["list-sessions", "--no-pager"]],
		["Was das Ausschalten blockiert", "systemd-inhibit", ["--list", "--no-pager"]],
		["Laufende Aufträge", "systemctl", ["list-jobs", "--no-pager"]],
		["Systemzustand", "systemctl", ["is-system-running"]],
		["Fehlgeschlagen (System)", "systemctl", ["--failed", "--no-legend", "--no-pager"]],
		["Fehlgeschlagen (Benutzer)", "systemctl", ["--user", "--failed", "--no-legend", "--no-pager"]],
		["Speicherplatz", "df", ["-h", "/", "/home"]],
		["Arbeitsspeicher", "free", ["-h"]],
	];
	if (unit) {
		steps.push(["Sunshine-Status", "systemctl", ["--user", "status", unit, "-n", "0", "--no-pager"]]);
		steps.push(["Sunshine-Protokoll", "journalctl", ["--user", "-u", unit, "-n", "8", "--no-pager", "-o", "short"]]);
	}
	const procs = await processes();
	const results = await Promise.all(steps.map(([, cmd, args]) => run(cmd, args, 8000)));
	const auto = autologin();
	return [
		`Automatische Anmeldung: ${auto === null ? "unbekannt" : auto ? "ja" : "NEIN"}`,
		`Sunshine-Dienst: ${unit || "keiner gefunden"}`,
		`\n=== Sunshine-Protokolldatei ===\n${sunshineLog()}`,
		`\n=== Prozesse ===\n${procs}`,
		...steps.map(([title], i) => `\n--- ${title} ---\n${results[i].out || "(leer)"}`),
	].join("\n");
};
