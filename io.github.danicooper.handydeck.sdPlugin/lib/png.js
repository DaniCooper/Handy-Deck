// Kleiner PNG-Decoder/-Encoder ohne Abhängigkeiten (nur zlib aus Node).
// Liefert RGBA-Pixel (Uint8Array, 4 Byte pro Pixel). Unterstützt alle Farbtypen,
// Bittiefen 1–16, Transparenz (tRNS) und Interlacing (Adam7).
"use strict";

const zlib = require("zlib");

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isPng(buf) {
	return buf && buf.length > 8 && buf.subarray(0, 8).equals(SIGNATURE);
}

function paeth(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decode(buf) {
	if (!isPng(buf)) throw new Error("Kein PNG");
	let off = 8;
	let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
	let palette = null, trns = null;
	const idat = [];
	while (off + 8 <= buf.length) {
		const len = buf.readUInt32BE(off);
		const name = buf.toString("latin1", off + 4, off + 8);
		const data = buf.subarray(off + 8, off + 8 + len);
		off += 12 + len;
		if (name === "IHDR") {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			depth = data[8];
			type = data[9];
			interlace = data[12];
		} else if (name === "PLTE") palette = data;
		else if (name === "tRNS") trns = data;
		else if (name === "IDAT") idat.push(data);
		else if (name === "IEND") break;
	}
	if (!width || !height || width > 4096 || height > 4096) throw new Error("PNG-Größe ungültig");
	const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
	if (!channels) throw new Error("PNG-Farbtyp unbekannt");
	const raw = zlib.inflateSync(Buffer.concat(idat));
	const out = new Uint8Array(width * height * 4);
	const bpp = Math.max(1, (channels * depth) >> 3); // Bytes pro Pixel für den Filter

	let pos = 0;
	const passes = interlace
		? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
		: [[0, 0, 1, 1]];
	const max = (1 << depth) - 1;

	for (const [x0, y0, dx, dy] of passes) {
		const pw = Math.ceil((width - x0) / dx);
		const ph = Math.ceil((height - y0) / dy);
		if (pw <= 0 || ph <= 0) continue;
		const stride = Math.ceil((pw * channels * depth) / 8);
		let prev = new Uint8Array(stride);
		for (let row = 0; row < ph; row++) {
			const filter = raw[pos++];
			const line = new Uint8Array(raw.subarray(pos, pos + stride));
			pos += stride;
			for (let i = 0; i < stride; i++) {
				const a = i >= bpp ? line[i - bpp] : 0;
				const b = prev[i];
				const c = i >= bpp ? prev[i - bpp] : 0;
				if (filter === 1) line[i] = (line[i] + a) & 255;
				else if (filter === 2) line[i] = (line[i] + b) & 255;
				else if (filter === 3) line[i] = (line[i] + ((a + b) >> 1)) & 255;
				else if (filter === 4) line[i] = (line[i] + paeth(a, b, c)) & 255;
			}
			prev = line;
			const y = y0 + row * dy;
			for (let col = 0; col < pw; col++) {
				const x = x0 + col * dx;
				const sample = (ch) => {
					if (depth === 8) return line[col * channels + ch];
					if (depth === 16) return line[(col * channels + ch) * 2]; // oberes Byte reicht
					const bit = (col * channels + ch) * depth;
					const v = (line[bit >> 3] >> (8 - depth - (bit & 7))) & max;
					return type === 3 ? v : Math.round((v * 255) / max);
				};
				const o = (y * width + x) * 4;
				let r, g, bl, al = 255;
				if (type === 0) {
					r = g = bl = sample(0);
					if (trns && trns.length >= 2) {
						const raw16 = depth === 16 ? (line[col * 2] << 8) | line[col * 2 + 1] : null;
						const t = trns.readUInt16BE(0);
						if (raw16 !== null ? raw16 === t : sample(0) === (depth === 8 ? t : Math.round((t * 255) / max))) al = 0;
					}
				} else if (type === 2) {
					r = sample(0); g = sample(1); bl = sample(2);
					if (trns && trns.length >= 6 && depth === 8 && r === trns[1] && g === trns[3] && bl === trns[5]) al = 0;
				} else if (type === 3) {
					const idx = sample(0);
					r = palette ? palette[idx * 3] : 0;
					g = palette ? palette[idx * 3 + 1] : 0;
					bl = palette ? palette[idx * 3 + 2] : 0;
					if (trns && idx < trns.length) al = trns[idx];
				} else if (type === 4) {
					r = g = bl = sample(0); al = sample(1);
				} else {
					r = sample(0); g = sample(1); bl = sample(2); al = sample(3);
				}
				out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = al;
			}
		}
	}
	return { width, height, data: out };
}

// ---------- Encoder (für Testbilder und Vorschau) ----------
const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(name, data) {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(data.length, 0);
	head.write(name, 4, "latin1");
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
	return Buffer.concat([head, data, crc]);
}

// rgba: Uint8Array mit 4 Byte pro Pixel
function encode(width, height, rgba) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const raw = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (width * 4 + 1)] = 0;
		Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
	}
	return Buffer.concat([SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

module.exports = { decode, encode, isPng };
