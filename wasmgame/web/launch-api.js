// Opening the game in a tab of its own, with a mod that was made somewhere
// else and never uploaded.
//
// mtc-creator (https://mtc-creator.vercel.app/) builds a Luanti mod in the
// browser and exports it as a zip holding mod.conf, init.lua and textures/.
// This file is what its "Lancer le jeu" button can use to end with the player
// in the game, with that mod on, one tab over.
//
// Load it on the page that sends the mod — from this site, or copied:
//
//   <script src="https://…/luanti/launch-api.js"></script>
//
// then call it from the button's own click handler:
//
//   var tab = LuantiLaunch.open({
//     zip: blob,                 // Blob, File, ArrayBuffer, Uint8Array, or
//                                // a promise of one (see « open » below)
//     name: "mymod",             // the folder in mods/
//     game: "mtc_gameme",        // optional; the world's game
//     world: "mymod",            // optional; defaults to the mod's name
//     player: "invité",          // optional; --name, reduced to Luanti's
//                                // own charset ("invite")
//     play: true,                // optional; false installs without starting
//     onOpen: function (tab, address) { … },
//     onError: function (err) { … }
//   });
//   if (!tab) …                  // the browser refused the tab
//
// `open` must be called in the click handler itself, while the browser still
// counts it as the player's doing, or the tab is refused. Reading the archive
// is asynchronous, so the tab is opened on a blank page first and pointed at
// the game as soon as the address is built; `zip` may be a promise for that
// reason, since a mod built in the page takes a moment to pack:
//
//   LuantiLaunch.open({ zip: exportZip().then(function (r) { return r.blob; }) });
//
// Why the address, and not postMessage: the play page is served with
// `Cross-Origin-Opener-Policy: same-origin`, which is the one value that grants
// the shared memory the engine runs on, and it severs `window.opener` in both
// directions for a tab opened from another origin. `same-origin-allow-popups`
// keeps the opener and loses `crossOriginIsolated` (measured in Chromium 151
// and 153), so a tab cannot be handed the bytes. What survives is the address:
// the archive rides in the fragment, which no server ever sees, and
// mod-handoff.js on the receiving end installs it, makes a world for it, turns
// it on and starts the engine with --go. The progress is then on that page,
// since there is no channel back.
//
// A page that cannot run this script can build the same address itself:
//
//   https://…/luanti/#luanti-mod=<base64url zip>&luanti-as=mymod
//     &luanti-game=mtc_gameme&luanti-world=mymod&luanti-player=invité
//
// For a zip that is already hosted, pass `url` instead of `zip`: that builds
// the `?mod=` address, which is short but needs CORS on the zip's server.
(function (global) {
	"use strict";

	var VERSION = 1;

	// The play page a tab opens. Set LuantiLaunch.site once, or pass `site` on
	// a request, to point at another box or a fork.
	var SITE = "https://aml-s9xx-box.taildd440a.ts.net/luanti/";

	// Browsers stop following an address at a couple of megabytes, and base64
	// is a third larger than the archive; Chrome's limit is 2 MiB. Past this,
	// the caller is told to host the zip rather than ride in the fragment.
	var MAX_ADDRESS = 1400000;

	function fail(message) {
		var err = new Error(message);
		err.name = "LuantiLaunchError";
		return err;
	}

	function siteOf(request) {
		var site = (request && request.site)
			|| (global.LuantiLaunch && global.LuantiLaunch.site) || SITE;
		return String(site).split("#")[0];
	}

	// One mod's archive, however the sending page holds it.
	function bytesOf(source) {
		if (!source)
			return Promise.reject(fail("aucune archive à envoyer"));
		// A promise of one: the archive of a page that builds its zip takes a
		// while, and `open` still has to be called out of the click itself.
		if (typeof source.then === "function")
			return Promise.resolve(source).then(bytesOf);
		if (source instanceof Uint8Array)
			return Promise.resolve(source);
		if (source instanceof ArrayBuffer)
			return Promise.resolve(new Uint8Array(source));
		if (typeof source.arrayBuffer === "function")
			return source.arrayBuffer().then(function (buffer) {
				return new Uint8Array(buffer);
			});
		if (typeof source === "string")
			return Promise.reject(fail("« zip » doit être un Blob, un File, un "
					+ "ArrayBuffer ou un Uint8Array : une adresse va dans « url »"));
		return Promise.reject(fail("l'archive n'est pas lisible"));
	}

	// base64url without padding: it survives the fragment untouched, and
	// mod-handoff.js reads it back.
	function base64Of(bytes) {
		var binary = "";
		var chunk = 0x8000;
		for (var i = 0; i < bytes.length; i += chunk)
			binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
		return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_")
			.replace(/=+$/, "");
	}

	function modsOf(request) {
		if (Array.isArray(request.mods))
			return request.mods.filter(Boolean);
		return [request];
	}

	// The archive in the fragment, for a mod that was built in memory.
	function memoryAddress(request, mods) {
		return Promise.all(mods.map(function (mod) {
			return bytesOf(mod.zip || mod.bytes).then(function (bytes) {
				if (!bytes || !bytes.length)
					throw fail("l'archive est vide");
				return { name: mod.name ? String(mod.name) : "", bytes: bytes };
			});
		})).then(function (ready) {
			var params = new URLSearchParams();
			// In the order they were given: `luanti-as` is matched to
			// `luanti-mod` by position on the receiving end.
			ready.forEach(function (mod) {
				params.append("luanti-mod", base64Of(mod.bytes));
				if (mod.name)
					params.append("luanti-as", mod.name);
			});
			if (request.game)
				params.set("luanti-game", String(request.game));
			if (request.world)
				params.set("luanti-world", String(request.world));
			if (request.player)
				params.set("luanti-player", String(request.player));
			if (request.play === false)
				params.set("luanti-play", "0");
			var address = siteOf(request) + "#" + params.toString();
			if (address.length > MAX_ADDRESS)
				throw fail("ce mod est trop gros pour tenir dans l'adresse ("
						+ Math.round(address.length / 1024) + " Ko) : hébergez "
						+ "le zip et passez son adresse dans « url »");
			return address;
		});
	}

	// The zip is already on a server: the play page fetches it itself, so the
	// address stays short. That server has to send
	// `Access-Control-Allow-Origin`.
	function hostedAddress(request, mods) {
		var params = new URLSearchParams();
		var urls = mods.map(function (mod) {
			return String(mod.url);
		});
		if (urls.length === 1) {
			params.set("mod", urls[0]);
			// `as=` names one mod; a list is named after its files.
			if (mods[0].name)
				params.set("as", String(mods[0].name));
		} else {
			params.set("mods", urls.join(","));
		}
		if (request.game)
			params.set("game", String(request.game));
		if (request.world)
			params.set("world", String(request.world));
		if (request.player)
			params.set("player", String(request.player));
		if (request.play === false)
			params.set("play", "0");
		return siteOf(request) + "?" + params.toString();
	}

	// The address that launches the game on `request`, without opening
	// anything: what a page that would rather draw its own link uses.
	function address(request) {
		request = request || {};
		var mods = modsOf(request);
		if (!mods.length)
			return Promise.reject(fail("aucun mod à envoyer"));
		var hosted = mods.every(function (mod) {
			return mod && mod.url && !mod.zip && !mod.bytes;
		});
		if (hosted)
			return Promise.resolve(hostedAddress(request, mods));
		return memoryAddress(request, mods);
	}

	// The tab the game opens in, or null when the browser refused it.
	function open(request) {
		request = request || {};
		var tab = null;
		try {
			// A blank page first: the archive is read asynchronously, and a
			// tab opened later, out of the click, is a tab the browser blocks.
			tab = global.open("about:blank", "_blank");
		} catch (err) {
			tab = null;
		}
		address(request).then(function (url) {
			if (!tab || tab.closed) {
				if (!request.onError)
					return;
				request.onError(fail("le navigateur a refusé l'onglet : "
						+ "autorisez les fenêtres surgissantes pour ce site"));
				return;
			}
			tab.location = url;
			if (request.onOpen)
				request.onOpen(tab, url);
		}, function (err) {
			if (tab && !tab.closed)
				tab.close();
			if (request.onError) {
				request.onError(err);
				return;
			}
			if (global.console)
				global.console.error("[LuantiLaunch] "
						+ ((err && err.message) || err));
		});
		return tab;
	}

	global.LuantiLaunch = {
		version: VERSION,
		// Read by address() and open() unless the request names its own.
		site: SITE,
		// Kept for a page that already draws a link, or wants to check one.
		address: address,
		open: open
	};
})(window);
