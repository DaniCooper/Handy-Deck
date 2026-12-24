// PC über das Deck ausschalten (nur Linux) und vorher sagen, wie er danach wieder hochkommt
"use strict";

const fs = require("fs");
const path = require("path");
const { run, findUnit } = require("./sunshine-start.js");

const read = (f) => {
	try {
		return fs.readFileSync(f, "utf8");
	} catch {
		return null;
	}
};
const confDir = (d) => {
	try {
		return fs.readdirSync(d).filter((f) => f.endsWith(".conf")).sort().map((f) => path.join(d, f));
	} catch {
		return [];
	}
};

// true = automatische Anmeldung, false = Anmeldebildschirm, null = unbekannt
// root dient nur zum Testen
function autologin(root = "") {
	let dm;
	try {
		dm = path.basename(fs.readlinkSync(`${root}/etc/systemd/system/display-manager.service`), ".service");
	} catch {
		return null;
	}
	if (dm !== "sddm" && dm !== "plasmalogin") return null;
	const files = [
		...confDir(`${root}/usr/lib/${dm}/${dm}.conf.d`),
		...confDir(`${root}/usr/lib/${dm}.conf.d`),
		...confDir(`${root}/etc/${dm}.conf.d`),
		`${root}/etc/${dm}.conf`,
	];
	let user = "";
	for (const f of files) {
		if (!fs.existsSync(f)) continue;
		const text = read(f);
		if (text === null) return null; // vorhanden, aber nicht lesbar
		let section = "";
		for (const line of text.split("\n")) {
			const s = line.match(/^\s*\[(.+)\]/);
			if (s) section = s[1].toLowerCase();
			const m = line.match(/^\s*User\s*=\s*(.*?)\s*$/i);
			if (section === "autologin" && m) user = m[1];
		}
	}
	return user !== "";
}

async function info() {
	if (process.platform !== "linux") return { available: false };
	const unit = await findUnit();
	const state = unit ? (await run("systemctl", ["--user", "is-enabled", unit])).out : "";
	return { available: true, autologin: autologin(), sunshine: unit ? /^(enabled|static|alias)/.test(state) : null };
}

async function off() {
	if (process.platform !== "linux") return { ok: false, out: "Nur unter Linux verfügbar." };
	// Ohne --no-ask-password würde eine Passwortabfrage am PC-Bildschirm erscheinen, die hier niemand sieht
	return run("systemctl", ["--no-ask-password", "poweroff"]);
}

module.exports = { info, off, autologin };
