// Zustandsbericht für /diagnose?t=<Zugangscode>. Liest nur, ändert nichts.
"use strict";

const { run, findUnit } = require("./sunshine-start.js");
const { autologin } = require("./power.js");

module.exports = async function diagnose() {
	if (process.platform !== "linux") return "Nur unter Linux verfügbar.";
	const unit = await findUnit();
	const steps = [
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
		steps.push(["Sunshine-Protokoll", "journalctl", ["--user", "-u", unit, "-n", "40", "--no-pager", "-o", "cat"]]);
	}
	const results = await Promise.all(steps.map(([, cmd, args]) => run(cmd, args, 8000)));
	const auto = autologin();
	return [
		`Automatische Anmeldung: ${auto === null ? "unbekannt" : auto ? "ja" : "NEIN"}`,
		`Sunshine-Dienst: ${unit || "keiner gefunden"}`,
		...steps.map(([title], i) => `\n--- ${title} ---\n${results[i].out || "(leer)"}`),
	].join("\n");
};
