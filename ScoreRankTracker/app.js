/*
 * ScoreRankTracker
 */

(function () {
	'use strict';

	function boot(rawConfig) {
		var STORAGE_KEY = 'score-rank-tracker:v1';
		var SEEN_LIMIT = 250;
		var STALE_TOLERANCE_MS = 60000;
		var GRADES = ['XH', 'X', 'SH', 'S', 'A', 'B', 'C', 'D'];
		var RANK_ORDER = ['SS', 'S', 'A', 'B', 'C', 'D'];
		var ALWAYS_SHOWN_RANKS = ['S', 'A', 'B']; // maybe move to config.json?
		var MODES = ['osu', 'taiko', 'catch', 'mania'];
		var MODE_LABELS = { osu: 'osu!', taiko: 'taiko', catch: 'catch', mania: 'mania' };
		var HIT_KEYS = ['300', 'geki', '100', 'katu', '50', '0', 'sliderEndHits', 'smallTickHits', 'largeTickHits'];
		var WS_URL = 'ws://127.0.0.1:24050/websocket/v2';

		var DEFAULTS = {
			layout: 'grid',
			storageMode: 'persistent',
			showLabels: true,
			hideEmptyRanks: true,
			modeFilter: 'all',
			modeBreakdown: false,
			animations: true,
			showPasses: true,
			showPlays: true
		};

		function readConfig(raw, search) {
			raw = raw && typeof raw === 'object' ? raw : {};
			var cfg = {
				layout: raw.layout === 'bar' ? 'bar' : 'grid',
				storageMode: raw.storageMode === 'session' ? 'session' : 'persistent',
				showLabels: boolOr(raw.showLabels, DEFAULTS.showLabels),
				hideEmptyRanks: boolOr(raw.hideEmptyRanks, DEFAULTS.hideEmptyRanks),
				modeFilter: normModeFilter(raw.modeFilter || DEFAULTS.modeFilter) || 'all',
				modeBreakdown: boolOr(raw.modeBreakdown, DEFAULTS.modeBreakdown),
				animations: boolOr(raw.animations, DEFAULTS.animations),
				showPasses: boolOr(raw.showPasses, DEFAULTS.showPasses),
				showPlays: boolOr(raw.showPlays, DEFAULTS.showPlays)
			};

			var q;
			try {
				q = new URLSearchParams(search || '');
			} catch (e) {
				q = new URLSearchParams('');
			}

			function qBool(name, apply) {
				if (!q.has(name)) return;
				var parsed = parseBool(q.get(name));
				if (parsed !== null) apply(parsed);
			}

			if (q.has('layout')) {
				var layoutVal = (q.get('layout') || '').toLowerCase();
				if (layoutVal === 'bar' || layoutVal === 'grid') cfg.layout = layoutVal;
			}
			if (q.has('storageMode')) {
				var sm = (q.get('storageMode') || '').toLowerCase();
				if (sm === 'session' || sm === 'persistent') cfg.storageMode = sm;
			}
			if (q.has('modeFilter')) {
				var mf = normModeFilter(q.get('modeFilter'));
				if (mf) cfg.modeFilter = mf;
			}
			qBool('showLabels', function (v) { cfg.showLabels = v; });
			qBool('hideEmptyRanks', function (v) { cfg.hideEmptyRanks = v; });
			qBool('modeBreakdown', function (v) { cfg.modeBreakdown = v; });
			qBool('animations', function (v) { cfg.animations = v; });
			qBool('showPasses', function (v) { cfg.showPasses = v; });
			qBool('showPlays', function (v) { cfg.showPlays = v; });

			return {
				cfg: cfg,
				resetRequested: parseBool(q.get('reset')) === true
			};
		}

		function parseBool(value) {
			if (typeof value === 'boolean') return value;
			if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
			if (typeof value !== 'string') return null;
			var v = value.trim().toLowerCase();
			if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
			if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
			return null;
		}

		function boolOr(value, fallback) {
			var p = parseBool(value);
			return p === null ? fallback : p;
		}

		function normModeFilter(value) {
			var v = String(value == null ? '' : value).trim().toLowerCase();
			if (v === 'fruits' || v === 'fruit') v = 'catch';
			if (v === 'osu!' || v === 'osu') return 'osu';
			if (v === 'all' || v === 'taiko' || v === 'catch' || v === 'mania') return v;
			return null;
		}

		function num(value) {
			var n = typeof value === 'number' ? value : parseFloat(value);
			return isFinite(n) ? n : 0;
		}

		function normName(name) {
			return typeof name === 'string' ? name.trim().toLowerCase() : '';
		}

		function hitsTotal(hits) {
			if (!hits || typeof hits !== 'object') return 0;
			var total = 0;
			HIT_KEYS.forEach(function (k) {
				total += Math.max(0, num(hits[k]));
			});
			return total;
		}

		function hitsSignature(hits) {
			if (!hits || typeof hits !== 'object') return '-';
			return HIT_KEYS.map(function (k) { return Math.max(0, Math.round(num(hits[k]))); }).join(',');
		}

		function modeIdFrom(value) {
			if (value && typeof value === 'object') {
				if (typeof value.name === 'string') {
					var byName = normModeFilter(value.name);
					if (byName && byName !== 'all') return byName;
				}
				if (typeof value.number === 'number') return modeIdFromNumber(value.number);
				return null;
			}
			if (typeof value === 'number') return modeIdFromNumber(value);
			if (typeof value === 'string') {
				var m = normModeFilter(value);
				return m && m !== 'all' ? m : null;
			}
			return null;
		}

		function modeIdFromNumber(n) {
			if (n === 0) return 'osu';
			if (n === 1) return 'taiko';
			if (n === 2) return 'catch';
			if (n === 3) return 'mania';
			return null;
		}

		function stateOf(payload) {
			var st = payload.state;
			var name = st && typeof st === 'object' ? String(st.name == null ? '' : st.name).trim().toLowerCase() : '';
			if (name === 'play' || name === 'playing') return 'play';
			if (name === 'resultscreen' || name === 'result-screen' || name === 'results') return 'resultScreen';
			if (!name && st && typeof st === 'object') {
				if (st.number === 2) return 'play';
				if (st.number === 7) return 'resultScreen';
			}
			return name || 'unknown';
		}

		function hasForeignActivityFlag(payload) {
			var g = payload.game || {};
			var s = payload.settings || {};
			var p = payload.play || {};
			return g.isWatchingReplay === true || g.watchingReplay === true ||
				g.isSpectating === true || g.spectating === true ||
				s.isWatchingReplay === true || s.spectating === true ||
				p.isReplay === true || p.isSpectating === true;
		}

		function isAllowedMode(cfg, mode) {
			return MODES.indexOf(mode) !== -1 && (cfg.modeFilter === 'all' || cfg.modeFilter === mode);
		}

		function tosuSessionOf(payload) {
			var candidates = [];
			if (payload.session && typeof payload.session === 'object') {
				candidates.push(payload.session.id, payload.session.sessionId, payload.session.startedAt, payload.session.startTime, payload.session.launchTime);
			}
			if (payload.tosu && typeof payload.tosu === 'object') {
				candidates.push(payload.tosu.sessionId, payload.tosu.startedAt, payload.tosu.startTime);
			}
			for (var i = 0; i < candidates.length; i++) {
				var v = candidates[i];
				if (typeof v === 'string' && v.trim()) return v.trim();
				if (typeof v === 'number' && isFinite(v) && v > 0) return String(v);
			}
			return null;
		}

		function storageName(cfg) {
			return STORAGE_KEY + ':' + cfg.storageMode;
		}

		function getStorage(cfg) {
			try {
				var s = cfg.storageMode === 'persistent' ? window.localStorage : window.sessionStorage;
				return s || null;
			} catch (e) {
				return null;
			}
		}

		function freshState(tosuSession) {
			return {
				history: [],
				seen: [],
				startedAt: Date.now(),
				tosuSession: tosuSession || null
			};
		}

		function sanitizeEntry(e) {
			if (!e || typeof e !== 'object') return null;
			if (typeof e.fingerprint !== 'string' || !e.fingerprint) return null;
			if (typeof e.grade !== 'string' || !e.grade) return null;
			if (MODES.indexOf(e.mode) === -1) return null;
			return e;
		}

		function loadState(cfg, resetRequested) {
			var storage = getStorage(cfg);
			var name = storageName(cfg);
			var state = null;
			if (resetRequested) {
				try { if (storage) storage.removeItem(name); } catch (e) { /* memory only */ }
			} else if (storage) {
				try {
					var raw = storage.getItem(name);
					if (raw) state = JSON.parse(raw);
				} catch (e) {
					state = null;
				}
			}
			if (!state || typeof state !== 'object' || !Array.isArray(state.history) || !Array.isArray(state.seen)) {
				state = null;
			}
			if (!state) return freshState(null);

			var out = freshState(typeof state.tosuSession === 'string' ? state.tosuSession : null);
			out.startedAt = isFinite(state.startedAt) && state.startedAt > 0 ? state.startedAt : Date.now();
			out.history = state.history.map(sanitizeEntry).filter(Boolean);
			var seen = [];
			state.seen.concat(out.history.map(function (e) { return e.fingerprint; })).forEach(function (fp) {
				if (typeof fp === 'string' && fp && seen.indexOf(fp) === -1) seen.push(fp);
			});
			out.seen = seen.slice(-SEEN_LIMIT);
			return out;
		}

		function saveState() {
			var storage = getStorage(cfg);
			if (!storage) return;
			try {
				storage.setItem(storageName(cfg), JSON.stringify({
					history: state.history,
					seen: state.seen,
					startedAt: state.startedAt,
					tosuSession: state.tosuSession
				}));
			} catch (e) { }
		}

		var parsedConfig = readConfig(rawConfig, window.location ? window.location.search : '');
		var cfg = parsedConfig.cfg;
		var state = loadState(cfg, parsedConfig.resetRequested);

		// prevent reset
		if (parsedConfig.resetRequested && window.history && window.history.replaceState && window.location) {
			try {
				var params = new URLSearchParams(window.location.search);
				params.delete('reset');
				var clean = window.location.pathname + (params.toString() ? '?' + params.toString() : '') + (window.location.hash || '');
				window.history.replaceState(null, '', clean);
			} catch (e) { }
		}

		var phase = 'idle';
		var candidate = null;
		var seenSet = Object.create(null);
		state.seen.forEach(function (fp) { seenSet[fp] = true; });

		function startCandidate(payload) {
			var now = Date.now();
			candidate = {
				startedAt: now,
				lastPlaySeenAt: now,
				localName: typeof payload.profile?.name === 'string' ? payload.profile.name : '',
				playerName: typeof payload.play?.playerName === 'string' ? payload.play.playerName : '',
				mode: modeIdFrom(payload.play?.mode) || modeIdFrom(payload.beatmap?.mode) || null,
				checksum: typeof payload.beatmap?.checksum === 'string' ? payload.beatmap.checksum : '',
				mapId: payload.beatmap?.id ?? null,
				title: typeof payload.beatmap?.title === 'string' ? payload.beatmap.title : '',
				version: typeof payload.beatmap?.version === 'string' ? payload.beatmap.version : ''
			};
			phase = 'armed';
		}

		function updateCandidate(payload) {
			var now = Date.now();
			candidate.lastPlaySeenAt = now;
			if (typeof payload.profile?.name === 'string' && payload.profile.name) candidate.localName = payload.profile.name;
			if (typeof payload.play?.playerName === 'string' && payload.play.playerName) candidate.playerName = payload.play.playerName;
			var mode = modeIdFrom(payload.play?.mode) || modeIdFrom(payload.beatmap?.mode);
			if (mode) candidate.mode = mode;
			if (typeof payload.beatmap?.checksum === 'string' && payload.beatmap.checksum) candidate.checksum = payload.beatmap.checksum;
			if (payload.beatmap?.id != null) candidate.mapId = payload.beatmap.id;
			if (typeof payload.beatmap?.title === 'string') candidate.title = payload.beatmap.title;
			if (typeof payload.beatmap?.version === 'string') candidate.version = payload.beatmap.version;
		}

		function handleTick(payload) {
			if (!payload || typeof payload !== 'object') return;

			var key = tosuSessionOf(payload);
			if (key) {
				if (state.tosuSession && state.tosuSession !== key) {
					resetSession(key);
				} else if (!state.tosuSession) {
					state.tosuSession = key;
					saveState();
				}
			}

			var s = stateOf(payload);

			if (s === 'play') {
				if (hasForeignActivityFlag(payload)) {
					phase = 'idle';
					candidate = null;
					return;
				}
				// Reject other players score
				var localName = normName(payload.profile?.name) || normName(candidate && candidate.localName);
				var playName = normName(payload.play?.playerName);
				if (localName && playName && localName !== playName) {
					phase = 'idle';
					candidate = null;
					return;
				}
				if (phase !== 'armed' || !candidate) {
					startCandidate(payload);
				}
				updateCandidate(payload);
				return;
			}

			if (s === 'resultScreen') {
				if (phase === 'armed' && candidate) {
					phase = 'resultPending';
				}
				if (phase !== 'resultPending' || !candidate) {
					return;
				}
				if (hasForeignActivityFlag(payload)) {
					phase = 'resultIgnored';
					candidate = null;
					return;
				}

				var r = payload.resultsScreen;
				if (!r || typeof r !== 'object') return;
				var rawGrade = String(r.rank == null ? '' : r.rank).trim().toUpperCase();
				if (rawGrade === 'F') {
					phase = 'resultIgnored';
					candidate = null;
					return;
				}
				if (GRADES.indexOf(rawGrade) === -1) return;
				var resScore = num(r.score);
				var resAcc = num(r.accuracy);
				var resHits = hitsTotal(r.hits);
				var resCombo = num(r.maxCombo);

				if (!(resScore > 0 || resAcc > 0 || resHits > 0 || resCombo > 0)) return;

				var whoseResult = normName(r.playerName) || normName(r.name);
				var local = normName(payload.profile?.name) || normName(candidate.localName) || normName(candidate.playerName);
				if (local && whoseResult && local !== whoseResult) {
					phase = 'resultIgnored';
					candidate = null;
					return;
				}
				if (candidate.playerName && whoseResult && normName(candidate.playerName) !== whoseResult) {
					phase = 'resultIgnored';
					candidate = null;
					return;
				}

				var mode = modeIdFrom(r.mode) || modeIdFrom(payload.play?.mode) || candidate.mode || modeIdFrom(payload.beatmap?.mode);
				if (!isAllowedMode(cfg, mode)) {
					phase = 'resultIgnored';
					candidate = null;
					return;
				}

				// Timestamp guard: a replayed/old own score has a createdAt from before
				// this play started. Ignore placeholder dates (lazer/epoch cases)
				var createdRaw = typeof r.createdAt === 'string' ? r.createdAt : '';
				var createdMs = createdRaw ? Date.parse(createdRaw) : NaN;
				var createdIso = isFinite(createdMs) && createdMs > Date.UTC(2000, 0, 1) ? new Date(createdMs).toISOString() : null;
				if (createdIso && createdMs < candidate.startedAt - STALE_TOLERANCE_MS) {
					phase = 'resultIgnored';
					candidate = null;
					return;
				}

				var entry = buildEntry(rawGrade, mode);
				if (!entry) {
					phase = 'resultIgnored';
					candidate = null;
					return;
				}

				function buildEntry(grade, entryMode) {
					var checksum = (typeof payload.beatmap?.checksum === 'string' && payload.beatmap.checksum) || candidate.checksum || '';
					var mapId = payload.beatmap?.id != null ? payload.beatmap.id : candidate.mapId;
					var stamp = createdIso || 't:' + candidate.lastPlaySeenAt;
					var scoreId = r.scoreId != null && num(r.scoreId) > 0 ? String(num(r.scoreId)) : '';
					var fp = [
						checksum || ('map:' + (mapId == null ? '?' : mapId)),
						resScore,
						hitsSignature(r.hits),
						stamp,
						scoreId
					].join('|');
					return {
						fingerprint: fp,
						grade: grade,
						mode: entryMode,
						score: resScore,
						accuracy: resAcc,
						scoreId: scoreId,
						hits: r.hits && typeof r.hits === 'object' ? r.hits : {},
						maxCombo: resCombo,
						mods: r.mods && typeof r.mods === 'object' ? { name: r.mods.name || '', number: r.mods.number ?? 0 } : null,
						createdAt: createdIso,
						recordedAt: new Date().toISOString(),
						beatmap: {
							checksum: checksum,
							id: mapId != null ? mapId : null,
							title: (typeof payload.beatmap?.title === 'string' && payload.beatmap.title) || candidate.title || '',
							version: (typeof payload.beatmap?.version === 'string' && payload.beatmap.version) || candidate.version || ''
						},
						playerName: r.playerName || candidate.playerName || '',
						playTimeMs: Math.max(num(payload.session?.playTime), num(payload.beatmap?.time?.live))
					};
				}

				phase = 'resultDone';
				candidate = null;
				recordEntry(entry);
				return;
			}

			phase = 'idle';
			candidate = null;
		}

		function recordEntry(entry) {
			if (seenSet[entry.fingerprint]) return null;
			state.history.push(entry);
			rememberFingerprint(entry.fingerprint);
			saveState();
			render();
			pulseEntry(entry);
			return entry;
		}

		function rememberFingerprint(fp) {
			seenSet[fp] = true;
			state.seen.push(fp);
			while (state.seen.length > SEEN_LIMIT) delete seenSet[state.seen.shift()];
		}

		function undoLast() {
			if (!state.history.length) return null;
			var removed = state.history.pop();

			saveState();
			render();
			return removed;
		}

		function resetSession(tosuSession) {
			state = freshState(tosuSession || state.tosuSession);
			seenSet = Object.create(null);
			phase = 'idle';
			candidate = null;
			var storage = getStorage(cfg);
			if (storage) {
				try { storage.removeItem(storageName(cfg)); } catch (e) { /* ignore */ }
			}

			saveState();
			render();
		}

		function mapGrade(grade) {
			if (grade === 'XH' || grade === 'X') return 'SS';
			if (grade === 'SH' || grade === 'S') return 'S';
			return grade;
		}

		function allowedModes() {
			return MODES.filter(function (m) { return isAllowedMode(cfg, m); });
		}

		function currentGroups() {
			var allowed = allowedModes();
			var counts = {};
			function bucket(mode) {
				if (!counts[mode]) {
					counts[mode] = {};
					RANK_ORDER.forEach(function (k) { counts[mode][k] = 0; });
				}

				return counts[mode];
			}
			state.history.forEach(function (e) {
				if (allowed.indexOf(e.mode) === -1) return;
				var key = mapGrade(e.grade);
				var b = bucket(e.mode);
				if (Object.prototype.hasOwnProperty.call(b, key)) b[key] += 1;
			});

			var groups;
			if (cfg.modeBreakdown) {
				var withData = allowed.filter(function (m) { return !!counts[m]; });
				if (!withData.length) {
					groups = [{ mode: cfg.modeFilter === 'all' ? 'osu' : cfg.modeFilter, label: true }];
				} else {
					groups = withData.map(function (m) { return { mode: m, label: true }; });
				}
			} else {
				var all = bucket('all');
				allowed.forEach(function (m) {
					if (!counts[m]) return;
					RANK_ORDER.forEach(function (k) { all[k] += counts[m][k]; });
				});
				groups = [{ mode: 'all', label: false }];
			}

			var out = groups.map(function (g) {
				var b = counts[g.mode] || bucket(g.mode);
				var cards = RANK_ORDER.map(function (key) {
					return { key: key, count: b[key] || 0 };
				});
				if (cfg.hideEmptyRanks) {
					cards = cards.filter(function (c) {
						return c.count > 0 || ALWAYS_SHOWN_RANKS.indexOf(c.key) !== -1;
					});
				}
				return { mode: g.mode, label: g.label, cards: cards };
			});
			return out;
		}

		function currentSummary() {
			var rawCounts = {};
			GRADES.forEach(function (g) { rawCounts[g] = 0; });
			state.history.forEach(function (e) {
				if (Object.prototype.hasOwnProperty.call(rawCounts, e.grade)) rawCounts[e.grade] += 1;
			});
			return {
				rawCounts: rawCounts,
				passes: state.history.length,
				countedPlays: state.history.length
			};
		}

		var root = document.getElementById('app');
		var ranksEl = document.getElementById('ranks');
		var extrasEl = document.getElementById('extras');
		var cardEls = {};
		var extraEls = {};
		var lastRankSignature = '';
		var lastExtrasSignature = '';
		var hasRenderedRanks = false;

		function buildRanks(groups) {
			var previousCards = cardEls;
			ranksEl.replaceChildren();
			cardEls = {};
			groups.forEach(function (g) {
				var groupEl = document.createElement('div');
				groupEl.setAttribute('class', 'mode-group');
				if (g.label) {
					var label = document.createElement('div');
					label.setAttribute('class', 'mode-label');
					label.textContent = MODE_LABELS[g.mode] || g.mode;
					groupEl.appendChild(label);
				}
				var strip = document.createElement('div');
				strip.setAttribute('class', 'rank-strip');
				g.cards.forEach(function (c) {
					var cardId = g.mode + '|' + c.key;
					var entering = hasRenderedRanks && !previousCards[cardId];
					var card = document.createElement('div');
					card.setAttribute('class', 'rank-card rank-tone-' + c.key + (entering ? ' enter' : ''));
					card.setAttribute('data-mode', g.mode);
					card.setAttribute('data-rank', c.key);
					card.setAttribute('role', 'group');
					var lab = document.createElement('span');
					lab.setAttribute('class', 'rank-label');
					lab.setAttribute('aria-hidden', 'true');
					lab.textContent = c.key;
					var cnt = document.createElement('span');
					cnt.setAttribute('class', 'rank-count');
					cnt.textContent = String(c.count);
					card.appendChild(lab);
					card.appendChild(cnt);
					strip.appendChild(card);
					cardEls[cardId] = { el: card, countEl: cnt, key: c.key, entering: entering };
				});
				groupEl.appendChild(strip);
				ranksEl.appendChild(groupEl);
			});
			hasRenderedRanks = true;
		}

		function extraSpecs() {
			var list = [];
			if (cfg.showPasses) list.push({ key: 'passes', label: 'Passes' });
			if (cfg.showPlays) list.push({ key: 'plays', label: 'Plays' });
			return list;
		}

		function buildExtras(specs) {
			extrasEl.replaceChildren();
			extraEls = {};
			specs.forEach(function (spec) {
				var wrap = document.createElement('span');
				wrap.setAttribute('class', 'extra');
				wrap.setAttribute('data-extra', spec.key);
				wrap.setAttribute('role', 'group');
				var lab = document.createElement('span');
				lab.setAttribute('class', 'extra-label');
				lab.setAttribute('aria-hidden', 'true');
				lab.textContent = spec.label;
				var val = document.createElement('span');
				val.setAttribute('class', 'extra-value');
				wrap.appendChild(lab);
				wrap.appendChild(val);
				extrasEl.appendChild(wrap);
				extraEls[spec.key] = { wrap: wrap, valueEl: val, label: spec.label };
			});
		}

		function renderExtras() {
			var specs = extraSpecs();
			var sig = specs.map(function (s) { return s.key; }).join(',');
			if (sig !== lastExtrasSignature) {
				lastExtrasSignature = sig;
				buildExtras(specs);
			}
			extrasEl.hidden = specs.length === 0;
			var summary = currentSummary();
			Object.keys(extraEls).forEach(function (key) {
				var ref = extraEls[key];
				var value = String(key === 'passes' ? summary.passes : summary.countedPlays);
				ref.valueEl.textContent = value;
				ref.wrap.setAttribute('aria-label', ref.label + ': ' + value);
				ref.wrap.setAttribute('title', ref.label + ': ' + value);
			});
		}

		function render() {
			root.setAttribute('data-layout', cfg.layout);
			root.classList.toggle('hide-labels', !cfg.showLabels);
			root.classList.toggle('no-animations', !cfg.animations);

			var groups = currentGroups();
			var sig = JSON.stringify(groups.map(function (g) {
				return [g.mode, g.label, g.cards.map(function (c) { return c.key; })];
			}));
			if (sig !== lastRankSignature) {
				lastRankSignature = sig;
				buildRanks(groups);
			}
			groups.forEach(function (g) {
				g.cards.forEach(function (c) {
					var ref = cardEls[g.mode + '|' + c.key];
					if (!ref) return;
					ref.countEl.textContent = String(c.count);
					ref.el.setAttribute('aria-label', c.key + ': ' + c.count);
					ref.el.setAttribute('title', c.key + ': ' + c.count);
				});
			});
			renderExtras();
		}

		function pulseEntry(entry) {
			var key = mapGrade(entry.grade);
			if (!cfg.animations) return;
			var groupMode = cfg.modeBreakdown ? entry.mode : 'all';
			var ref = cardEls[groupMode + '|' + key];
			if (!ref) return;
			if (ref.entering) {
				ref.entering = false;
				return;
			}
			ref.el.classList.remove('bump');
			void ref.el.offsetWidth;
			ref.el.classList.add('bump');
		}

		var BACKOFF_BASE_MS = 500;
		var BACKOFF_MAX_MS = 10000;
		var socket = null;
		var retryTimer = null;
		var retryAttempt = 0;

		function connect() {
			if (retryTimer !== null) {
				clearTimeout(retryTimer);
				retryTimer = null;
			}
			var sock;
			try {
				sock = new WebSocket(WS_URL);
			} catch (err) {
				scheduleReconnect();
				return;
			}
			socket = sock;

			sock.onopen = function () {
				if (socket !== sock) return;
				retryAttempt = 0;
			};
			sock.onmessage = function (event) {
				if (socket !== sock) return;
				var payload;
				try {
					payload = JSON.parse(event.data);
				} catch (err) {
					return;
				}
				handleTick(payload);
			};
			sock.onerror = function () {
				if (socket !== sock) return;
			};
			sock.onclose = function () {
				if (socket !== sock) return;
				socket = null;
				scheduleReconnect();
			};
		}

		function scheduleReconnect() {
			var delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, retryAttempt));
			retryAttempt += 1;
			retryTimer = setTimeout(function () {
				retryTimer = null;
				connect();
			}, delay);
		}

		function currentExport() {
			return {
				app: 'ScoreRankTracker',
				version: 1,
				exportedAt: new Date().toISOString(),
				storageMode: cfg.storageMode,
				sessionStartedAt: new Date(state.startedAt).toISOString(),
				tosuSession: state.tosuSession,
				config: {
					modeFilter: cfg.modeFilter
				},
				summary: currentSummary(),
				history: state.history
			};
		}

		function exportJSON() {
			var data = JSON.stringify(currentExport(), null, 2);
			try {
				var blob = new Blob([data], { type: 'application/json' });
				var url = URL.createObjectURL(blob);
				var a = document.createElement('a');
				a.href = url;
				a.download = 'score-rank-tracker-session.json';
				a.style.display = 'none';
				document.body.appendChild(a);
				a.click();
				setTimeout(function () {
					try { document.body.removeChild(a); } catch (e) { /* ignore */ }
					URL.revokeObjectURL(url);
				}, 1000);
			} catch (e) {} // shouldn't happen, but just in case
			return data;
		}

		window.addEventListener('keydown', function (event) {
			if (event.ctrlKey || event.metaKey || event.altKey) {
				if ((event.ctrlKey || event.metaKey) && !event.altKey && String(event.key).toLowerCase() === 'z') {
					event.preventDefault();
					undoLast();
				}
				return;
			}
			if (event.shiftKey) {
				var key = String(event.key).toLowerCase();
				if (key === 'r') {
					event.preventDefault();
					resetSession();
				} else if (key === 'e') {
					event.preventDefault();
					exportJSON();
				}
			}
		});

		render();
		connect();

	}

	function loadConfig() {
		return fetch('config.json', { cache: 'no-store' })
			.then(function (response) {
				if (!response.ok) throw new Error('HTTP ' + response.status);
				return response.json();
			})
			.catch(function (err) {
				if (window.console) console.warn('[ScoreRankTracker] Could not load config.json!', err);
				return {};
			});
	}

	if (window.TRACKER_CONFIG) boot(window.TRACKER_CONFIG);
	else loadConfig().then(boot);
})();
