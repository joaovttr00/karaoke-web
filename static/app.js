const $ = (id) => document.getElementById(id);
const GUEST = Boolean(document.body.dataset.guest);
const TRACKS = ["instrumental", "apoio", "principal"];
let current = null, timer = null, lines = [], activeLine = -1;
let ctx, buffers = {}, gains = {}, sources = [], playing = false, position = 0, startedAt = 0;
let loadToken = 0;
let started = false, published = false;
const OWNER = Math.random().toString(36).slice(2) + Date.now().toString(36);
const singerName = () => (GUEST ? ($("singer")?.value || "").trim() || "Convidado" : "PC");
// Musica deste aparelho tocando (ou pausada no meio): navegar nao pode encerra-la.
const inUse = () => started && (playing || position > 0);

function show(view) {
  for (const id of ["home", "song", "live"]) $(id).hidden = id !== view;
  const onNow = view === "live" || (view === "song" && started);
  $("tabHome").classList.toggle("selected", view === "home");
  $("tabNow").classList.toggle("selected", onNow);
}

function showSong() {
  show("song");
  // forca a letra a rolar de volta para a linha atual
  $("lines").children[activeLine]?.classList.remove("active");
  activeLine = -2;
}

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

async function api(url, method = "GET", body) {
  const response = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Erro ${response.status}`);
  return data;
}

function item(title, detail, thumb, buttons) {
  const box = el("div", "", "item");
  if (thumb) { const img = el("img"); img.src = thumb; img.alt = ""; box.append(img); }
  const info = el("div", "", "info");
  info.append(el("strong", title), el("small", detail));
  box.append(info);
  for (const [label, action, cls] of buttons) {
    const button = el("button", label, cls);
    button.onclick = action;
    box.append(button);
  }
  return box;
}

/* ---------- busca ---------- */
$("searchForm").onsubmit = async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  $("results").replaceChildren();
  $("preview").replaceChildren();
  $("searchStatus").textContent = "Buscando...";
  try {
    const found = await api("/api/search?q=" + encodeURIComponent($("query").value));
    $("searchStatus").textContent = found.length ? "" : "Nada encontrado.";
    for (const video of found) {
      const detail = video.channel + (video.duration ? ` · ${clock(video.duration)}` : "");
      $("results").append(item(video.title, detail, video.thumb, [
        ["▶", () => preview(video.id), "ghost"],
        ["Adicionar", () => addSong(video)],
      ]));
    }
  } catch (error) {
    $("searchStatus").textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

function preview(id) {
  const frame = el("iframe");
  frame.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1`;
  frame.allow = "autoplay; encrypted-media";
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  frame.title = "Prévia";
  $("preview").replaceChildren(frame);
}

async function loadLibrary() {
  const songs = await api("/api/songs");
  const term = $("filter").value.toLowerCase();
  const shown = songs.filter((s) => (s.title + s.channel).toLowerCase().includes(term));
  $("library").replaceChildren(...shown.map((s) =>
    item(s.title, s.ready ? s.channel : "Não finalizada", s.thumb, [
      ["Abrir", () => openSong(s.id)],
      ["Apagar", () => deleteSong(s), "danger"],
    ])));
  if (!shown.length) $("library").append(el("p", "Nenhuma música para mostrar.", "muted"));
}
$("filter").oninput = loadLibrary;

async function deleteSong(song) {
  if (!confirm(`Apagar "${song.title}"? Os arquivos serão removidos e não dá para desfazer.`)) return;
  try {
    await api("/api/songs/" + song.id, "DELETE");
  } catch (error) {
    alert(error.message);
  }
  loadLibrary();
  loadQueue();
}

