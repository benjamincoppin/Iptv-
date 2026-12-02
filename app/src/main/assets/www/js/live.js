/* IPTV+ — TV en direct, style "Direct d'abord" : plein écran + panneau de zapping */
(function () {
  'use strict';

  var L = { open: false };
  var el, cats = [], all = [], byCat = {}, list = [], catId = null, playing = null, triedAlt = false, retried = false;
  var infoTimer, numBuf = '', numTimer, io, sentinelIo, rendered = 0, okHeld = false, pendingOk = null, clockTimer;
  var CHUNK = 120;
  // Pause / rewind of the live stream. shift = null when watching live, otherwise
  // { mode: 'local' (paused on the device) | 'server' (provider's timeshift), offset: ms behind live, paused, pausedAt }
  var shift = null, tsTimer = null;
  var ASPECT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9v6M17 9v6"/></svg>';
  function updateAspectBtn() {
    var b = el && el.querySelector('.aspbtn span');
    if (b) b.textContent = Aspect.get('live') === 'auto' ? 'Auto' : Aspect.labels[Aspect.get('live')].replace(/ \(.*/, '');
  }

  function chanObj(s) {
    return { id: s.stream_id, name: U.cleanName(s.name), icon: s.stream_icon, num: s.num, cat: s.category_id };
  }

  // ---------- phone held upright ----------
  var portrait = false;
  function isPhone() { return !document.body.classList.contains('tv') && !!Native.setVideoBox; }
  function videoH() { return Math.round(window.innerWidth * 9 / 16); }
  function onResize() {
    if (!el) return;
    var p = isPhone() && window.innerHeight > window.innerWidth;
    var changed = p !== portrait;
    portrait = p;
    el.classList.toggle('portrait', p);
    el.classList.toggle('phoneland', isPhone() && !p);
    el.style.setProperty('--vh', videoH() + 'px');
    // the live controls sit under the programme info in portrait, in the channel panel otherwise
    var ts = el.querySelector('.tsctl'), panel = el.querySelector('.panel'), chead = el.querySelector('.chead');
    if (ts && panel && chead) {
      if (p && ts.parentNode !== panel) panel.insertBefore(ts, panel.firstChild);
      else if (!p && ts.parentNode === panel) chead.parentNode.insertBefore(ts, chead.nextSibling);
    }
    if (p) { Native.setVideoBox(0, videoH()); el.classList.remove('nopanel', 'noinfo'); }
    else Native.setVideoBox(0, 0);
    if (changed && !p && el.querySelector('.panel')) hidePanel();
  }
  function toggleFullscreen() {
    if (!Native.setOrientation) return;
    Native.setOrientation(portrait ? 'landscape' : 'portrait');
  }

  L.start = function (o) {
    o = o || {};
    if (L.open) { if (o.id) playById(o.id); if (o.restart) setTimeout(restartProgramme, 300); return; }
    L.open = true;
    var layer = document.getElementById('layer');
    layer.innerHTML = '';
    el = U.html('<div class="lv"><div class="tapzone"></div><div class="loading"><div class="spinner"></div></div></div>');
    layer.appendChild(el);
    layer.classList.add('on');
    document.documentElement.classList.add('playing');
    Nav.pushRoot(layer);
    Nav.handler = onKey;
    NativeEvents.owner = L;
    if (isPhone()) {
      // phone: follows how it is held — portrait = video on top + list below, landscape = full screen
      if (Native.setOrientation) Native.setOrientation('auto'); else Native.setLandscape(true);
      window.addEventListener('resize', onResize);
      onResize();
    } else Native.setLandscape(true);
    el.querySelector('.tapzone').addEventListener('click', function () { if (portrait) return; togglePanel(); });

    Promise.all([API.categories('live'), API.liveStreams()]).then(function (r) {
      if (!L.open) return;
      all = Cats.filterItems('live', r[1]); byCat = {};
      all.forEach(function (s) { (byCat[s.category_id] = byCat[s.category_id] || []).push(s); });
      cats = [{ id: '__fav', name: 'Favoris' }, { id: '__recent', name: 'Récents' }, { id: '__all', name: 'Toutes les chaînes' }]
        .concat(Cats.apply('live', r[0]).filter(function (c) { return byCat[c.category_id]; }).map(function (c) { return { id: c.category_id, name: c.category_name }; }));
      var startId = o.id || Hist.lastLive();
      var start = startId && all.find(function (s) { return String(s.stream_id) === String(startId); });
      if (!start) start = all[0];
      if (!start) { buildUi(); msg('Aucune chaîne disponible sur ce compte.'); return; }
      catId = o.cat || AS.get('lastLiveCat', null) || start.category_id;
      if (!cats.some(function (c) { return String(c.id) === String(catId); })) catId = start.category_id;
      buildUi();
      selectCat(catId, false);
      play(start);
      if (o.id) hidePanel(); else showPanel(true);
      if (o.restart) setTimeout(restartProgramme, 300);
    }).catch(function (e) {
      buildUi();
      msg('Impossible de charger les chaînes : ' + e.message);
    });
  };

  function buildUi() {
    var ld = el.querySelector('.loading'); if (ld) ld.style.display = 'none';
    el.insertAdjacentHTML('beforeend',
      '<div class="panel">' +
        '<div class="cats nav-group" data-pad-top="40"><div class="ph">Catégories</div>' +
          cats.map(function (c) { return '<button class="f cat" data-c="' + U.esc(c.id) + '">' + U.esc(c.name) + '</button>'; }).join('') +
        '</div>' +
        '<div class="chans nav-group" data-pad-top="40"><div class="chead"><button class="ph catpick f"></button><button class="f aspbtn" aria-label="Format d\'image">' + ASPECT_ICON + '<span></span></button></div><div class="tsctl"></div><div class="clist"></div></div>' +
      '</div>' +
      '<div class="tsbadge" style="display:none"></div>' +
      '<div class="pvbar"><button class="f pvb" data-pv="back" aria-label="Retour"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>' +
        '<span class="pvlive"><i></i>DIRECT</span><span class="pvsp"></span>' +
        '<button class="f pvb" data-pv="aspect" aria-label="Format de l\'image">' + ASPECT_ICON + '</button>' +
        '<button class="f pvb pvfs" data-pv="fs" aria-label="Plein écran"><svg class="ico-in" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg><svg class="ico-out" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg></button></div>' +
      '<button class="pvplay" aria-label="Lecture / pause"></button>' +
      '<nav class="lvnav">' + ((document.getElementById('bottombar') || {}).innerHTML || '') + '</nav>' +
      '<div class="infobar"><div class="l1"><span class="cn"></span><span class="tm"></span><span class="rec" style="display:none">● REC</span><span class="q"></span></div><div class="now"></div><div class="pb"><b style="width:0"></b><i style="width:0"></i></div><div class="nx"></div></div>' +
      '<div class="loading" style="display:none"><div class="spinner"></div></div>');
    U.$$('.cat', el).forEach(function (b) { b.addEventListener('click', function () { selectCat(b.dataset.c, true); }); });
    el.querySelector('.aspbtn').addEventListener('click', function () { Aspect.choose('live', updateAspectBtn); });
    el.querySelector('.pvbar').addEventListener('click', function (e) {
      var b = e.target.closest('[data-pv]'); if (!b) return;
      if (b.dataset.pv === 'back') { L.close(); App.returnFromOverlay(); }
      else if (b.dataset.pv === 'aspect') Aspect.choose('live', updateAspectBtn);
      else if (b.dataset.pv === 'fs') toggleFullscreen();
    });
    // app menu at the bottom of the portrait page (same as the other pages)
    U.$$('.lvnav [data-route]', el).forEach(function (b) {
      b.classList.toggle('active', b.dataset.route === 'live');
      b.addEventListener('click', function () {
        var r = b.dataset.route;
        if (r === 'live') return;
        L.close();
        App.go(r);
      });
    });
    el.querySelector('.pvplay').addEventListener('click', function () {
      if (portrait) { togglePause(); return; }
      togglePanel();
    });
    if (isPhone()) onResize();
    bindDrag();
    el.querySelector('.tsctl').addEventListener('click', function (e) {
      var b = e.target.closest('[data-ts]'); if (!b) return;
      var a = b.dataset.ts;
      if (a === 'pause') togglePause();
      else if (a === 'back') seekBy(-60000);
      else if (a === 'back10') seekBy(-600000);
      else if (a === 'fwd') seekBy(60000);
      else if (a === 'live') goLive(true);
      else if (a === 'start') restartProgramme();
      else if (a === 'rec') recToggle(playing);
      updateTs();
    });
    updateAspectBtn();
    var cp = el.querySelector('.catpick');
    cp.addEventListener('click', function () {
      Modal.choose('Catégorie', cats.map(function (c) { return { label: c.name, value: c.id, selected: String(c.id) === String(catId) }; }), function (v) { selectCat(v, true); });
    });
    clearInterval(clockTimer);
    clockTimer = setInterval(updateInfo, 30000);
  }

  function listFor(id) {
    if (id === '__fav') {
      var favIds = Fav.list('live').map(function (f) { return String(f.id); });
      return favIds.map(function (fid) { return all.find(function (s) { return String(s.stream_id) === fid; }); }).filter(Boolean);
    }
    if (id === '__recent') {
      return Hist.recentLive().map(function (r) { return all.find(function (s) { return String(s.stream_id) === String(r.id); }); }).filter(Boolean);
    }
    if (id === '__all') return all;
    return byCat[id] || [];
  }

  function selectCat(id, focus) {
    catId = id;
    AS.set('lastLiveCat', id);
    list = listFor(id);
    U.$$('.cat', el).forEach(function (b) { b.classList.toggle('active', String(b.dataset.c) === String(id)); });
    if (portrait) { var ac = el.querySelector('.cat.active'); if (ac && ac.scrollIntoView) ac.scrollIntoView({ inline: 'center', block: 'nearest' }); }
    var c = cats.find(function (x) { return String(x.id) === String(id); });
    el.querySelector('.catpick').innerHTML = U.esc(c ? c.name : '') + ' · ' + list.length + ' chaîne' + (list.length > 1 ? 's' : '') + ' <span class="catarrow">▾</span>';
    API.clearEpgQueue();
    var box = el.querySelector('.clist');
    box.innerHTML = '';
    rendered = 0;
    el.querySelector('.chans').scrollTop = 0;
    if (!list.length) {
      box.innerHTML = '<div class="muted" style="padding:10px;font-size:13px;line-height:1.5">' +
        (id === '__fav' ? 'Aucune chaîne favorite. Maintiens OK (ou appui long) sur une chaîne pour l\'ajouter.' : 'Aucune chaîne.') + '</div>';
      if (focus) Nav.focus(el.querySelector('.cat.active'));
      return;
    }
    var idx = playing ? list.findIndex(function (s) { return s.stream_id === playing.stream_id; }) : -1;
    renderMore(Math.max(CHUNK, idx + 30));
    if (focus) {
      var target = (idx >= 0 && box.querySelector('[data-id="' + playing.stream_id + '"]')) || box.querySelector('.ch');
      Nav.focus(target);
    }
  }

  function renderMore(n) {
    var box = el.querySelector('.clist');
    var end = Math.min(list.length, rendered + (n || CHUNK));
    var html = '';
    for (var i = rendered; i < end; i++) {
      var s = list[i];
      html += '<button class="f ch' + (playing && s.stream_id === playing.stream_id ? ' playing' : '') + '" data-id="' + s.stream_id + '" data-i="' + i + '">' +
        '<span class="n">' + U.esc(s.num || i + 1) + '</span>' +
        '<span class="lg">' + (s.stream_icon ? U.img(s.stream_icon) : U.esc(U.initials(U.cleanName(s.name)).slice(0, 6))) + '</span>' +
        '<span class="tx"><span class="nm" style="display:block">' + U.esc(U.cleanName(s.name)) + '</span><span class="eg" style="display:block"></span></span>' +
        (Fav.has('live', s.stream_id) ? '<span style="color:var(--accent);font-size:12px">★</span>' : '') +
        '<span class="dot"></span></button>';
    }
    var old = box.querySelector('.sentinel'); if (old) old.remove();
    box.insertAdjacentHTML('beforeend', html);
    U.$$('.ch', box).slice(rendered).forEach(function (b) {
      b.addEventListener('click', function () { onChannelClick(b); });
      b.addEventListener('contextmenu', function (e) { e.preventDefault(); channelMenu(list[+b.dataset.i]); });
      observeEpg(b);
    });
    rendered = end;
    if (rendered < list.length) {
      var sen = U.html('<div class="sentinel" style="height:1px"></div>');
      box.appendChild(sen);
      if ('IntersectionObserver' in window) {
        if (!sentinelIo) sentinelIo = new IntersectionObserver(function (ents) { ents.forEach(function (en) { if (en.isIntersecting) renderMore(); }); }, { root: el.querySelector('.chans'), rootMargin: '400px' });
        sentinelIo.observe(sen);
      } else renderMore(list.length);
    }
  }

  function observeEpg(b) {
    if (!('IntersectionObserver' in window)) return;
    if (!io) io = new IntersectionObserver(function (ents) {
      ents.forEach(function (en) {
        if (!en.isIntersecting) return;
        var btn = en.target; io.unobserve(btn);
        var id = btn.dataset.id;
        API.epgQueued(id, 2).then(function (ep) {
          var nn = API.nowNext(ep), sp = btn.querySelector('.eg');
          if (sp && nn.now) sp.textContent = nn.now.title;
        });
      });
    }, { root: el.querySelector('.chans'), rootMargin: '100px' });
    io.observe(b);
  }

  function onChannelClick(b) {
    var s = list[+b.dataset.i];
    if (!s) return;
    if (playing && s.stream_id === playing.stream_id) { if (portrait) toggleFullscreen(); else hidePanel(); return; }
    play(s);
  }

  function play(s) {
    if (s) s._langFor = null;
    playing = s; triedAlt = false; retried = false;
    shift = null;
    U.$$('.ch.playing', el).forEach(function (b) { b.classList.remove('playing'); });
    var b = el.querySelector('.ch[data-id="' + s.stream_id + '"]'); if (b) b.classList.add('playing');
    var m = el.querySelector('.lvmsg'); if (m) m.remove();
    el.querySelector('.panel ~ .loading').style.display = '';
    Hist.pushLive(chanObj(s));
    if (window.Taste) Taste.liveWatch(chanObj(s), function () { return L.open && playing === s; });
    startStream(API.liveFormat());
    updateInfo();
    updateTs();
    flashInfo();
  }
  function startStream(fmt) {
    playing._fmt = fmt;
    if (Settings.get('player') === 'external') {
      if (Native.openExternal(API.liveUrl(playing.stream_id, fmt), playing.name)) return;
    }
    Aspect.apply('live');
    Native.play(API.liveUrl(playing.stream_id, fmt), 0);
  }
  function playById(id) {
    var s = all.find(function (x) { return String(x.stream_id) === String(id); });
    if (s) { play(s); hidePanel(); }
  }

  function zap(d) {
    if (!list.length || !playing) return;
    var i = list.findIndex(function (s) { return s.stream_id === playing.stream_id; });
    i = i < 0 ? 0 : (i + d + list.length) % list.length;
    play(list[i]);
  }

  L.onEvent = function (type, data) {
    var ld = el && el.querySelector('.panel ~ .loading');
    if (type === 'prepared' || type === 'rendering' || type === 'buffered') {
      // preferred language as soon as the tracks are known (checked a few times, tracks can arrive late)
      if (playing && playing._langFor !== playing.stream_id + ':' + (shift ? shift.mode : '')) {
        var key = playing.stream_id + ':' + (shift ? shift.mode : '');
        [300, 1500, 4000].forEach(function (ms) { setTimeout(function () { if (playing && playing._langFor !== key && Player.applyAudioPref()) playing._langFor = key; }, ms); });
      }
      if (ld) ld.style.display = 'none';
      if (playing && Settings.get('liveFormat') === 'auto') API.workingLiveFormat = playing._fmt;
      updateInfo();
    } else if (type === 'buffering') {
      if (ld) ld.style.display = '';
    } else if (type === 'completed') {
      // live streams should not end: reconnect (in rewind mode, continue from where it stopped)
      if (playing && shift && shift.mode === 'server') playServerAt(Date.now() - behind());
      else if (playing) startStream(playing._fmt);
    } else if (type === 'error') {
      if (!playing) return;
      if (shift && shift.mode === 'server') {
        U.toast('Retour en arrière impossible sur cette chaîne pour le moment');
        goLive(false);
        return;
      }
      if (!triedAlt && Settings.get('liveFormat') === 'auto') {
        triedAlt = true;
        startStream(playing._fmt === 'm3u8' ? 'ts' : 'm3u8');
        return;
      }
      if (!retried) { retried = true; setTimeout(function () { if (L.open && playing) startStream(playing._fmt); }, 1500); return; }
      if (ld) ld.style.display = 'none';
      msg('Cette chaîne ne répond pas pour le moment (code ' + data.what + '). Essaie une autre chaîne ou change le format du direct dans les Paramètres.');
    }
  };

  function msg(t) {
    var m = el.querySelector('.lvmsg'); if (m) m.remove();
    el.insertAdjacentHTML('beforeend', '<div class="lvmsg">' + U.esc(t) + '</div>');
  }

  function updateInfo() {
    if (!el || !playing) return;
    var ib = el.querySelector('.infobar'); if (!ib) return;
    var s = playing;
    ib.querySelector('.cn').textContent = (s.num ? s.num + ' · ' : '') + U.cleanName(s.name);
    ib.querySelector('.q').textContent = (s._fmt || '').toUpperCase() + (Fav.has('live', s.stream_id) ? '  ★' : '');
    var rec = window.Recordings && Recordings.activeFor(s.stream_id);
    ib.querySelector('.rec').style.display = rec ? '' : 'none';
    // In pause / rewind, show the programme being watched (it may be an earlier one)
    var lag = behind(), at = Date.now() - lag;
    var src;
    if (lag > 30000) {
      var g = API.guideFor && API.guideFor(s.stream_id);
      src = g ? Promise.resolve(g) : (canRewind() ? API.fullEpg(s.stream_id).catch(function () { return API.epg(s.stream_id, 4); }) : API.epg(s.stream_id, 4));
    } else src = API.epg(s.stream_id, 4);
    src.then(function (ep) {
      if (!el || playing !== s) return;
      var nn = API.nowNext(ep, at);
      // guide without the earlier programmes: show the current one rather than nothing
      if (!nn.now && lag > 30000) { nn = API.nowNext(ep); at = Date.now(); lag = 0; }
      ib.querySelector('.tm').textContent = nn.now ? U.hm(nn.now.start) + ' – ' + U.hm(nn.now.end) : U.hm(new Date(at));
      ib.querySelector('.now').textContent = nn.now ? nn.now.title : 'Programme non disponible';
      shownProg = nn.now || null;
      var span = nn.now ? nn.now.end - nn.now.start : 0;
      if (dragging) return;
      var pct = span > 0 ? Math.max(0, Math.min(100, (at - nn.now.start) / span * 100)) : 0;
      // lighter part = what is already aired (up to the live point) when watching behind live
      var livePct = span > 0 && lag > 30000 ? Math.max(0, Math.min(100, (Date.now() - nn.now.start) / span * 100)) : 0;
      ib.querySelector('.pb i').style.width = pct + '%';
      var ghost = ib.querySelector('.pb b');
      if (ghost) ghost.style.width = livePct + '%';
      ib.querySelector('.nx').textContent = nn.next ? 'Ensuite : ' + U.hm(nn.next.start) + ' ' + nn.next.title : '';
    });
  }

  // ---------- pause / rewind ----------
  // ---------- dragging the programme bar (phone): move back / forward in the programme ----------
  var shownProg = null, dragging = false;
  function bindDrag() {
    var pb = el.querySelector('.infobar .pb');
    if (!pb) return;
    var tip = document.createElement('span'); tip.className = 'pbtip'; pb.appendChild(tip);
    function timeAt(f) {
      var p = shownProg, now = Date.now();
      return Math.min(now, p.start + f * (p.end - p.start));
    }
    U.dragBar(pb, {
      onStart: function () {
        if (!playing || !shownProg) return false;
        if (!canRewind()) { U.toast('Cette chaîne n\'a pas de replay : seule la pause est possible'); return false; }
        dragging = true;
        el.classList.remove('noinfo');
        clearTimeout(infoTimer);
      },
      onMove: function (f) {
        var t = timeAt(f), p = shownProg;
        pb.querySelector('i').style.width = Math.max(0, Math.min(100, (t - p.start) / (p.end - p.start) * 100)) + '%';
        tip.textContent = Date.now() - t < 45000 ? 'Direct' : U.hm(t);
        tip.style.left = (f * 100) + '%';
      },
      onEnd: function (f) {
        dragging = false;
        var t = timeAt(f);
        if (Date.now() - t < 45000) goLive(true);
        else if (Date.now() - t > maxBehind()) U.toast('Limite du replay atteinte');
        else playServerAt(t);
        flashInfo();
      },
      onCancel: function () { dragging = false; updateInfo(); }
    });
  }

  function behind() {
    if (!shift) return 0;
    return shift.offset + (shift.paused ? Date.now() - shift.pausedAt : 0);
  }
  function canRewind() { return playing && API.hasArchive(playing); }
  function maxBehind() { return playing ? (+playing.tv_archive_duration || 0) * 86400000 - 10 * 60000 : 0; }

  function togglePause() {
    if (!playing) return;
    if (shift && shift.paused) {
      shift.offset = behind();
      shift.paused = false;
      // the device keeps about an hour of buffer; beyond that, continue from the provider's replay
      if (shift.mode === 'local' && shift.offset > 55 * 60000 && canRewind()) playServerAt(Date.now() - shift.offset);
      else Native.resume();
    } else {
      if (!shift) shift = { mode: 'local', offset: 0 };
      shift.paused = true;
      shift.pausedAt = Date.now();
      Native.pause();
    }
    updateTs();
    flashInfo();
  }

  function seekBy(delta) {
    if (!playing) return;
    if (!canRewind()) {
      U.toast(delta < 0 ? 'Retour en arrière indisponible : cette chaîne n\'a pas de replay (la pause fonctionne)' : 'Tu es déjà en direct');
      return;
    }
    var target = behind() - delta;
    if (target < 45000) { goLive(true); return; }
    if (target > maxBehind()) { target = maxBehind(); U.toast('Limite du replay atteinte'); }
    playServerAt(Date.now() - target);
  }

  function playServerAt(t) {
    var start = Math.floor(t / 60000) * 60000, now = Date.now();
    var url = API.replayUrl(playing.stream_id, { start: start, end: now + 3 * 3600000 });
    shift = { mode: 'server', offset: now - start, paused: false };
    var ld = el && el.querySelector('.panel ~ .loading'); if (ld) ld.style.display = '';
    Aspect.apply('live');
    Native.play(url, 0);
    updateTs();
    flashInfo();
  }

  function goLive(toast) {
    if (!playing) return;
    var was = shift;
    shift = null;
    if (was && was.mode === 'local' && !was.paused && was.offset < 2000) { Native.resume(); }
    else startStream(playing._fmt || API.liveFormat());
    if (toast) U.toast('Retour au direct');
    updateTs();
  }

  function restartProgramme() {
    if (!playing) return;
    if (!canRewind()) { U.toast('Cette chaîne n\'a pas de replay'); return; }
    API.epg(playing.stream_id, 4).then(function (ep) {
      var nn = API.nowNext(ep);
      if (!nn.now) { U.toast('Programme en cours inconnu'); return; }
      playServerAt(nn.now.start);
      U.toast('Depuis le début : ' + nn.now.title);
    });
  }

  function recToggle(s) {
    if (!s || !window.Recordings) return;
    var r = Recordings.activeFor(s.stream_id);
    if (r) { Recordings.stop(r.id); U.toast('Enregistrement arrêté'); setTimeout(L.refreshInfo, 800); }
    else Recordings.recordNow(s, function () { setTimeout(L.refreshInfo, 1500); });
  }

  function minsLabel(ms) {
    var m = Math.round(ms / 60000);
    return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + U.pad(m % 60);
  }

  function updatePlayBtn() {
    var b = el && el.querySelector('.pvplay');
    if (b) b.classList.toggle('paused', !!(shift && shift.paused));
  }

  var badgeKey = '', badgeTimer = null;
  function updateBadge() {
    updatePlayBtn();
    var badge = el && el.querySelector('.tsbadge');
    if (!badge) return;
    if (!shift) { badge.style.display = 'none'; badgeKey = ''; clearTimeout(badgeTimer); return; }
    var b = behind();
    var key = (shift.paused ? 'p' : 'd' + Math.round(b / 60000));
    if (key !== badgeKey) {
      badgeKey = key;
      badge.style.display = '';
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(function () { if (badge) badge.style.display = 'none'; }, 5000);
    }
    badge.innerHTML = (shift.paused ? '❚❚ En pause' : '◀◀ Différé') + (b > 30000 ? ' · −' + U.esc(minsLabel(b)) : '') +
      '<small>' + (canRewind() ? '◀ ▶ : −/+ 1 min · ' : '') + 'OK : panneau (Pause, Direct)</small>';
  }

  function updateTs() {
    if (!el) return;
    updateInfo();
    var ctl = el.querySelector('.tsctl');
    clearInterval(tsTimer); tsTimer = null;
    updateBadge();
    if (shift && shift.paused) tsTimer = setInterval(function () { updateBadge(); updateInfo(); }, 15000);
    if (ctl && playing) {
      var focusedTs = Nav.current && ctl.contains(Nav.current) ? Nav.current.dataset.ts : null;
      var rec = window.Recordings && Recordings.supported() && Recordings.activeFor(playing.stream_id);
      var h = '<button class="f tsb" data-ts="pause">' + (shift && shift.paused ? '▶ Reprendre' : '❚❚ Pause') + '</button>';
      if (canRewind()) h += '<button class="f tsb" data-ts="back">−1 min</button><button class="f tsb" data-ts="back10">−10 min</button><button class="f tsb" data-ts="start">⏮ Début</button>';
      if (shift && shift.mode === 'server') h += '<button class="f tsb" data-ts="fwd">+1 min</button>';
      if (shift) h += '<button class="f tsb live" data-ts="live">● Direct</button>';
      if (window.Recordings && Recordings.supported()) h += '<button class="f tsb' + (rec ? ' recon' : '') + '" data-ts="rec">' + (rec ? '■ Arrêter l\'enreg.' : '● Enregistrer') + '</button>';
      ctl.innerHTML = h;
      if (focusedTs) { var nb = ctl.querySelector('[data-ts="' + focusedTs + '"]') || ctl.querySelector('.tsb'); if (nb) Nav.focus(nb, { noScroll: true }); }
    }
  }
  L.refreshInfo = function () { updateInfo(); updateTs(); };

  // App back from the background: the paused position is kept, otherwise restart the stream
  L.onResume = function () {
    if (!playing) return;
    if (shift && shift.paused) return;
    if (shift && shift.mode === 'server') playServerAt(Date.now() - behind());
    else { shift = null; startStream(playing._fmt || API.liveFormat()); updateTs(); }
  };

  function panelOpen() { return el && !el.classList.contains('nopanel'); }
  function showPanel(focusPlaying) {
    el.classList.remove('nopanel'); el.classList.remove('noinfo');
    clearTimeout(infoTimer);
    var b = playing && el.querySelector('.ch[data-id="' + playing.stream_id + '"]');
    if (!b && playing && list.indexOf(playing) >= 0) { renderMore(list.indexOf(playing) - rendered + 20); b = el.querySelector('.ch[data-id="' + playing.stream_id + '"]'); }
    Nav.focus(b || el.querySelector('.ch') || el.querySelector('.cat.active') || el.querySelector('.cat'));
  }
  function hidePanel() {
    if (portrait) return;
    el.classList.add('nopanel');
    flashInfo();
    if (document.activeElement) document.activeElement.blur();
  }
  function togglePanel() { if (panelOpen()) hidePanel(); else showPanel(true); }
  function flashInfo() {
    if (!el) return;
    el.classList.remove('noinfo');
    clearTimeout(infoTimer);
    infoTimer = setTimeout(function () { if (el && !panelOpen() && !portrait) el.classList.add('noinfo'); }, 5000);
  }

  function channelMenu(s) {
    if (!s) return;
    var fav = Fav.has('live', s.stream_id);
    Modal.choose(U.cleanName(s.name), [
      { label: fav ? 'Retirer des favoris' : 'Ajouter aux favoris', value: 'fav' },
      { label: 'Regarder', value: 'play' }
    ].concat(window.Recordings && Recordings.supported() ? [Recordings.activeFor(s.stream_id) ? { label: '■ Arrêter l\'enregistrement', value: 'rec' } : { label: '● Enregistrer le programme en cours', value: 'rec' }] : [])
     .concat(playing && s.stream_id === playing.stream_id ? [{ label: shift && shift.paused ? '▶ Reprendre la lecture' : '❚❚ Mettre en pause', value: 'pause' }] : [])
     .concat(playing && s.stream_id === playing.stream_id && API.hasArchive(s) ? [{ label: '⏮ Revoir depuis le début du programme', value: 'restart' }] : [])
     .concat(API.hasArchive(s) ? [{ label: 'Replay (' + s.tv_archive_duration + ' derniers jours)', value: 'replay' }] : []).concat([
      { label: 'Format d\'image : ' + Aspect.labels[Aspect.get('live')], value: 'aspect' },
      { label: 'Ouvrir dans un lecteur externe', value: 'ext' }
    ]), function (v) {
      if (v === 'fav') {
        var added = Fav.toggle('live', chanObj(s));
        U.toast(added ? 'Ajoutée aux favoris' : 'Retirée des favoris');
        var b = el.querySelector('.ch[data-id="' + s.stream_id + '"]');
        if (catId === '__fav') selectCat('__fav', false);
        else if (b) { var star = b.querySelector('span[style*="accent"]'); if (added && !star) b.querySelector('.dot').insertAdjacentHTML('beforebegin', '<span style="color:var(--accent);font-size:12px">★</span>'); if (!added && star) star.remove(); }
        updateInfo();
      } else if (v === 'play') play(s);
      else if (v === 'rec') recToggle(s);
      else if (v === 'pause') { togglePause(); hidePanel(); }
      else if (v === 'restart') { restartProgramme(); hidePanel(); }
      else if (v === 'replay') { L.close(); App.go('replay', { id: s.stream_id }); }
      else if (v === 'aspect') setTimeout(function () { Aspect.choose('live', updateAspectBtn); }, 0);
      else if (v === 'ext') { if (!Native.openExternal(API.liveUrl(s.stream_id), s.name)) U.toast('Aucun lecteur externe installé'); }
    });
  }

  function onKey(e, act) {
    if (Modal.isOpen()) return false;
    if (act === 'digit') {
      numBuf += String(e.keyCode - 48);
      var ne = el.querySelector('.numentry');
      if (!ne) { el.insertAdjacentHTML('beforeend', '<div class="numentry"></div>'); ne = el.querySelector('.numentry'); }
      ne.textContent = numBuf;
      clearTimeout(numTimer);
      numTimer = setTimeout(function () {
        var n = numBuf; numBuf = ''; var x = el.querySelector('.numentry'); if (x) x.remove();
        var s = all.find(function (c) { return String(c.num) === n; });
        if (s) { play(s); } else U.toast('Chaîne ' + n + ' introuvable');
      }, 1400);
      return true;
    }
    if (!panelOpen()) {
      if (act === 'up') { zap(-1); return true; }
      if (act === 'down') { zap(1); return true; }
      if (act === 'ok') { showPanel(true); return true; }
      if (act === 'left') { if (canRewind()) seekBy(-60000); else if (shift) flashInfo(); else showPanel(true); return true; }
      if (act === 'right') {
        if (shift && shift.mode === 'server') seekBy(60000);
        else if (shift && shift.paused) togglePause();
        else if (el.classList.contains('noinfo')) flashInfo(); else el.classList.add('noinfo');
        return true;
      }
      return true;
    }
    var cur = Nav.current;
    if (act === 'ok' && cur && cur.classList.contains('ch')) {
      // Short press = play (on key release), long press = channel menu
      if (e.repeat) {
        if (!okHeld && pendingOk) { okHeld = true; pendingOk = null; channelMenu(list[+cur.dataset.i]); }
        return true;
      }
      pendingOk = cur;
      return true;
    }
    if (act === 'right' && cur && cur.classList.contains('ch')) { hidePanel(); return true; }
    if (act === 'right' && cur && cur.classList.contains('cat')) {
      var b = playing && el.querySelector('.ch.playing');
      Nav.focus(b || el.querySelector('.ch') || cur);
      return true;
    }
    return false;
  }
  document.addEventListener('keyup', function (e) {
    if (e.keyCode !== 13 && e.keyCode !== 23) return;
    var p = pendingOk;
    pendingOk = null; okHeld = false;
    if (p && L.open && p.isConnected && !Modal.isOpen()) onChannelClick(p);
  });

  L.mediaKey = function (k) {
    if (k === 'chup' || k === 'next') zap(-1);
    else if (k === 'chdown' || k === 'prev') zap(1);
    else if (k === 'info') flashInfo();
    else if (k === 'guide') { L.close(); App.go('guide'); }
    else if (k === 'menu' || k === 'yellow') { if (playing) channelMenu(playing); }
    else if (k === 'blue') Aspect.choose('live', updateAspectBtn);
    else if (k === 'stop') L.close();
    else if (k === 'playpause') togglePause();
    else if (k === 'pause') { if (!shift || !shift.paused) togglePause(); }
    else if (k === 'play') { if (shift && shift.paused) togglePause(); }
    else if (k === 'rew') seekBy(-60000);
    else if (k === 'ff') { if (shift) seekBy(60000); }
    else if (k === 'red') recToggle(playing);
  };

  L.back = function () {
    if (Modal.isOpen()) { Modal.close(); return true; }
    if (isPhone() && !portrait && Native.setOrientation) { toggleFullscreen(); return true; } // full screen → back to portrait
    if (!panelOpen() && playing && !portrait) { showPanel(true); return true; }
    L.close();
    App.returnFromOverlay();
    return true;
  };

  L.close = function () {
    if (!L.open) return;
    try { closeInner(); } catch (e) {
      try { Native.log('live close: ' + e.message); Native.stop(); } catch (e2) { }
      L.open = false; NativeEvents.owner = null; Nav.handler = null;
      var ly = document.getElementById('layer'); Nav.popRoot(ly); ly.classList.remove('on'); ly.innerHTML = '';
      document.documentElement.classList.remove('playing');
    }
  };
  function closeInner() {
    L.open = false;
    Native.stop();
    window.removeEventListener('resize', onResize);
    if (Native.setVideoBox) Native.setVideoBox(0, 0);
    if (Native.setOrientation && isPhone()) Native.setOrientation('free'); else Native.setLandscape(false);
    portrait = false;
    API.clearEpgQueue();
    clearTimeout(infoTimer); clearInterval(clockTimer); clearInterval(tsTimer);
    shift = null;
    if (io) { io.disconnect(); io = null; }
    if (sentinelIo) { sentinelIo.disconnect(); sentinelIo = null; }
    NativeEvents.owner = null;
    var layer = document.getElementById('layer');
    Nav.popRoot(layer);
    Nav.handler = null;
    layer.classList.remove('on'); layer.innerHTML = '';
    document.documentElement.classList.remove('playing');
    el = null; playing = null;
  }

  window.Live = L;
})();
