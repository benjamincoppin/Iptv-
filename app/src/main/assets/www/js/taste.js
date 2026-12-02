/* IPTV+ — propositions personnalisées par profil (genres, catégories et chaînes regardés) */
(function () {
  'use strict';

  var T = {};
  var DAY = 86400000;
  var KIDS = /enfant|jeunesse|kid|junior|anim|dessin|disney|pixar|dreamworks|famil|cartoon|toon|gulli|tiji|nickelodeon|boomerang|piwi|baby|b[ée]b[ée]|canal ?j|teletoon/i;

  // ---------- genres: one key per genre whatever the language or spelling ----------
  var SYN = {
    'animation': 'animation', 'anime': 'animation', 'dessin anime': 'animation', 'dessins animes': 'animation', 'animes': 'animation',
    'comedie': 'comedie', 'comedy': 'comedie', 'comedies': 'comedie',
    'action': 'action', 'aventure': 'aventure', 'adventure': 'aventure',
    'drame': 'drame', 'drama': 'drame', 'thriller': 'thriller', 'suspense': 'thriller',
    'horreur': 'horreur', 'horror': 'horreur', 'epouvante': 'horreur',
    'science-fiction': 'sf', 'science fiction': 'sf', 'sci-fi': 'sf', 'sf': 'sf',
    'fantastique': 'fantastique', 'fantasy': 'fantastique',
    'famille': 'famille', 'familial': 'famille', 'family': 'famille',
    'enfant': 'enfants', 'enfants': 'enfants', 'kids': 'enfants', 'jeunesse': 'enfants',
    'policier': 'policier', 'crime': 'policier', 'polar': 'policier',
    'romance': 'romance', 'romantique': 'romance',
    'documentaire': 'documentaire', 'documentary': 'documentaire', 'docu': 'documentaire',
    'guerre': 'guerre', 'war': 'guerre', 'war & politics': 'guerre',
    'western': 'western', 'mystere': 'mystere', 'mystery': 'mystere',
    'musique': 'musique', 'music': 'musique', 'musical': 'musique', 'comedie musicale': 'musique',
    'histoire': 'histoire', 'history': 'histoire', 'historique': 'histoire',
    'reality': 'realite', 'tele-realite': 'realite', 'telerealite': 'realite',
    'sport': 'sport', 'biopic': 'biopic', 'biographie': 'biopic'
  };
  var LABEL = {
    animation: 'l\'animation', comedie: 'les comédies', action: 'l\'action', aventure: 'l\'aventure', drame: 'les drames',
    thriller: 'les thrillers', horreur: 'l\'horreur', sf: 'la science-fiction', fantastique: 'le fantastique', famille: 'les films en famille',
    enfants: 'les programmes jeunesse', policier: 'les policiers', romance: 'les romances', documentaire: 'les documentaires',
    guerre: 'les films de guerre', western: 'les westerns', mystere: 'les mystères', musique: 'la musique', histoire: 'l\'histoire',
    realite: 'la téléréalité', sport: 'le sport', biopic: 'les biopics'
  };
  function norm(x) { return String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim(); }
  // Genre keys found in a genre list ("Animation, Comédie") or a category name ("FR | FILMS ANIMATION")
  function genres(text) {
    var t = norm(text), out = {};
    if (!t) return [];
    t.split(/[,/|&;]+| et | and /).forEach(function (part) {
      var p = part.trim();
      if (SYN[p]) out[SYN[p]] = 1;
    });
    // words inside a longer name
    Object.keys(SYN).forEach(function (k) {
      if (k.length >= 4 && (' ' + t + ' ').replace(/[^a-z0-9-]+/g, ' ').indexOf(' ' + k + ' ') >= 0) out[SYN[k]] = 1;
    });
    return Object.keys(out);
  }
  T.genres = genres;

  T.isKidsItem = function (x, catName) {
    return KIDS.test(catName || '') || /anim|famil|enfant|kids|jeunesse/i.test(x.genre || '');
  };
  T.isKidsCat = function (name) { return KIDS.test(name || ''); };

  // ---------- live TV habits (per profile, on this device) ----------
  var liveTimer = null;
  T.liveWatch = function (ch, stillPlaying) {
    clearTimeout(liveTimer);
    // counted once the channel has been watched for 2 minutes
    liveTimer = setTimeout(function () {
      if (!stillPlaying()) return;
      var t = PS.get('liveTaste', { ch: {}, cat: {} });
      var now = Date.now(), h = new Date().getHours();
      function bump(map, id) {
        var e = map[id] || { w: 0, ts: now, hours: [] };
        e.w = e.w * Math.pow(0.5, (now - (e.ts || now)) / (30 * DAY)) + 1;
        e.ts = now;
        e.hours = e.hours && e.hours.length === 24 ? e.hours : new Array(24).fill(0);
        e.hours[h] += 1;
        map[id] = e;
      }
      bump(t.ch, String(ch.id));
      if (ch.cat != null) bump(t.cat, String(ch.cat));
      var ids = Object.keys(t.ch);
      if (ids.length > 150) ids.sort(function (a, b) { return t.ch[a].w - t.ch[b].w; }).slice(0, ids.length - 150).forEach(function (k) { delete t.ch[k]; });
      PS.set('liveTaste', t);
    }, 120000);
  };

  // ---------- the profile's tastes, from what was watched ----------
  function profileOf(d) {
    var now = Date.now(), all = Hist.all();
    var vodById = {}, serById = {};
    d.vod.forEach(function (m) { vodById[String(m.stream_id)] = m; });
    d.ser.forEach(function (x) { serById[String(x.series_id)] = x; });
    var P = { mCat: {}, sCat: {}, mGen: {}, sGen: {}, seenM: {}, seenS: {}, total: 0 };
    var perSeries = {};
    function add(map, k, w) { if (k == null || k === '') return; map[k] = (map[k] || 0) + w; }
    Object.keys(all).forEach(function (k) {
      var h = all[k];
      if (h.type !== 'movie' && h.type !== 'episode') return;
      if (!(h.pos > 60000)) return;
      var c = h.dur ? Math.min(1, h.pos / h.dur) : 0.3;
      var w = (c > 0.6 ? 1 : c > 0.2 ? 0.6 : 0.25) * Math.pow(0.5, (now - (h.watched || h.ts || now)) / (45 * DAY));
      if (h.type === 'movie') {
        P.seenM[String(h.id)] = 1;
        var m = vodById[String(h.id)] || {};
        var cat = h.cat != null ? h.cat : m.category_id;
        add(P.mCat, String(cat), w);
        genres(h.genre).concat(genres(d.vodCatName[String(cat)])).forEach(function (g) { add(P.mGen, g, w); });
      } else {
        var sid = String(h.seriesId);
        P.seenS[sid] = 1;
        perSeries[sid] = Math.min(3, (perSeries[sid] || 0) + w * 0.6);
      }
      P.total += w;
    });
    Object.keys(perSeries).forEach(function (sid) {
      var s = serById[sid] || {}, w = perSeries[sid];
      add(P.sCat, String(s.category_id), w);
      genres(s.genre).concat(genres(d.serCatName[String(s.category_id)])).forEach(function (g) { add(P.sGen, g, w); });
    });
    return P;
  }
  function normalize(map) {
    var max = 0; Object.keys(map).forEach(function (k) { if (map[k] > max) max = map[k]; });
    var out = {}; Object.keys(map).forEach(function (k) { out[k] = max ? map[k] / max : 0; });
    return out;
  }
  function topKeys(map, n) { return Object.keys(map).sort(function (a, b) { return map[b] - map[a]; }).slice(0, n); }

  // Spread the picks over several categories (at most `per` from the same one)
  function diversify(list, per, n) {
    var cats = {}; list.forEach(function (x) { cats[String(x.item.category_id)] = 1; });
    if (Object.keys(cats).length < 3) per = n; // tastes in one or two categories only: no spreading
    var count = {}, out = [];
    list.forEach(function (x) {
      if (out.length >= n) return;
      var c = String(x.item.category_id);
      count[c] = (count[c] || 0) + 1;
      if (count[c] <= per) out.push(x);
    });
    return out;
  }

  /**
   * Rails for the home page of the current profile:
   * { moviesForYou, seriesForYou, movieGenre: {label, items}, seriesGenre, newMovies, newSeries, channels }
   */
  T.compute = function (d) {
    var P = profileOf(d), now = Date.now();
    var mCat = normalize(P.mCat), sCat = normalize(P.sCat), mGen = normalize(P.mGen), sGen = normalize(P.sGen);
    var allGen = {};
    Object.keys(mGen).forEach(function (g) { allGen[g] = (allGen[g] || 0) + mGen[g]; });
    Object.keys(sGen).forEach(function (g) { allGen[g] = (allGen[g] || 0) + sGen[g]; });
    var out = {};
    function rating(x) { var r = +x.rating_5based || (+x.rating ? +x.rating / 2 : 0); return Math.min(5, r) / 5; }
    function fresh(ts) { var age = (now - (+ts || 0) * 1000) / DAY; return age >= 0 && age < 60 ? 1 - age / 60 : 0; }

    if (P.total >= 0.5) {
      // ----- films -----
      var mScored = d.vod.filter(function (m) { return !P.seenM[String(m.stream_id)] && !Hist.isWatched('movie', m.stream_id); }).map(function (m) {
        var c = String(m.category_id), gs = genres(d.vodCatName[c]);
        var g = 0; gs.forEach(function (k) { g = Math.max(g, mGen[k] || 0, (sGen[k] || 0) * 0.5); });
        var taste = (mCat[c] || 0) * 2 + g * 1.2;
        return { item: m, taste: taste, score: taste + rating(m) * 0.35 + fresh(m.added) * 0.4 + Math.random() * 0.05, gs: gs };
      }).filter(function (x) { return x.taste > 0; }).sort(function (a, b) { return b.score - a.score; });
      out.moviesForYou = diversify(mScored, 6, 24).map(function (x) { return x.item; });

      // ----- séries -----
      var sScored = d.ser.filter(function (s) { return !P.seenS[String(s.series_id)]; }).map(function (s) {
        var c = String(s.category_id), gs = genres(s.genre).concat(genres(d.serCatName[c]));
        var g = 0; gs.forEach(function (k) { g = Math.max(g, sGen[k] || 0, (mGen[k] || 0) * 0.6); });
        var taste = (sCat[c] || 0) * 2 + g * 1.5;
        return { item: s, taste: taste, score: taste + rating(s) * 0.35 + fresh(s.last_modified) * 0.4 + Math.random() * 0.05, gs: gs };
      }).filter(function (x) { return x.taste > 0; }).sort(function (a, b) { return b.score - a.score; });
      out.seriesForYou = diversify(sScored, 6, 24).map(function (x) { return x.item; });

      var shownM = {}, shownS = {};
      out.moviesForYou.forEach(function (m) { shownM[m.stream_id] = 1; });
      out.seriesForYou.forEach(function (s) { shownS[s.series_id] = 1; });

      // ----- a favourite genre for each -----
      var gm = topKeys(mGen, 1)[0];
      if (gm) {
        var gmItems = mScored.filter(function (x) { return x.gs.indexOf(gm) >= 0 && !shownM[x.item.stream_id]; }).slice(0, 24).map(function (x) { return x.item; });
        if (gmItems.length >= 6) out.movieGenre = { label: 'Films · parce que tu aimes ' + (LABEL[gm] || gm), items: gmItems };
      }
      var gsk = topKeys(sGen, 1)[0];
      if (gsk) {
        var gsItems = sScored.filter(function (x) { return x.gs.indexOf(gsk) >= 0 && !shownS[x.item.series_id]; }).slice(0, 24).map(function (x) { return x.item; });
        if (gsItems.length >= 6) out.seriesGenre = { label: 'Séries · parce que tu aimes ' + (LABEL[gsk] || gsk), items: gsItems };
      }

      // ----- new arrivals in the profile's tastes -----
      out.newMovies = mScored.filter(function (x) { return fresh(x.item.added) > 0.5 && !shownM[x.item.stream_id]; })
        .sort(function (a, b) { return (+b.item.added || 0) - (+a.item.added || 0); }).slice(0, 20).map(function (x) { return x.item; });
      out.newSeries = sScored.filter(function (x) { return fresh(x.item.last_modified) > 0.5 && !shownS[x.item.series_id]; })
        .sort(function (a, b) { return (+b.item.last_modified || 0) - (+a.item.last_modified || 0); }).slice(0, 20).map(function (x) { return x.item; });
    }

    // ----- live channels usually watched at this time of day -----
    var lt = PS.get('liveTaste', { ch: {}, cat: {} }), h = new Date().getHours();
    function hourBoost(e) {
      if (!e || !e.hours || e.hours.length !== 24) return 0;
      var tot = e.hours.reduce(function (a, b) { return a + b; }, 0) || 1;
      return (e.hours[h] + 0.5 * (e.hours[(h + 23) % 24] + e.hours[(h + 1) % 24])) / tot;
    }
    var chScore = {};
    Object.keys(lt.ch || {}).forEach(function (id) {
      var e = lt.ch[id];
      chScore[id] = e.w * Math.pow(0.5, (now - (e.ts || now)) / (30 * DAY)) * (1 + 2 * hourBoost(e));
    });
    var liveById = {};
    d.live.forEach(function (c) { liveById[String(c.stream_id)] = c; });
    // channels of the favourite categories also count a little
    var catScore = {};
    Object.keys(lt.cat || {}).forEach(function (id) { var e = lt.cat[id]; catScore[id] = e.w * (1 + 2 * hourBoost(e)); });
    var topCats = topKeys(catScore, 3);
    d.live.forEach(function (c) {
      var id = String(c.stream_id);
      if (topCats.indexOf(String(c.category_id)) >= 0 && !chScore[id]) chScore[id] = 0.05 * (catScore[String(c.category_id)] || 0);
    });
    out.channels = topKeys(chScore, 40).map(function (id) { return liveById[id]; }).filter(Boolean)
      .filter(function (c) { return !Profiles.isKids() || T.isKidsCat(d.liveCatName[String(c.category_id)]); }).slice(0, 14);
    return out;
  };

  /** Loads what the computation needs (lists and category names). */
  T.load = function () {
    function names(l) { var o = {}; (l || []).forEach(function (c) { o[String(c.category_id)] = c.category_name; }); return o; }
    function safe(p) { return p.catch(function () { return []; }); }
    return Promise.all([safe(API.vodStreams()), safe(API.seriesList()), safe(API.liveStreams()),
      safe(API.categories('vod')), safe(API.categories('series')), safe(API.categories('live'))]).then(function (r) {
      return {
        vod: Cats.filterItems('vod', r[0]), ser: Cats.filterItems('series', r[1]), live: Cats.filterItems('live', r[2]),
        vodCatName: names(r[3]), serCatName: names(r[4]), liveCatName: names(r[5])
      };
    });
  };

  window.Taste = T;
})();