/* ---------- música ---------- */
async function addSong(video) {
  try {
    if (GUEST) {
      $("searchStatus").textContent = "Adicionando...";
      await api("/api/queue", "POST", { id: video.id, singer: $("singer").value });
      $("searchStatus").textContent = "Música adicionada! Toque em Abrir na fila para cantar.";
      $("results").replaceChildren();
      $("preview").replaceChildren();
      loadQueue();
      return;
    }
    await api("/api/songs", "POST", video);
    if (inUse()) {
      // Nao interrompe a musica atual: a nova vai para a fila.
      await api("/api/queue", "POST", { id: video.id, singer: "PC" });
      $("searchStatus").textContent = "Música adicionada à fila. A atual continua.";
      $("results").replaceChildren();
      $("preview").replaceChildren();
      loadQueue();
      loadLibrary();
      return;
    }
    openSong(video.id);
  } catch (error) {
    $("searchStatus").textContent = error.message;
  }
}

async function openSong(id) {
  $("preview").replaceChildren();
  if (started && current?.id === id) return showSong();
  if (inUse() && !confirm("Abrir outra música vai parar a atual. Continuar?")) return;
  resetPlayer();
  show("song");
  const song = await api("/api/songs/" + id);
  current = { ...song, skipped: false };
  $("songTitle").textContent = song.title;
  $("lyricsQuery").value = song.title.replace(/\(.*?\)|\[.*?\]/g, "").trim();
  $("lyricsPicker").hidden = Boolean(song.lyrics);
  if (!song.lyrics) searchLyrics();
  poll(id);
}

async function poll(id) {
  clearTimeout(timer);
  try {
    const song = await api("/api/songs/" + id);
    if (!current || current.id !== id) return;
    current.ready = song.ready;
    $("jobStatus").textContent = song.job.message;
    $("retry").hidden = GUEST || song.job.status !== "error";
    showPlayerIfReady();
    if (song.job.status === "processing") timer = setTimeout(() => poll(id), 2000);
  } catch (error) {
    $("jobStatus").textContent = error.message;
    timer = setTimeout(() => poll(id), 5000);
  }
}
$("retry").onclick = async () => { await api("/api/songs", "POST", current); poll(current.id); };

function showPlayerIfReady() {
  const chosen = current.lyrics || current.skipped;
  $("openPlayer").hidden = !(current.ready && chosen && $("player").hidden);
}

/* ---------- letra ---------- */
async function searchLyrics() {
  const id = current.id;
  $("lyricsList").replaceChildren();
  $("lyricsStatus").textContent = "Buscando letras...";
  try {
    const found = await api("/api/lyrics?q=" + encodeURIComponent($("lyricsQuery").value));
    if (!current || current.id !== id) return;
    $("lyricsStatus").textContent = found.length ? "" : "Nenhuma letra sincronizada. Ajuste a busca.";
    $("lyricsList").replaceChildren(...found.map((l) =>
      item(l.title, `${clock(l.duration)} · sincronizada`, null, [["Usar", () => useLyrics(l.lyrics)]])));
  } catch (error) {
    $("lyricsStatus").textContent = error.message;
  }
}
$("lyricsForm").onsubmit = (e) => { e.preventDefault(); searchLyrics(); };

async function useLyrics(text) {
  // No celular, a escolha vale apenas para este aparelho.
  if (!GUEST) await api("/api/songs/" + current.id, "PATCH", { lyrics: text, offset: 0 });
  Object.assign(current, { lyrics: text, offset: 0, skipped: !text });
  $("lyricsPicker").hidden = true;
  if (!$("player").hidden) renderLyrics();
  showPlayerIfReady();
  publish();
}
$("noLyrics").onclick = () => useLyrics("");
$("changeLyrics").onclick = () => { $("lyricsPicker").hidden = false; searchLyrics(); };

function parseLrc(text) {
  const out = [];
  for (const row of text.split("\n")) {
    const match = row.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
    if (match) out.push({ time: Number(match[1]) * 60 + Number(match[2]), text: match[3].trim() || "♪" });
  }
  return out;
}

function renderLyrics() {
  lines = parseLrc(current.lyrics || "");
  activeLine = -1;
  $("lines").replaceChildren(...lines.map((l) => {
    const node = el("p", l.text);
    // Clicar na frase quando ela comeca a ser cantada alinha a letra com a musica.
    node.onclick = () => setOffset(now() - l.time);
    return node;
  }));
  if (!lines.length) $("lines").append(el("p", "Sem letra"));
  $("lines").scrollTop = 0;
  showOffset();
}

