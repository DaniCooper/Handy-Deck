// Gemeinsame Darstellung für Handy-Oberfläche und Vorschau in den Einstellungen
window.HDLook = (() => {
	function apply(stage, look, bgUrl) {
		const s = stage.style;
		if (look.bg === "color") s.setProperty("--hd-base", look.color1);
		else if (look.bg === "gradient") s.setProperty("--hd-base", `linear-gradient(${look.angle}deg, ${look.color1}, ${look.color2})`);
		else s.setProperty("--hd-base", "#000");

		const hasImage = look.bg === "image" && look.image && bgUrl;
		stage.classList.toggle("hd-has-image", !!hasImage);
		const bg = stage.querySelector(".hd-bg");
		if (bg) {
			const url = hasImage ? `url("${bgUrl}${bgUrl.includes("?") ? "&" : "?"}v=${look.image}")` : "none";
			if (bg.dataset.url !== url) {
				bg.style.backgroundImage = url;
				bg.dataset.url = url;
			}
		}
		s.setProperty("--hd-blur", hasImage ? look.blur + "px" : "0px");
		s.setProperty("--hd-dim", hasImage ? String(look.dim / 100) : "0");
		s.setProperty("--hd-radius", look.radius + "%");

		for (const m of ["dark", "glass", "hidden"]) stage.classList.toggle("hd-empty-" + m, look.empty === m);
		stage.classList.toggle("hd-shadow", !!look.shadow);
	}

	// Quadratische Tasten so groß wie möglich in die verfügbare Fläche einpassen
	function layout(grid, rows, columns, width, height, look) {
		if (!rows || !columns) return 0;
		const gap = (look ? look.gap : 10) / 100;
		const size = Math.max(1, Math.floor(Math.min(
			width / (columns + (columns + 1) * gap),
			height / (rows + (rows + 1) * gap)
		)));
		grid.style.gridTemplateColumns = `repeat(${columns}, ${size}px)`;
		grid.style.gridTemplateRows = `repeat(${rows}, ${size}px)`;
		grid.style.gap = `${Math.floor(size * gap)}px`;
		grid.style.fontSize = `${Math.max(6, size / 8)}px`;
		return size;
	}

	return { apply, layout };
})();
