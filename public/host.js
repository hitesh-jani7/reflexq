/* ReflexQ – teacher screen */
(() => {
  const $ = id => document.getElementById(id);
  const esc = window.RQ_esc, SH = window.RQ_SHAPES, L = window.RQ_LETTERS;
  const COLORS = ['var(--red)', 'var(--blue)', 'var(--yellow)', 'var(--green)'];
  const socket = io({ transports: ['websocket', 'polling'] });

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  let questions = [];
  let session = store.get('rq_session', null); // { pin, hostToken }
  let state = 'setup';
  let current = -1;
  let rec = null; // this game's local record of everything
  let tickTimer = null;
  let info = { base: location.origin, passwordRequired: false };
  let lockUntil = 0; // ignores an accidental double-press that would skip a fresh question

  // ------------------------------------------------------------ helpers
  function show(id) {
    for (const s of document.querySelectorAll('.screen')) s.classList.toggle('hidden', s.id !== id);
  }
  function saveRec() {
    if (!rec) return;
    if (!store.set('rq_rec_' + rec.pin, rec)) {
      // storage full (usually images) – keep results, drop images
      const slim = { ...rec, questions: rec.questions.map(q => ({ ...q, image: '' })) };
      store.set('rq_rec_' + rec.pin, slim);
    }
    const hist = store.get('rq_history', []).filter(p => p !== rec.pin);
    hist.unshift(rec.pin);
    for (const old of hist.splice(25)) store.del('rq_rec_' + old);
    store.set('rq_history', hist);
  }
  function fmtDate(d) { return new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  function toggleFs() {
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {});
  }
  $('fsBtn1').onclick = toggleFs; $('fsBtn2').onclick = toggleFs;

  // keep a free cloud server awake while this screen is open
  setInterval(() => fetch('/health', { cache: 'no-store' }).catch(() => {}), 4 * 60 * 1000);

  fetch('/info').then(r => r.json()).then(j => {
    info = j;
    $('pwField').classList.toggle('hidden', !j.passwordRequired);
  }).catch(() => {});

  // ------------------------------------------------------------ setup: loading questions
  const SAMPLE = [
    { q: 'The normal resting membrane potential of a ventricular muscle fibre is about:', options: ['-90 mV', '-70 mV', '-55 mV', '+30 mV'], correct: 0, time: 20 },
    { q: 'The normal pacemaker of the human heart is the:', options: ['AV node', 'SA node', 'Bundle of His', 'Purkinje fibres'], correct: 1, time: 20 },
    { q: 'Glucagon is secreted by which cells of the pancreatic islets?', options: ['Beta cells', 'Delta cells', 'Alpha cells', 'PP cells'], correct: 2, time: 20 },
    { q: 'Tidal volume of a healthy adult at rest is approximately:', options: ['150 mL', '500 mL', '1200 mL', '3000 mL'], correct: 1, time: 20 },
    { q: 'Most of the carbon dioxide in blood is transported as:', options: ['Dissolved CO2', 'Carbaminohaemoglobin', 'Carbonic acid', 'Bicarbonate ions'], correct: 3, time: 20 },
    { q: 'A rise in body temperature shifts the oxygen–haemoglobin dissociation curve to the right.', options: ['True', 'False'], correct: 0, time: 15 }
  ];

  // RQ_SCORING_V1 ------------------------------------------- quiz scoring defaults
  const savedScoring = store.get('rq_scoring', null);
  if (savedScoring) {
    $('defMode').value = savedScoring.mode === 'fixed' ? 'fixed' : 'speed';
    $('defPoints').value = savedScoring.points;
    $('negOn').checked = !!savedScoring.negOn;
    $('defNeg').value = savedScoring.neg;
  }
  function readScoring() {
    const pts = Math.round(Number($('defPoints').value));
    const neg = Math.round(Math.abs(Number($('defNeg').value)));
    return {
      mode: $('defMode').value === 'fixed' ? 'fixed' : 'speed',
      points: Number.isFinite(pts) && pts >= 0 ? Math.min(100000, pts) : 1000,
      negOn: $('negOn').checked,
      neg: Number.isFinite(neg) ? Math.min(100000, neg) : 0
    };
  }
  // the scoring a question will actually use: its own Excel values, else the quiz defaults
  function effScoring(q, s) {
    s = s || readScoring();
    return {
      points: q.points != null ? q.points : s.points,
      mode: q.mode || s.mode,
      neg: q.neg != null ? q.neg : (s.negOn ? s.neg : 0)
    };
  }
  function onScoringChange() {
    $('negRow').classList.toggle('off', !$('negOn').checked);
    $('defNeg').disabled = !$('negOn').checked;
    store.set('rq_scoring', readScoring());
    renderPreview();
  }
  for (const id of ['defMode', 'defPoints', 'negOn', 'defNeg']) { $(id).addEventListener('input', onScoringChange); $(id).addEventListener('change', onScoringChange); }
  $('negRow').classList.toggle('off', !$('negOn').checked);
  $('defNeg').disabled = !$('negOn').checked;

  function scoringBadge(q) {
    const e = effScoring(q);
    const own = k => q[k] != null && q[k] !== '';
    const part = (k, text, cls) => own(k) ? `<b class="${cls || ''}">${text}</b>` : `<span class="${cls || ''}">${text}</span>`;
    return `<span class="badge">${part('points', `${e.points} pts`)} · ${part('mode', e.mode === 'fixed' ? 'Fixed' : 'Speed')}${e.neg ? ` · ${part('neg', `−${e.neg} if wrong`, 'neg')}` : (own('neg') ? ` · ${part('neg', 'no negative')}` : '')}</span>`;
  }

  function setQuestions(list, title, msg) {
    questions = list;
    if (title && !$('title').value) $('title').value = title;
    store.set('rq_lastQuiz', { title: $('title').value, questions }) ||
      store.set('rq_lastQuiz', { title: $('title').value, questions: questions.map(q => ({ ...q, image: /^data:/.test(q.image) ? '' : q.image })) });
    renderPreview();
    if (msg) $('parseMsg').innerHTML = msg;
  }

  function renderPreview() {
    $('previewCard').style.display = questions.length ? '' : 'none';
    $('qCountTitle').textContent = `${questions.length} question${questions.length === 1 ? '' : 's'}`;
    $('qlist').innerHTML = questions.map((q, i) => `
      <div class="qitem">
        <div class="n">${i + 1}</div>
        <div><div class="t">${esc(q.q)}</div>
          <div class="o">${q.options.map((o, k) => k === q.correct ? `<b>${L[k]}. ${esc(o)} ✓</b>` : `${L[k]}. ${esc(o)}`).join(' &nbsp; ')}</div>
          ${q.image ? `<img src="${esc(q.image)}" style="max-height:70px;margin-top:6px;border-radius:4px">` : ''}</div>
        <div style="display:grid;gap:6px;justify-items:end">
          <span class="tm">${q.time}s</span>
          ${scoringBadge(q)}
          <a href="#" class="link" style="font-size:13px" data-img="${i}">${q.image ? 'Change image' : 'Add image'}</a>
          ${q.image ? `<a href="#" class="link" style="font-size:13px;color:var(--bad)" data-noimg="${i}">Remove</a>` : ''}
        </div>
      </div>`).join('');
  }

  $('qlist').addEventListener('click', e => {
    const a = e.target.closest('a'); if (!a) return;
    e.preventDefault();
    if (a.dataset.noimg != null) { questions[+a.dataset.noimg].image = ''; setQuestions(questions); return; }
    const i = +a.dataset.img;
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = () => inp.files[0] && shrinkImage(inp.files[0]).then(url => { questions[i].image = url; setQuestions(questions); });
    inp.click();
  });

  function shrinkImage(file) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, 1280 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        res(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = rej;
      img.src = URL.createObjectURL(file);
    });
  }

  function parseWorkbook(buf) {
    const wb = XLSX.read(buf, { type: 'array' });
    const name = wb.SheetNames.find(n => /question/i.test(n)) || wb.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
    let start = 0;
    for (let i = 0; i < Math.min(10, rows.length); i++) if (/question/i.test(String(rows[i][0] || ''))) { start = i + 1; break; }
    const out = [], errs = [], warns = [];
    const cell = (row, k) => String(row[k] == null ? '' : row[k]).trim();
    const numCell = s => Number(String(s).replace(/[,\s]/g, '').replace(/^[−–]/, '-'));
    for (let r = start; r < rows.length; r++) {
      const row = rows[r] || [];
      if (row.every(c => String(c == null ? '' : c).trim() === '')) continue;
      const q = cell(row, 0);
      const opts = [1, 2, 3, 4].map(k => cell(row, k));
      while (opts.length && !opts[opts.length - 1]) opts.pop();
      if (!q) { errs.push(`Row ${r + 1}: the question is empty.`); continue; }
      if (opts.length < 2 || opts.some(o => !o)) { errs.push(`Row ${r + 1}: fill at least Option A and Option B, without gaps.`); continue; }
      const c = cell(row, 5);
      let idx = -1;
      if (/^[A-Da-d]$/.test(c)) idx = c.toUpperCase().charCodeAt(0) - 65;
      else if (/^[1-4]$/.test(c)) idx = +c - 1;
      else idx = opts.findIndex(o => o.toLowerCase() === c.toLowerCase());
      if (idx < 0 || idx >= opts.length) { errs.push(`Row ${r + 1}: correct answer "${c}" must be A, B, C or D (an option that is filled in).`); continue; }
      const t = parseInt(cell(row, 6), 10);
      // optional scoring columns: I = Points, J = Scoring (Speed/Fixed), K = Negative marks
      const pRaw = cell(row, 8), mRaw = cell(row, 9), nRaw = cell(row, 10);
      let points = null, mode = null, neg = null;
      if (pRaw) {
        const v = numCell(pRaw);
        if (Number.isFinite(v) && v >= 0) points = Math.min(100000, Math.round(v));
        else warns.push(`Row ${r + 1}: Points "${pRaw}" is not a number – the quiz default will be used.`);
      }
      if (mRaw) {
        if (/^s/i.test(mRaw)) mode = 'speed';
        else if (/^f/i.test(mRaw)) mode = 'fixed';
        else warns.push(`Row ${r + 1}: Scoring "${mRaw}" should be Speed or Fixed – the quiz default will be used.`);
      }
      if (nRaw) {
        const v = Math.abs(numCell(nRaw));
        if (Number.isFinite(v)) neg = Math.min(100000, Math.round(v));
        else warns.push(`Row ${r + 1}: Negative "${nRaw}" is not a number – the quiz default will be used.`);
      }
      out.push({ q, options: opts, correct: idx, time: t >= 5 && t <= 240 ? t : 20, image: cell(row, 7), points, mode, neg });
    }
    return { out, errs, warns };
  }

  function loadFile(file) {
    const fr = new FileReader();
    fr.onload = () => {
      try {
        const { out, errs, warns } = parseWorkbook(new Uint8Array(fr.result));
        const base = file.name.replace(/\.(xlsx|xls|csv)$/i, '').replace(/[_-]+/g, ' ');
        if (!out.length) { $('parseMsg').innerHTML = `<div class="err">No questions could be read from ${esc(file.name)}.\n${esc(errs.slice(0, 8).join('\n'))}</div>`; return; }
        setQuestions(out, base === 'ReflexQ Questions Template' ? '' : base,
          `<div class="msg">Loaded ${out.length} questions from ${esc(file.name)}.</div>` +
          (errs.length ? `<div class="err" style="margin-top:6px">${errs.length} row(s) skipped:\n${esc(errs.slice(0, 8).join('\n'))}${errs.length > 8 ? '\n…' : ''}</div>` : '') +
          (warns.length ? `<div class="err" style="margin-top:6px;color:var(--yellow)">${esc(warns.slice(0, 8).join('\n'))}${warns.length > 8 ? '\n…' : ''}</div>` : ''));
      } catch (e) {
        $('parseMsg').innerHTML = `<div class="err">Could not read that file. Please use the ReflexQ Excel template.</div>`;
      }
    };
    fr.readAsArrayBuffer(file);
  }

  const drop = $('drop');
  drop.onclick = e => { if (!e.target.closest('a')) $('file').click(); };
  $('file').onchange = () => { if ($('file').files[0]) loadFile($('file').files[0]); $('file').value = ''; };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]); };
  $('sampleLink').onclick = e => { e.preventDefault(); $('title').value = 'Sample – General Physiology'; setQuestions(SAMPLE.map(q => ({ ...q, image: '' })), '', '<div class="msg">Sample quiz loaded.</div>'); };
  $('title').oninput = () => store.set('rq_lastQuiz', { title: $('title').value, questions });

  const last = store.get('rq_lastQuiz', null);
  if (last && last.questions && last.questions.length) {
    $('title').value = last.title || '';
    questions = last.questions;
    renderPreview();
    $('parseMsg').innerHTML = `<div class="msg">Your last question set is loaded. Keep it, choose a new file to replace it, or click “Clear questions”.</div>`;
  }

  // RQ_HISTORY_V1 ------------------------------------------- clear the loaded questions
  $('clearQBtn').onclick = () => {
    if (!confirm('Remove these questions from the screen?\n\nYour Excel file on the computer is not changed, and past results are kept.')) return;
    questions = [];
    $('title').value = '';
    store.del('rq_lastQuiz');
    renderPreview();
    $('parseMsg').innerHTML = `<div class="msg">Questions cleared. Choose an Excel file or load the sample quiz.</div>`;
  };

  // ------------------------------------------------------------ previous results
  let viewingPast = false;
  function renderHistory() {
    const hist = store.get('rq_history', []).map(p => store.get('rq_rec_' + p, null)).filter(Boolean);
    $('histBtn').classList.toggle('hidden', !hist.length);
    $('histBtn').textContent = `Previous results (${hist.length})`;
    if (!hist.length) { $('historyCard').style.display = 'none'; $('histBtn').classList.remove('on'); }
    $('history').innerHTML = hist.map(r => {
      const n = Object.keys(r.roster || {}).length;
      const asked = Object.keys(r.responses || {}).length;
      return `<div class="hrow">
        <div><div class="ht">${esc(r.title || 'Untitled quiz')}</div>
          <div class="hm">${fmtDate(r.date)} · ${n} student${n === 1 ? '' : 's'} · ${r.final ? r.questions.length : asked} of ${r.questions.length} questions${r.final ? '' : ' (stopped early)'}</div></div>
        <div class="ha">
          <button class="sbtn view" data-act="view" data-pin="${r.pin}">View results</button>
          <button class="sbtn dl" data-act="dl" data-pin="${r.pin}">Download Excel</button>
          <button class="sbtn del" data-act="del" data-pin="${r.pin}" aria-label="Delete">Delete</button>
        </div></div>`;
    }).join('');
  }
  function toggleHistory(open) {
    const card = $('historyCard');
    open = open === undefined ? card.style.display === 'none' : open;
    card.style.display = open ? '' : 'none';
    $('histBtn').classList.toggle('on', open);
    if (open) $('setup').scrollTo({ top: 0, behavior: 'smooth' });
  }
  $('histBtn').onclick = () => toggleHistory();
  $('histClose').onclick = () => toggleHistory(false);
  $('history').onclick = e => {
    const b = e.target.closest('button[data-pin]'); if (!b) return;
    const pin = b.dataset.pin;
    const r = store.get('rq_rec_' + pin, null);
    if (!r) { renderHistory(); return; }
    if (b.dataset.act === 'dl') exportExcel(r);
    else if (b.dataset.act === 'view') { rec = r; viewingPast = true; showFinal(); }
    else if (b.dataset.act === 'del') {
      if (!confirm(`Delete the results of “${r.title || 'Untitled quiz'}” (${fmtDate(r.date)}) from this computer?\n\nDownload the Excel file first if you want to keep a copy. This cannot be undone.`)) return;
      store.del('rq_rec_' + pin);
      store.set('rq_history', store.get('rq_history', []).filter(p => p !== pin));
      renderHistory();
    }
  };
  renderHistory();

  // ------------------------------------------------------------ create / resume
  $('createBtn').onclick = () => {
    if (!questions.length) return;
    if (session) {
      if (!confirm('A quiz is still paused. Creating a new quiz will cancel it.\n\nContinue?')) return;
      socket.emit('host:end'); store.del('rq_session'); session = null; hidePause();
    }
    $('createBtn').disabled = true; $('createErr').textContent = '';
    socket.timeout(15000).emit('host:create', {
      questions: questions.map(q => ({ ...q, ...effScoring(q) })), password: $('password').value,
      settings: { showText: $('showText').checked, title: $('title').value.trim() }
    }, (err, res) => {
      $('createBtn').disabled = false;
      if (err) { $('createErr').textContent = 'The server did not respond. If it was asleep, wait a minute and try again.'; return; }
      if (res.error) { $('createErr').textContent = res.error; return; }
      session = { pin: res.pin, hostToken: res.hostToken };
      store.set('rq_session', session);
      rec = { pin: res.pin, title: $('title').value.trim(), date: Date.now(), questions: res.questions, responses: {}, roster: {}, final: null };
      saveRec();
      enterLobby([], $('showText').checked);
    });
  };

  // RQ_MUSIC_V1 ------------------------------------------------ music controls
  const MUSIC = window.RQMusic || { play() {}, stop() {}, sting() {}, unlock() {}, enabled: () => false, setEnabled() {}, volume: () => 0, setVolume() {} };
  function syncMusicBtns() {
    for (const b of document.querySelectorAll('.musicBtn')) {
      b.textContent = MUSIC.enabled() ? '♪ Music on' : '♪ Music off';
      b.classList.toggle('muted', !MUSIC.enabled());
    }
  }
  document.addEventListener('click', e => {
    MUSIC.unlock();
    if (e.target.closest('.musicBtn')) { MUSIC.setEnabled(!MUSIC.enabled()); syncMusicBtns(); }
  });
  document.addEventListener('keydown', e => {
    MUSIC.unlock();
    if ((e.key === 'm' || e.key === 'M') && !e.target.matches('input, textarea, select')) { MUSIC.setEnabled(!MUSIC.enabled()); syncMusicBtns(); }
  });
  $('musicVol').value = Math.round(MUSIC.volume() * 100);
  $('musicVol').oninput = () => MUSIC.setVolume($('musicVol').value / 100);
  syncMusicBtns();

  function enterLobby(players, showText) {
    state = 'lobby';
    MUSIC.stop(); hidePause();
    $('pin').textContent = session.pin;
    $('qr').src = `/qr/${session.pin}.png`;
    $('joinUrl').textContent = info.base.replace(/^https?:\/\//, '');
    $('lobbyTitle').textContent = (rec && rec.title) || 'ReflexQ';
    $('showText2').checked = !!showText;
    chips.clear(); $('names').innerHTML = '<div class="waiting" id="waitingText">Waiting for students to join…</div>';
    renderPlayers(players);
    show('lobby');
  }

  $('showText2').onchange = () => socket.emit('host:setShowText', $('showText2').checked);
  $('cancelBtn').onclick = () => {
    if (!confirm('Cancel this game? Students will be disconnected.')) return;
    socket.emit('host:end');
    endSession();
  };
  function endSession() {
    viewingPast = false;
    MUSIC.stop(); hidePause();
    store.del('rq_session'); session = null; state = 'setup';
    clearInterval(tickTimer);
    renderHistory();
    show('setup');
  }

  socket.on('connect', () => {
    $('offline').classList.add('hidden');
    if (!session) return;
    socket.emit('host:resume', session, res => {
      if (!res || res.error) {
        const r = store.get('rq_rec_' + session.pin, null);
        store.del('rq_session'); session = null;
        if (r && Object.keys(r.responses).length) { rec = r; showFinal(); }
        else show('setup');
        return;
      }
      const s = res.snapshot;
      rec = store.get('rq_rec_' + s.pin, null) || { pin: s.pin, title: s.settings.title, date: Date.now(), questions: s.questions, responses: {}, roster: {}, final: null };
      current = s.current;
      if (s.state === 'lobby') enterLobby(s.players, s.settings.showText);
      else if (s.state === 'question') { renderPlayers(s.players); showQuestion(s.question); }
      else if (s.state === 'ended') showFinal();
      else if (s.state === 'paused') {
        $('board').innerHTML = '<h2>Quiz paused</h2>'; $('lbProgress').textContent = '';
        show('leader'); showPaused(s.paused);
      }
      else {
        state = 'leaderboard';
        $('board').innerHTML = `<h2>Quiz paused</h2><div class="lrow" style="justify-content:center">Press “Next” to continue from question ${current + 2 > s.questions.length ? s.questions.length : current + 2}</div>`;
        $('lbNext').textContent = current >= s.questions.length - 1 ? 'Show final results ▸' : 'Next question ▸';
        show('leader');
      }
    });
  });
  socket.on('disconnect', () => { if (session) $('offline').classList.remove('hidden'); });

  // ------------------------------------------------------------ lobby players
  const chips = new Map();
  let playersCache = [];
  function renderPlayers(list) {
    playersCache = list;
    const n = list.length;
    $('pcount').textContent = n;
    $('startBtn').disabled = n === 0;
    if (state !== 'lobby') return;
    const names = $('names');
    const w = $('waitingText'); if (w) w.style.display = n ? 'none' : '';
    const seen = new Set();
    for (const p of list) {
      seen.add(p.id);
      let el = chips.get(p.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'chip'; el.dataset.id = p.id;
        el.innerHTML = `${esc(p.name)}<small>${esc(p.roll)}</small>`;
        el.title = 'Click to remove';
        names.appendChild(el); chips.set(p.id, el);
      }
      el.classList.toggle('off', !p.connected);
    }
    for (const [id, el] of chips) if (!seen.has(id)) { el.remove(); chips.delete(id); }
  }
  $('names').onclick = e => {
    const c = e.target.closest('.chip'); if (!c) return;
    const p = playersCache.find(x => x.id === c.dataset.id);
    if (p && confirm(`Remove ${p.name} (${p.roll}) from the game?`)) socket.emit('host:kick', p.id);
  };
  socket.on('players', renderPlayers);
  $('startBtn').onclick = () => socket.emit('host:next');

  // RQ_PAUSE_V1 ------------------------------------------------ pause / resume / restart / cancel
  function pauseText(d) {
    const qn = `question ${d.index + 1} of ${d.total}`;
    if (d.from === 'question') return `Paused during ${qn} · ${Math.ceil(Math.min(d.remainingMs, d.time * 1000) / 1000)} s left · ${d.answered} of ${d.players} answered`;
    if (d.from === 'reveal') return `Paused after ${qn} (answer shown) · ${d.players} students`;
    return `Paused on the scoreboard after ${qn} · ${d.players} students`;
  }
  function hidePause() {
    $('pauseOverlay').classList.add('hidden');
    $('pausedCard').style.display = 'none';
  }
  function showPaused(d) {
    state = 'paused';
    clearInterval(tickTimer); MUSIC.stop();
    $('getready').classList.add('hidden');
    $('pauseInfo').textContent = pauseText(d);
    $('pausedText').textContent = `${(rec && rec.title) || 'Untitled quiz'} — ${pauseText(d)}`;
    $('pRestartQ').classList.toggle('hidden', d.from !== 'question');
    if (!$('setup').classList.contains('hidden')) $('pausedCard').style.display = '';
    else { $('pauseOverlay').classList.remove('hidden'); $('pResume').focus(); }
  }
  function requestPause() { if (['question', 'reveal', 'leaderboard'].includes(state)) socket.emit('host:pause'); }
  function requestResume() { if (state === 'paused') socket.emit('host:resumeGame'); }
  document.addEventListener('click', e => { if (e.target.closest('.pauseBtn')) requestPause(); });
  document.addEventListener('keydown', e => {
    if ((e.key === 'p' || e.key === 'P') && !e.target.matches('input, textarea, select')) {
      if (state === 'paused') requestResume(); else requestPause();
    }
  });
  socket.on('paused', showPaused);
  $('pResume').onclick = requestResume;
  $('pcResume').onclick = requestResume;
  $('pRestartQ').onclick = () => {
    if (confirm('Restart this question?\n\nAnswers already given to it are removed, and the full time starts again.')) socket.emit('host:restartQuestion');
  };
  const askRestartQuiz = () => {
    if (confirm('Restart the quiz from question 1?\n\nAll scores go back to 0. Students stay joined.')) socket.emit('host:restartQuiz');
  };
  $('pRestartQuiz').onclick = askRestartQuiz;
  $('pcRestart').onclick = askRestartQuiz;
  $('pBack').onclick = () => {
    $('pauseOverlay').classList.add('hidden');
    show('setup');
    $('pausedCard').style.display = '';
    $('setup').scrollTo({ top: 0 });
  };
  const askCancelQuiz = () => {
    if (!confirm('Cancel this quiz?\n\nStudents are disconnected. Results so far stay in “Previous results”.')) return;
    socket.emit('host:end');
    endSession();
  };
  $('pCancel').onclick = askCancelQuiz;
  $('pcCancel').onclick = askCancelQuiz;
  socket.on('restarted', d => {
    rec = { pin: session.pin, title: rec ? rec.title : '', date: Date.now(), questions: rec ? rec.questions : [], responses: {}, roster: {}, final: null };
    saveRec();
    enterLobby(d.players, $('showText2').checked);
  });

  // ------------------------------------------------------------ question
  function showQuestion(q) {
    state = 'question'; current = q.index;
    show('question');
    $('qtext').textContent = q.q;
    $('qnum').textContent = `${q.index + 1} / ${q.total}` + (q.points != null
      ? ` · ${q.mode === 'fixed' ? '' : 'up to '}${q.points} points${q.neg ? ` · wrong answer −${q.neg}` : ''}` : '');
    $('qhint').textContent = 'Press Space or → to stop the timer early';
    $('qNext').textContent = 'Skip ▸';
    $('timer').style.visibility = '';
    hidePause();
    $('rightBox').innerHTML = `<div class="big" id="acount">${q.answered || 0}</div>Answers`;
    $('qmid').innerHTML = q.image ? `<img src="${esc(q.image)}" alt="">` : '';
    // RQ_LETTERS_V1: options start with their letter, matching the A–D buttons on the phones
    $('tiles').innerHTML = q.options.map((o, k) => `<div class="tile c${k}" data-k="${k}">${SH[k]}<span class="lt">${L[k]}</span><span>${esc(o)}</span><span class="mark"></span></div>`).join('');
    const end = Date.now() + q.remainingMs;
    const lead = q.remainingMs - q.time * 1000;
    lockUntil = Date.now() + Math.max(0, lead) + 2000;
    if (lead > 200) {
      $('grLabel').textContent = `Question ${q.index + 1} of ${q.total}`;
      $('getready').classList.remove('hidden');
      setTimeout(() => $('getready').classList.add('hidden'), lead);
    } else $('getready').classList.add('hidden');
    clearInterval(tickTimer);
    const tick = () => {
      const rem = Math.max(0, end - Date.now());
      const secs = Math.ceil(Math.min(rem, q.time * 1000) / 1000);
      $('timer').textContent = secs;
      $('timer').classList.toggle('low', secs <= 5 && secs > 0);
      if (rem <= 0) clearInterval(tickTimer);
    };
    tick(); tickTimer = setInterval(tick, 200);
    if (q.remainingMs > 0) MUSIC.play('question', { deadlineMs: end }); else MUSIC.stop();
  }
  socket.on('question', showQuestion);
  socket.on('answerCount', d => { const el = $('acount'); if (el) el.textContent = d.answered; });

  socket.on('reveal', d => {
    if (state === 'question') { MUSIC.stop(); MUSIC.sting('timeup'); }
    state = 'reveal'; current = d.index; hidePause();
    clearInterval(tickTimer);
    $('timer').textContent = '0'; $('timer').classList.remove('low'); $('timer').style.visibility = 'hidden';
    $('getready').classList.add('hidden');
    show('question');
    const q = rec.questions[d.index] || { options: d.counts.map((_, k) => L[k]) };
    if (!$('tiles').children.length) {
      $('qtext').textContent = q.q || '';
      $('tiles').innerHTML = q.options.map((o, k) => `<div class="tile c${k}">${SH[k]}<span class="lt">${L[k]}</span><span>${esc(o)}</span><span class="mark"></span></div>`).join('');
    }
    [...$('tiles').children].forEach((t, k) => {
      t.classList.toggle('dim', k !== d.correct);
      t.querySelector('.mark').textContent = k === d.correct ? '✔' : '✖';
    });
    const max = Math.max(1, ...d.counts);
    $('qmid').innerHTML = `<div class="chart">${d.counts.map((c, k) => `
      <div class="bar ${k === d.correct ? '' : 'wrong'}">
        <div class="val">${k === d.correct ? '✔ ' : ''}${c}</div>
        <div class="fill c${k}" data-h="${Math.round(c / max * 100)}"></div>
        <div class="foot c${k}">${SH[k]}${L[k]}</div>
      </div>`).join('')}</div>`;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const f of $('qmid').querySelectorAll('.fill')) f.style.height = `calc((100% - 90px) * ${f.dataset.h / 100})`;
    }));
    const pct = d.players ? Math.round(d.correctCount / d.players * 100) : 0;
    $('rightBox').innerHTML = `<div class="summary">${pct}%<small>correct<br>${d.correctCount} of ${d.players}</small></div>`;
    const lastQ = d.index >= rec.questions.length - 1;
    $('qNext').textContent = lastQ ? 'Final results ▸' : 'Next ▸';
    $('qhint').textContent = `${d.answered} answered · ${d.players - d.answered} did not answer`;

    rec.responses[d.index] = d.responses;
    for (const p of d.roster) rec.roster[p.id] = { name: p.name, roll: p.roll };
    saveRec();
  });

  $('qNext').onclick = () => {
    if (state === 'question' && Date.now() < lockUntil) return;
    socket.emit('host:next');
  };

  // ------------------------------------------------------------ leaderboard
  socket.on('leaderboard', d => {
    state = 'leaderboard'; hidePause();
    $('board').innerHTML = `<h2>Scoreboard</h2>` + (d.top.length ? d.top.map((p, i) =>
      `<div class="lrow" style="animation-delay:${i * 60}ms"><span class="rk">${i + 1}</span><span>${esc(p.name)} <span class="roll">${esc(p.roll)}</span></span><span class="sc">${p.score}</span></div>`).join('')
      : '<div class="lrow">No students yet</div>');
    $('lbProgress').textContent = `${d.index + 1} of ${d.total} done`;
    $('lbNext').textContent = 'Next question ▸';
    show('leader');
    MUSIC.play('leader');
  });
  $('lbNext').onclick = () => socket.emit('host:next');

  // ------------------------------------------------------------ final
  socket.on('final', d => {
    rec.final = d.players.map(p => ({ id: p.id, name: p.name, roll: p.roll, score: p.score, answers: p.answers }));
    for (const p of d.players) rec.roster[p.id] = { name: p.name, roll: p.roll };
    saveRec();
    store.del('rq_session'); session = null;
    showFinal();
    MUSIC.play('final');
  });

  function computeResults(r) {
    const nQ = r.questions.length;
    const students = new Map();
    const ensure = (id, name, roll) => {
      if (!students.has(id)) students.set(id, { id, name, roll, score: 0, answers: {}, time: 0 });
      return students.get(id);
    };
    if (r.final) {
      for (const p of r.final) {
        const s = ensure(p.id, p.name, p.roll);
        s.answers = p.answers || {};
      }
    }
    for (const [qi, list] of Object.entries(r.responses || {})) {
      for (const a of list) {
        const s = ensure(a.id, a.name, a.roll);
        if (!s.answers[qi]) s.answers[qi] = { choice: a.choice, correct: a.correct, ms: a.ms, points: a.points };
      }
    }
    for (const [id, p] of Object.entries(r.roster || {})) ensure(id, p.name, p.roll);
    const list = [...students.values()];
    for (const s of list) {
      const a = Object.values(s.answers);
      s.score = a.reduce((t, x) => t + (x.points || 0), 0);
      s.correct = a.filter(x => x.correct).length;
      s.wrong = a.length - s.correct;
      s.lost = -a.reduce((t, x) => t + Math.min(0, x.points || 0), 0);
      s.attempted = a.length;
      s.time = a.reduce((t, x) => t + (x.ms || 0), 0);
    }
    list.sort((a, b) => b.score - a.score || a.time - b.time);
    list.forEach((s, i) => s.rank = i + 1);
    const asked = Object.keys(r.responses || {}).map(Number).concat(r.final ? r.questions.map((_, i) => i) : []);
    const askedSet = new Set(asked.filter(i => i < nQ));
    const perQ = r.questions.map((q, i) => {
      const counts = q.options.map(() => 0); let correct = 0, answered = 0, ms = 0;
      for (const s of list) { const a = s.answers[i]; if (a) { answered++; counts[a.choice]++; ms += a.ms || 0; if (a.correct) correct++; } }
      return { i, q, counts, correct, answered, avgMs: answered ? ms / answered : 0, asked: askedSet.has(i),
        pct: list.length ? Math.round(correct / list.length * 100) : 0 };
    });
    return { list, perQ };
  }

  function showFinal() {
    state = 'ended';
    clearInterval(tickTimer);
    const { list, perQ } = computeResults(rec);
    $('finalTitle').textContent = (rec.title || 'ReflexQ') + (viewingPast ? ` · ${fmtDate(rec.date)}` : '');
    $('newBtn').textContent = viewingPast ? '◂ Back' : 'New quiz';
    const top = [list[1], list[0], list[2]];
    const heights = [190, 250, 150], medals = ['#9aa3ad', '#d4a017', '#b0703c'], places = [2, 1, 3];
    $('podium').innerHTML = top.map((p, k) => p ? `
      <div class="pod"><div class="who">${esc(p.name)}<small>${esc(p.roll)}</small></div>
        <div class="block" style="height:${heights[k]}px;animation-delay:${[300, 700, 0][k]}ms">
          <div class="medal" style="background:${medals[k]}">${places[k]}</div><div class="pts">${p.score}</div></div></div>` : '<div class="pod"></div>').join('');
    const askedQ = perQ.filter(x => x.asked);
    const avgScore = list.length ? Math.round(list.reduce((t, s) => t + s.score, 0) / list.length) : 0;
    const acc = list.length && askedQ.length ? Math.round(list.reduce((t, s) => t + s.correct, 0) / (list.length * askedQ.length) * 100) : 0;
    const kpi = (v, l) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    $('kpis').innerHTML = kpi(list.length, 'Students') + kpi(`${askedQ.length}/${rec.questions.length}`, 'Questions asked') + kpi(`${acc}%`, 'Class accuracy') + kpi(avgScore, 'Average score');
    $('qbars').innerHTML = askedQ.map(x => {
      const col = x.pct >= 70 ? 'var(--green)' : x.pct >= 40 ? 'var(--yellow)' : 'var(--red)';
      return `<div class="qbar" title="${esc(x.q.q)}"><span class="lab">Q${x.i + 1}</span>
        <div class="track"><div class="fillq" style="width:0;background:${col}" data-w="${x.pct}"></div></div>
        <span class="pct">${x.pct}%</span></div>`;
    }).join('') || '<div class="legend">No questions were answered.</div>';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const f of $('qbars').querySelectorAll('.fillq')) f.style.width = f.dataset.w + '%';
    }));
    renderTable(list, askedQ.length);
    $('search').value = '';
    $('search').oninput = () => {
      const t = $('search').value.toLowerCase();
      renderTable(list.filter(s => s.name.toLowerCase().includes(t) || s.roll.toLowerCase().includes(t)), askedQ.length);
    };
    show('final');
  }

  function renderTable(list, nAsked) {
    $('fullTable').innerHTML = `<tr><th>Rank</th><th>Name</th><th>Roll no.</th><th class="num">Score</th><th class="num">Correct</th><th class="num">Answered</th><th class="num">Accuracy</th></tr>` +
      list.map(s => `<tr><td>${s.rank}</td><td>${esc(s.name)}</td><td>${esc(s.roll)}</td><td class="num">${s.score}</td><td class="num">${s.correct}</td><td class="num">${s.attempted}/${nAsked}</td><td class="num">${nAsked ? Math.round(s.correct / nAsked * 100) : 0}%</td></tr>`).join('');
  }

  $('dlBtn').onclick = () => exportExcel(rec);
  $('newBtn').onclick = () => {
    const back = viewingPast;
    if (back && session) {
      // a paused quiz is still running: go back without ending it
      viewingPast = false;
      rec = store.get('rq_rec_' + session.pin, null);
      show('setup'); $('pausedCard').style.display = ''; toggleHistory(true);
      return;
    }
    rec = null; endSession();
    if (back) toggleHistory(true);
  };

  // ------------------------------------------------------------ Excel export
  function exportExcel(r) {
    const { list, perQ } = computeResults(r);
    const askedQ = perQ.filter(x => x.asked);
    const nAsked = askedQ.length;
    const wb = XLSX.utils.book_new();

    const s1 = [['Rank', 'Name', 'Roll No.', 'Score', 'Correct', 'Wrong', 'Not answered', 'Points lost (negative)', `Accuracy % (of ${nAsked})`, 'Avg answer time (s)']]
      .concat(list.map(s => [s.rank, s.name, s.roll, s.score, s.correct, s.wrong, nAsked - s.attempted, s.lost, nAsked ? Math.round(s.correct / nAsked * 100) : 0,
        s.attempted ? +(s.time / s.attempted / 1000).toFixed(1) : '']));
    const ws1 = XLSX.utils.aoa_to_sheet(s1);
    ws1['!cols'] = [{ wch: 6 }, { wch: 28 }, { wch: 14 }, { wch: 8 }, { wch: 9 }, { wch: 8 }, { wch: 13 }, { wch: 20 }, { wch: 18 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, ws1, 'Students');

    const pts = q => q.points != null ? q.points : 1000, mode = q => q.mode === 'fixed' ? 'Fixed' : 'Speed', negv = q => q.neg || 0;
    const s2 = [['Q No.', 'Question', 'Correct answer', 'Points', 'Scoring', 'Negative', 'Students', 'Answered', 'Correct', '% correct', 'Avg time (s)', 'Chose A', 'Chose B', 'Chose C', 'Chose D']]
      .concat(askedQ.map(x => [x.i + 1, x.q.q, `${L[x.q.correct]}. ${x.q.options[x.q.correct]}`, pts(x.q), mode(x.q), negv(x.q), list.length, x.answered, x.correct, x.pct,
        +(x.avgMs / 1000).toFixed(1), x.counts[0] ?? '', x.counts[1] ?? '', x.counts[2] ?? '', x.counts[3] ?? '']));
    const ws2 = XLSX.utils.aoa_to_sheet(s2);
    ws2['!cols'] = [{ wch: 6 }, { wch: 60 }, { wch: 28 }, { wch: 8 }, { wch: 8 }, { wch: 9 }, { wch: 9 }, { wch: 9 }, { wch: 8 }, { wch: 9 }, { wch: 11 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 8 }];
    XLSX.utils.book_append_sheet(wb, ws2, 'Question analysis');

    const head = ['Roll No.', 'Name'].concat(askedQ.map(x => `Q${x.i + 1}`), ['Total correct', 'Score']);
    const s3 = [head].concat([...list].sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true })).map(s =>
      [s.roll, s.name].concat(askedQ.map(x => { const a = s.answers[x.i]; return a ? `${L[a.choice]} ${a.correct ? '✓' : '✗'}` : '–'; }), [s.correct, s.score])));
    const ws3 = XLSX.utils.aoa_to_sheet(s3);
    ws3['!cols'] = [{ wch: 14 }, { wch: 26 }].concat(askedQ.map(() => ({ wch: 6 })), [{ wch: 12 }, { wch: 8 }]);
    XLSX.utils.book_append_sheet(wb, ws3, 'Answer sheet');

    const s3b = [['Roll No.', 'Name'].concat(askedQ.map(x => `Q${x.i + 1}`), ['Total score'])].concat(
      [...list].sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true })).map(s =>
        [s.roll, s.name].concat(askedQ.map(x => { const a = s.answers[x.i]; return a ? (a.points || 0) : 0; }), [s.score])));
    const ws3b = XLSX.utils.aoa_to_sheet(s3b);
    ws3b['!cols'] = [{ wch: 14 }, { wch: 26 }].concat(askedQ.map(() => ({ wch: 7 })), [{ wch: 11 }]);
    XLSX.utils.book_append_sheet(wb, ws3b, 'Points per question');

    const s4 = [['Q No.', 'Question', 'Option A', 'Option B', 'Option C', 'Option D', 'Correct', 'Time (s)', 'Points', 'Scoring', 'Negative']]
      .concat(r.questions.map((q, i) => [i + 1, q.q, q.options[0] || '', q.options[1] || '', q.options[2] || '', q.options[3] || '', L[q.correct], q.time, pts(q), mode(q), negv(q)]));
    const ws4 = XLSX.utils.aoa_to_sheet(s4);
    ws4['!cols'] = [{ wch: 6 }, { wch: 60 }, { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 9 }];
    XLSX.utils.book_append_sheet(wb, ws4, 'Questions');

    const d = new Date(r.date);
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const safe = (r.title || 'Quiz').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 50) || 'Quiz';
    XLSX.writeFile(wb, `ReflexQ_${safe}_${stamp}.xlsx`);
  }

  // ------------------------------------------------------------ keyboard
  document.addEventListener('keydown', e => {
    if (e.target.matches('input, textarea')) return;
    if (![' ', 'Enter', 'ArrowRight'].includes(e.key)) return;
    const btn = state === 'lobby' ? $('startBtn') : (state === 'question' || state === 'reveal') ? $('qNext') : state === 'leaderboard' ? $('lbNext') : null;
    if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
  });

  if (!session) show('setup');
})();