/* offset positivo = letra aparece mais tarde */
const showOffset = () => { $("offset").textContent = `${(current.offset || 0).toFixed(1)}s`; };
function setOffset(value) {
  // Arredonda para baixo (com folga para decimais) para a frase clicada ja ficar destacada.
  current.offset = Math.floor(value * 10 + 1e-6) / 10;
  showOffset();
  // remove o destaque e faz a letra rolar de novo ate a linha certa
  $("lines").querySelector(".active")?.classList.remove("active");
  activeLine = -2;
  publish();
  if (!GUEST) api("/api/songs/" + current.id, "PATCH", { offset: current.offset });
}
document.querySelectorAll("[data-offset]").forEach((button) => {
  // soma meio decimo antes de arredondar para baixo: o passo continua exato
  button.onclick = () => setOffset(Math.round(((current.offset || 0) + Number(button.dataset.offset)) * 10) / 10);
});

/* ---------- player: as 3 faixas começam no mesmo instante (Web Audio) ---------- */
$("openPlayer").onclick = async () => {
  const button = $("openPlayer"), token = loadToken, id = current.id;
  button.disabled = true;
  $("jobStatus").textContent = "Carregando as faixas...";
  try {
    // No celular, uma taxa menor reduz o uso de memoria das 3 faixas.
    ctx = ctx || new AudioContext(GUEST ? { sampleRate: 32000 } : {});
    ctx.resume();
    const decoded = await Promise.all(TRACKS.map(async (track) => {
      const response = await fetch(`/audio/${id}/${track}`);
      if (!response.ok) throw new Error(`Faixa ${track} não encontrada`);
      return ctx.decodeAudioData(await response.arrayBuffer());
    }));
    if (token !== loadToken) return;
    TRACKS.forEach((track, i) => {
      buffers[track] = decoded[i];
      gains[track] = ctx.createGain();
      gains[track].gain.value = document.querySelector(`[data-track="${track}"]`).value;
      gains[track].connect(ctx.destination);
    });
    $("seek").max = buffers.instrumental.duration;
    $("background").style.backgroundImage = `url("https://i.ytimg.com/vi/${id}/hqdefault.jpg")`;
    $("player").hidden = false;
    button.hidden = true;
    $("jobStatus").textContent = "";
    renderLyrics();
  } catch (error) {
    $("jobStatus").textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

const now = () => (playing ? position + ctx.currentTime - startedAt : position);

function stopSources() {
  sources.forEach((s) => s.stop());
  sources = [];
}
async function startAudio() {
  await ctx.resume();
  const when = ctx.currentTime + 0.05;
  sources = TRACKS.map((track) => {
    const source = ctx.createBufferSource();
    source.buffer = buffers[track];
    source.connect(gains[track]);
    source.start(when, Math.min(position, source.buffer.duration));
    return source;
  });
  startedAt = when;
  playing = true;
  started = true;
  $("play").textContent = "⏸ Pausar";
  if (!$("song").hidden) show("song");
  publish();
}
function pauseAudio() {
  if (!playing) return;
  position = Math.max(0, now());
  playing = false;
  stopSources();
  $("play").textContent = "▶ Tocar";
  publish();
}
$("play").onclick = () => (playing ? pauseAudio() : startAudio());
$("seek").oninput = () => {
  const resume = playing;
  pauseAudio();
  position = Number($("seek").value);
  if (resume) startAudio();
  else publish();
};

function checkEnd() {
  if (playing && now() >= buffers.instrumental.duration) { pauseAudio(); position = 0; publish(); }
}

function tick() {
  if (!$("player").hidden && buffers.instrumental) {
    checkEnd();
    const t = Math.max(0, now());
    $("seek").value = t;
    $("time").textContent = clock(t);
    let index = -1;
    while (index + 1 < lines.length && lines[index + 1].time <= t - (current.offset || 0)) index++;
    if (index !== activeLine) {
      const nodes = $("lines").children;
      nodes[activeLine]?.classList.remove("active");
      activeLine = index;
      const node = nodes[index];
      node?.classList.add("active");
      const box = $("lines");
      box.scrollTo({ top: node ? node.offsetTop - box.clientHeight / 2 : 0, behavior: "smooth" });
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

document.querySelectorAll("[data-track]").forEach((slider) => {
  slider.oninput = () => { if (gains[slider.dataset.track]) gains[slider.dataset.track].gain.value = slider.value; };
});
$("blur").oninput = (e) => { $("background").style.filter = `blur(${e.target.value}px) brightness(.4)`; };
$("brightness").oninput = (e) => { $("lines").style.opacity = e.target.value; };

/* ---------- letra em tela cheia ---------- */
// A classe "big" cobre a pagina (funciona no iPhone); onde der, tambem esconde as barras do navegador.
let bigStage = null;
function rescroll() {
  for (const box of [$("lines"), $("liveLines")]) box.querySelector(".active")?.classList.remove("active");
  activeLine = liveActive = -2;
}
function openBig(stage) {
  bigStage = stage;
  stage.classList.add("big");
  document.body.classList.add("noScroll");
  stage.requestFullscreen?.().catch(() => {});
  rescroll();
}
function closeBig() {
  if (!bigStage) return;
  bigStage.classList.remove("big");
  bigStage = null;
  document.body.classList.remove("noScroll");
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  rescroll();
}
document.querySelectorAll(".openBig").forEach((button) => {
  button.onclick = () => { button.blur(); openBig($(button.dataset.stage)); };
});
document.querySelectorAll(".exitBig").forEach((button) => { button.onclick = closeBig; });
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) closeBig();
  else rescroll();
});
window.addEventListener("resize", () => { if (bigStage) rescroll(); });
document.addEventListener("keydown", (event) => {
  if (!bigStage) return;
  if (event.key === "Escape") closeBig();
  // espaco toca ou pausa sem sair da tela cheia
  if (event.code === "Space" && bigStage.id === "stage" && event.target.tagName !== "BUTTON") {
    event.preventDefault();
    $("play").click();
  }
});

function resetPlayer() {
  loadToken++;
  clearTimeout(timer);
  started = false;
  pauseAudio();
  if (published) {
    published = false;
    api("/api/now", "POST", { owner: OWNER, id: null }).catch(() => {});
  }
  position = 0; buffers = {}; gains = {}; lines = []; current = null;
  for (const id of ["player", "openPlayer", "retry", "lyricsPicker"]) $(id).hidden = true;
  $("songTitle").textContent = $("jobStatus").textContent = "";
}
function goHome() {
  // A musica continua tocando, no PC e no celular.
  if (!inUse()) resetPlayer();
  show("home");
  loadLibrary();
}
document.querySelector(".back").onclick = goHome;
$("tabHome").onclick = goHome;
$("tabNow").onclick = () => {
  // No celular, mostra o player dele se estiver com som; senao, o que toca no PC.
  if (started && (!GUEST || playing)) return showSong();
  show("live");
  liveActive = -2;
  loadNow();
};

/* ---------- tocando agora ---------- */
// O PC envia o estado a cada mudanca e a cada 2s.
function publish(takeover = true) {
  if (!started || !current || !buffers.instrumental) return;
  published = true;
  api("/api/now", "POST", {
    owner: OWNER, by: singerName(), takeover,
    id: current.id, lyrics: current.lyrics || "", offset: current.offset || 0, playing,
    position: Math.min(Math.max(0, now()), buffers.instrumental.duration),
    duration: buffers.instrumental.duration,
  }).catch(() => {});
}
setInterval(() => {
  if (!started || !buffers.instrumental) return;
  checkEnd(); // funciona mesmo com a aba em segundo plano
  publish(false);
}, 2000);

let live = null, liveAt = 0, liveLines = [], liveActive = -2, liveKey = "", liveBusy = false;
async function loadNow() {
  if ($("live").hidden || liveBusy) return;
  liveBusy = true;
  try {
    const sent = performance.now();
    const data = await api("/api/now");
    liveAt = (sent + performance.now()) / 2;
    live = data.id ? data : null;
    $("livePlayer").hidden = !live;
    if (!live && bigStage?.id === "liveStage") closeBig();
    $("liveTitle").textContent = live ? live.title : "Tocando agora";
    $("liveStatus").textContent = !live ? "Nenhuma música tocando agora." :
      live.playing ? `▶ Tocando: ${live.by}` : `⏸ Pausada: ${live.by}`;
    if (live && live.id + live.lyrics !== liveKey) {
      liveKey = live.id + live.lyrics;
      liveLines = parseLrc(live.lyrics);
      liveActive = -2;
      $("liveLines").replaceChildren(...liveLines.map((l) => el("p", l.text)));
      if (!liveLines.length) $("liveLines").append(el("p", "Sem letra"));
      $("liveBackground").style.backgroundImage = `url("https://i.ytimg.com/vi/${live.id}/hqdefault.jpg")`;
    }
  } catch (error) {
    live = null;
    $("livePlayer").hidden = true;
    $("liveStatus").textContent = "Sem conexão com o karaokê. Tentando de novo...";
  } finally {
    liveBusy = false;
  }
}
setInterval(loadNow, 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { liveActive = -2; loadNow(); } });

function liveTick() {
  if (live && !$("live").hidden) {
    const passed = live.playing ? (performance.now() - liveAt) / 1000 : 0;
    const t = Math.min(live.position + passed, live.duration);
    $("liveProgress").max = live.duration;
    $("liveProgress").value = t;
    $("liveTime").textContent = `${clock(t)} / ${clock(live.duration)}`;
    let index = -1;
    while (index + 1 < liveLines.length && liveLines[index + 1].time <= t - live.offset) index++;
    if (index !== liveActive) {
      const box = $("liveLines"), nodes = box.children;
      box.querySelector(".active")?.classList.remove("active");
      liveActive = index;
      const node = nodes[index];
      node?.classList.add("active");
      box.scrollTo({ top: node ? node.offsetTop - box.clientHeight / 2 : 0, behavior: "smooth" });
    }
  }
  requestAnimationFrame(liveTick);
}
requestAnimationFrame(liveTick);

/* ---------- fila da sessão ---------- */
const STATES = { ready: "Pronta", processing: "Processando...", error: "Erro no processamento" };
let queueShown = "";
async function loadQueue() {
  try {
    const entries = await api("/api/queue");
    const key = JSON.stringify(entries);
    if (key !== queueShown) {
      queueShown = key;
      $("queue").replaceChildren(...entries.map((e, i) =>
        item(`${i + 1}. ${e.title}`, `${e.singer} · ${STATES[e.state]}`, e.thumb, [
          ["Abrir", () => openSong(e.id)],
          ...(GUEST ? [] : [["Remover", async () => { await api("/api/queue/" + e.entry, "DELETE"); loadQueue(); }, "ghost"]]),
        ])));
      if (!entries.length) $("queue").append(el("p", "A fila está vazia.", "muted"));
    }
  } catch (error) {
    queueShown = "";
    $("queue").replaceChildren(el("p", error.message, "muted"));
  }
}
setInterval(loadQueue, 3000);

if (!GUEST) api("/api/session").then((s) => {
  $("sessionStatus").textContent = s.url ? "" : "Não consegui gerar o QR Code. Verifique o Wi-Fi.";
  $("qr").hidden = !s.url;
  $("qr").onerror = () => {
    $("qr").hidden = true;
    $("sessionStatus").textContent = "Erro ao gerar o QR Code. Veja o terminal.";
  };
  if (s.url) $("qr").src = "/qr.svg";
});
loadQueue();
loadLibrary();
