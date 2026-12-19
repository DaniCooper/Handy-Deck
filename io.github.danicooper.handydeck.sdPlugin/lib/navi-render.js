// Zeichnet die Handy-Deck-Oberfläche als Bild für kleine Displays (z. B. Navi mit 480×272).
// Nachbau von web/index.html + web/look.css: gleiches Raster, gleiche Abstände, Ecken,
// Hintergrund, leere Tasten, Schatten, Seitenpfeile/-punkte oder Seitenzahlen, Helligkeit.
// Ohne Abhängigkeiten; Ausgabe als RGB565 (Uint16Array).
"use strict";

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function hexToRgb(hex) {
	const n = parseInt((hex || "#000000").slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// 5×7-Ziffern für die Seitenzahlen
const DIGITS = {
	0: ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
	1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
	2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
	3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
	4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
	5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
	6: ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
	7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
	8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
	9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
};

// Signierter Abstand eines Punkts zu einem Rechteck mit runden Ecken (negativ = innen)
function sdRoundRect(px, py, r, rad) {
	const hw = r.w / 2, hh = r.h / 2;
	const qx = Math.abs(px - (r.x + hw)) - (hw - rad);
	const qy = Math.abs(py - (r.y + hh)) - (hh - rad);
	const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
	return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - rad;
}

function distToSegment(px, py, ax, ay, bx, by) {
	const dx = bx - ax, dy = by - ay;
	const t = clamp01(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1));
	const cx = ax + t * dx - px, cy = ay + t * dy - py;
	return Math.sqrt(cx * cx + cy * cy);
}

function createRenderer(W, H) {
	const buf = new Float32Array(W * H * 3);

	function blend(x, y, r, g, b, a) {
		if (a <= 0 || x < 0 || y < 0 || x >= W || y >= H) return;
		const o = (y * W + x) * 3;
		if (a >= 1) {
			buf[o] = r; buf[o + 1] = g; buf[o + 2] = b;
			return;
		}
		buf[o] += (r - buf[o]) * a;
		buf[o + 1] += (g - buf[o + 1]) * a;
		buf[o + 2] += (b - buf[o + 2]) * a;
	}

	function bounds(x, y, w, h, pad = 1) {
		return [Math.max(0, Math.floor(x - pad)), Math.max(0, Math.floor(y - pad)),
			Math.min(W, Math.ceil(x + w + pad)), Math.min(H, Math.ceil(y + h + pad))];
	}

	// ---------- Grundformen ----------
	function fillRoundRect(rect, rad, [r, g, b], alpha) {
		const [x0, y0, x1, y1] = bounds(rect.x, rect.y, rect.w, rect.h);
		for (let y = y0; y < y1; y++)
			for (let x = x0; x < x1; x++) blend(x, y, r, g, b, alpha * clamp01(0.5 - sdRoundRect(x + 0.5, y + 0.5, rect, rad)));
	}

	// Rahmen innen (wie box-shadow: inset 0 0 0 <width>)
	function ringRoundRect(rect, rad, width, [r, g, b], alpha) {
		const [x0, y0, x1, y1] = bounds(rect.x, rect.y, rect.w, rect.h);
		for (let y = y0; y < y1; y++)
			for (let x = x0; x < x1; x++) {
				const d = sdRoundRect(x + 0.5, y + 0.5, rect, rad);
				const cov = clamp01(0.5 - d) - clamp01(0.5 - d - width);
				blend(x, y, r, g, b, alpha * cov);
			}
	}

	function shadowRoundRect(rect, rad, offY, blur, alpha) {
		const s = { x: rect.x, y: rect.y + offY, w: rect.w, h: rect.h };
		const [x0, y0, x1, y1] = bounds(s.x, s.y, s.w, s.h, blur * 1.5);
		const k = Math.max(0.5, blur / 2.5);
		for (let y = y0; y < y1; y++)
			for (let x = x0; x < x1; x++) {
				const d = sdRoundRect(x + 0.5, y + 0.5, s, rad);
				blend(x, y, 0, 0, 0, alpha / (1 + Math.exp(d / k)));
			}
	}

	function fillCircle(cx, cy, rad, color, alpha) {
		fillRoundRect({ x: cx - rad, y: cy - rad, w: rad * 2, h: rad * 2 }, rad, color, alpha);
	}

	function strokePolyline(pts, width, [r, g, b], alpha, offY = 0) {
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const [x, y] of pts) {
			minX = Math.min(minX, x); minY = Math.min(minY, y + offY);
			maxX = Math.max(maxX, x); maxY = Math.max(maxY, y + offY);
		}
		const [x0, y0, x1, y1] = bounds(minX, minY, maxX - minX, maxY - minY, width);
		for (let y = y0; y < y1; y++)
			for (let x = x0; x < x1; x++) {
				let d = Infinity;
				for (let i = 0; i + 1 < pts.length; i++)
					d = Math.min(d, distToSegment(x + 0.5, y + 0.5 - offY, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]));
				blend(x, y, r, g, b, alpha * clamp01(width / 2 - d + 0.5));
			}
	}

	// Bild (RGBA) „cover“ in ein Rechteck mit runden Ecken einpassen
	function drawImage(img, rect, rad, brightness = 1, fit = "cover") {
		const scale = fit === "cover" ? Math.max(rect.w / img.width, rect.h / img.height) : Math.min(rect.w / img.width, rect.h / img.height);
		const dw = img.width * scale, dh = img.height * scale;
		const ox = rect.x + (rect.w - dw) / 2, oy = rect.y + (rect.h - dh) / 2;
		const [x0, y0, x1, y1] = bounds(rect.x, rect.y, rect.w, rect.h);
		const d = img.data, iw = img.width, ih = img.height;
		for (let y = y0; y < y1; y++)
			for (let x = x0; x < x1; x++) {
				const cov = rad >= 0 ? clamp01(0.5 - sdRoundRect(x + 0.5, y + 0.5, rect, rad)) : 1;
				if (cov <= 0) continue;
				// bilinear, vorab mit Alpha multipliziert
				const sx = (x + 0.5 - ox) / scale - 0.5, sy = (y + 0.5 - oy) / scale - 0.5;
				if (sx < -0.5 || sy < -0.5 || sx > iw - 0.5 || sy > ih - 0.5) continue;
				const xa = Math.max(0, Math.min(iw - 1, Math.floor(sx))), ya = Math.max(0, Math.min(ih - 1, Math.floor(sy)));
				const xb = Math.min(iw - 1, xa + 1), yb = Math.min(ih - 1, ya + 1);
				const fx = clamp01(sx - xa), fy = clamp01(sy - ya);
				let r = 0, g = 0, b = 0, a = 0;
				for (const [px, py, w] of [[xa, ya, (1 - fx) * (1 - fy)], [xb, ya, fx * (1 - fy)], [xa, yb, (1 - fx) * fy], [xb, yb, fx * fy]]) {
					const o = (py * iw + px) * 4;
					const pa = (d[o + 3] / 255) * w;
					r += d[o] * pa; g += d[o + 1] * pa; b += d[o + 2] * pa; a += pa;
				}
				if (a <= 0) continue;
				blend(x, y, (r / a) * brightness, (g / a) * brightness, (b / a) * brightness, a * cov);
			}
	}

	function drawNumber(text, cx, cy, height, color, alpha = 1) {
		const cell = height / 7;
		const totalW = text.length * 5 * cell + (text.length - 1) * cell;
		let x = cx - totalW / 2;
		const y = cy - height / 2;
		for (const ch of text) {
			const glyph = DIGITS[ch];
			if (glyph)
				for (let gy = 0; gy < 7; gy++)
					for (let gx = 0; gx < 5; gx++)
						if (glyph[gy][gx] === "1") fillRoundRect({ x: x + gx * cell, y: y + gy * cell, w: cell, h: cell }, 0, color, alpha);
			x += 6 * cell;
		}
	}

	// ---------- Aufbau ----------
	function layout(state) {
		const { rows, columns, pages } = state;
		const look = state.look || {};
		const paged = pages > 1;
		const mode = look.nav || "arrows";
		const navW = Math.min(120, Math.max(48, W * 0.1));
		const deck = { x: 0, y: 0, w: W, h: H };
		if (paged) {
			deck.x = navW;
			deck.w = W - 2 * navW;
			if (mode === "arrows") deck.h = H - 18;
		}
		const g = (look.gap === undefined ? 10 : look.gap) / 100;
		const size = Math.max(1, Math.floor(Math.min(deck.w / (columns + (columns + 1) * g), deck.h / (rows + (rows + 1) * g))));
		const gap = Math.floor(size * g);
		const gridW = columns * size + (columns - 1) * gap;
		const gridH = rows * size + (rows - 1) * gap;
		const gx = deck.x + Math.round((deck.w - gridW) / 2);
		const gy = deck.y + Math.round((deck.h - gridH) / 2);
		const keys = [];
		for (let i = 0; i < rows * columns; i++) {
			const r = Math.floor(i / columns), c = i % columns;
			keys.push({ x: gx + c * (size + gap), y: gy + r * (size + gap), w: size, h: size });
		}
		const side = Math.max(navW, (W - gridW) / 2);
		const out = { paged, mode, size, gap, keys, side };
		if (paged && mode === "arrows") {
			out.prev = { x: 0, y: H * 0.2, w: side, h: H * 0.6 };
			out.next = { x: W - side, y: H * 0.2, w: side, h: H * 0.6 };
		}
		if (paged && mode === "numbers") {
			const perSide = Math.max(1, Math.ceil(pages / 2));
			const numGap = Math.max(6, Math.min(14, H * 0.02));
			const num = Math.max(28, Math.min(64, side * 0.62, (H * 0.86 - (perSide - 1) * numGap) / perSide));
			const half = Math.ceil(pages / 2);
			out.nums = [];
			for (const [start, count, cx] of [[0, half, side / 2], [half, pages - half, W - side / 2]]) {
				const total = count * num + (count - 1) * numGap;
				for (let k = 0; k < count; k++)
					out.nums.push({ page: start + k, cx, cy: (H - total) / 2 + k * (num + numGap) + num / 2, r: num / 2 });
			}
		}
		return out;
	}

	function hitTest(state, x, y) {
		const L = layout(state);
		const inRect = (r) => r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
		// Tipps in die Lücke zwischen zwei Tasten zählen zur näheren Taste
		const pad = Math.ceil(L.gap / 2);
		for (let i = 0; i < L.keys.length; i++) {
			const k = L.keys[i];
			if (inRect({ x: k.x - pad, y: k.y - pad, w: k.w + 2 * pad, h: k.h + 2 * pad })) return { kind: "key", i };
		}
		if (inRect(L.prev)) return { kind: "prev" };
		if (inRect(L.next)) return { kind: "next" };
		if (L.nums) for (const n of L.nums) if ((x - n.cx) ** 2 + (y - n.cy) ** 2 <= (n.r + 4) ** 2) return { kind: "num", page: n.page };
		return null;
	}

	// ---------- Zeichnen ----------
	function background(look, bgImage) {
		if (look.bg === "image" && bgImage) {
			const d = bgImage.data;
			for (let i = 0, o = 0; i < W * H; i++, o += 4) {
				buf[i * 3] = d[o]; buf[i * 3 + 1] = d[o + 1]; buf[i * 3 + 2] = d[o + 2];
			}
			const dim = (look.dim || 0) / 100;
			if (dim > 0) for (let i = 0; i < buf.length; i++) buf[i] *= 1 - dim;
			return;
		}
		const c1 = hexToRgb(look.color1), c2 = hexToRgb(look.bg === "gradient" ? look.color2 : look.color1);
		const a = ((look.angle || 0) * Math.PI) / 180;
		const sx = Math.sin(a), sy = -Math.cos(a); // CSS: 0deg = nach oben
		const len = Math.abs(W * sx) + Math.abs(H * sy) || 1;
		for (let y = 0; y < H; y++)
			for (let x = 0; x < W; x++) {
				const t = clamp01(((x + 0.5 - W / 2) * sx + (y + 0.5 - H / 2) * sy) / len + 0.5);
				const o = (y * W + x) * 3;
				buf[o] = c1[0] + (c2[0] - c1[0]) * t;
				buf[o + 1] = c1[1] + (c2[1] - c1[1]) * t;
				buf[o + 2] = c1[2] + (c2[2] - c1[2]) * t;
			}
	}

	function render(state) {
		const look = state.look || {};
		const L = layout(state);
		background(look, state.bgImage);

		const radiusFor = (r) => Math.min(r.w, r.h) * ((look.radius === undefined ? 16 : look.radius) / 100);
		const pressedKey = state.pressed && state.pressed.kind === "key" ? state.pressed.i : -1;
		const keyRect = (i) => {
			const r = L.keys[i];
			if (i !== pressedKey) return r;
			const s = 0.92;
			return { x: r.x + (r.w * (1 - s)) / 2, y: r.y + (r.h * (1 - s)) / 2, w: r.w * s, h: r.h * s };
		};
		const em = Math.max(6, L.size / 8);

		if (look.shadow)
			for (let i = 0; i < L.keys.length; i++)
				if (state.images[i]) {
					const r = keyRect(i);
					shadowRoundRect(r, radiusFor(r), 0.35 * em, 1.1 * em, 0.55);
				}

		for (let i = 0; i < L.keys.length; i++) {
			const r = keyRect(i);
			const rad = radiusFor(r);
			const img = state.images[i];
			const bright = i === pressedKey ? 0.75 : 1;
			if (img && img.data) {
				drawImage(img, r, rad, bright);
			} else if (img) {
				// Bild noch nicht umgerechnet oder Format nicht lesbar
				fillRoundRect(r, rad, [30 * bright, 30 * bright, 36 * bright], 1);
			} else if (look.empty === "dark") {
				fillRoundRect(r, rad, [20 * bright, 20 * bright, 20 * bright], 1);
				ringRoundRect(r, rad, 1, [42, 42, 42], 1);
			} else if (look.empty === "glass") {
				fillRoundRect(r, rad, [255 * bright, 255 * bright, 255 * bright], 0.07);
				ringRoundRect(r, rad, 1, [255, 255, 255], 0.13);
			}
		}

		if (L.prev) {
			for (const [box, kind, pts] of [[L.prev, "prev", [[46, 12], [14, 50], [46, 88]]], [L.next, "next", [[14, 12], [46, 50], [14, 88]]]]) {
				const down = state.pressed && state.pressed.kind === kind;
				if (down) fillRoundRect(box, 18, [255, 255, 255], 0.08);
				const h = Math.min(0.3 * H, box.w * 1.15) * (down ? 0.88 : 1);
				const w = h * 0.6;
				const ox = box.x + (box.w - w) / 2, oy = box.y + (box.h - h) / 2;
				const p = pts.map(([px, py]) => [ox + (px / 60) * w, oy + (py / 100) * h]);
				const stroke = (17 / 100) * h;
				strokePolyline(p, stroke + 3, [0, 0, 0], 0.35, 3); // Schlagschatten
				strokePolyline(p, stroke, [255, 255, 255], 0.88);
			}
			// Seitenpunkte unten
			const n = state.pages;
			const total = n * 7 + (n - 1) * 7;
			let x = (W - total) / 2 + 3.5;
			for (let i = 0; i < n; i++, x += 14) {
				const on = i === state.page;
				fillCircle(x, H - 5 - 3.5, on ? 4 : 3.5, [255, 255, 255], on ? 0.9 : 0.3);
			}
		}

		if (L.nums) {
			for (const nb of L.nums) {
				const on = nb.page === state.page;
				const down = state.pressed && state.pressed.kind === "num" && state.pressed.page === nb.page;
				const r = nb.r * (down ? 0.88 : 1);
				if (!on) {
					fillCircle(nb.cx, nb.cy + 3, r, [0, 0, 0], 0.2);
					fillCircle(nb.cx, nb.cy, r, [255, 255, 255], 0.12);
					ringRoundRect({ x: nb.cx - r, y: nb.cy - r, w: r * 2, h: r * 2 }, r, 1.5, [255, 255, 255], 0.35);
				} else {
					fillCircle(nb.cx, nb.cy + 3, r, [0, 0, 0], 0.35);
					fillCircle(nb.cx, nb.cy, r, [255, 255, 255], 1);
				}
				const icon = state.pageIcons && state.pageIcons[nb.page];
				if (icon && icon.data) {
					const s = r * 2 * 0.62;
					drawImage(icon, { x: nb.cx - s / 2, y: nb.cy - s / 2, w: s, h: s }, -1, 1, "contain");
				} else {
					drawNumber(String(nb.page + 1), nb.cx, nb.cy, r * 2 * 0.42 * 0.75, on ? [17, 17, 17] : [255, 255, 255]);
				}
			}
		}

		// Helligkeit wie auf dem Handy: schwarze Ebene darüber
		const dimBright = ((100 - (state.bright === undefined ? 100 : state.bright)) / 100) * 0.85;
		if (dimBright > 0) for (let i = 0; i < buf.length; i++) buf[i] *= 1 - dimBright;

		const out = new Uint16Array(W * H);
		for (let i = 0, o = 0; i < W * H; i++, o += 3) {
			const r = Math.max(0, Math.min(255, Math.round(buf[o])));
			const g = Math.max(0, Math.min(255, Math.round(buf[o + 1])));
			const b = Math.max(0, Math.min(255, Math.round(buf[o + 2])));
			out[i] = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
		}
		return out;
	}

	return { render, layout, hitTest, width: W, height: H };
}

// RGB565 zurück nach RGBA (für Vorschaubilder)
function rgb565ToRgba(px) {
	const out = new Uint8Array(px.length * 4);
	for (let i = 0; i < px.length; i++) {
		const v = px[i];
		out[i * 4] = ((v >> 11) & 31) * 255 / 31;
		out[i * 4 + 1] = ((v >> 5) & 63) * 255 / 63;
		out[i * 4 + 2] = (v & 31) * 255 / 31;
		out[i * 4 + 3] = 255;
	}
	return out;
}

module.exports = { createRenderer, rgb565ToRgba };
