import io, json, math, os, re, shutil, socket, subprocess, sys, threading, time, uuid, urllib.parse, urllib.request
from pathlib import Path

from flask import Flask, Response, abort, jsonify, render_template, request, send_from_directory
from yt_dlp import YoutubeDL

BASE = Path(__file__).resolve().parent
LIB = BASE / "biblioteca"
MODELS = Path.home() / "karaoke" / "modelos"
LIB.mkdir(exist_ok=True)

# 1o passo: separa instrumental e vozes. 2o: divide as vozes em principal e apoio.
MODEL_VOCALS = "UVR-MDX-NET-Inst_HQ_3.onnx"
MODEL_KARAOKE = "UVR_MDXNET_KARA_2.onnx"
TRACKS = ("instrumental", "apoio", "principal")
ID_RE = re.compile(r"[A-Za-z0-9_-]{11}")

app = Flask(__name__)
jobs = {}
jobs_lock = threading.Lock()
cpu_lock = threading.Lock()   # processa uma musica por vez


def video_id(text):
    """Retorna o ID se o texto for um link do YouTube; senao, None."""
    text = text.strip()
    if not re.match(r"(https?://)?((www|m|music)\.)?(youtube\.com|youtu\.be)/", text, re.I):
        return None
    url = urllib.parse.urlparse(text if "://" in text else "https://" + text)
    parts = url.path.strip("/").split("/")
    if url.hostname.lower() == "youtu.be":
        vid = parts[0]
    elif parts[0] in ("shorts", "embed", "live") and len(parts) > 1:
        vid = parts[1]
    else:
        vid = urllib.parse.parse_qs(url.query).get("v", [""])[0]
    return vid if ID_RE.fullmatch(vid) else None


def watch_url(vid):
    return f"https://www.youtube.com/watch?v={vid}"


def summary(info):
    return {
        "id": info["id"],
        "title": info.get("title") or "Sem titulo",
        "channel": info.get("channel") or info.get("uploader") or "",
        "duration": int(info.get("duration") or 0),
        "thumb": f"https://i.ytimg.com/vi/{info['id']}/hqdefault.jpg",
    }


def folder(vid):
    if not ID_RE.fullmatch(vid):
        abort(404)
    return LIB / vid


def read_meta(path):
    return json.loads((path / "meta.json").read_text(encoding="utf-8"))


def save_meta(path, meta):
    (path / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")


def separator_exe():
    name = "audio-separator.exe" if os.name == "nt" else "audio-separator"
    local = Path(sys.executable).parent / name
    exe = str(local) if local.exists() else shutil.which("audio-separator")
    if not exe:
        raise RuntimeError("audio-separator nao encontrado. Rode o app com o Python do .venv-backing-313.")
    return exe


def separate(source, out, model, names):
    cmd = [separator_exe(), str(source), "--model_filename", model,
           "--model_file_dir", str(MODELS), "--output_dir", str(out),
           "--output_format", "MP3", "--custom_output_names", json.dumps(names)]
    with open(out / "processamento.log", "a", encoding="utf-8") as log:
        subprocess.run(cmd, check=True, stdout=log, stderr=subprocess.STDOUT,
                       env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    for name in names.values():
        if not (out / f"{name}.mp3").exists():
            raise RuntimeError(f"A separacao nao gerou {name}.mp3. Veja processamento.log.")


def set_job(vid, status, message):
    with jobs_lock:
        jobs[vid] = {"status": status, "message": message}


def process(vid):
    out = LIB / vid
    try:
        set_job(vid, "processing", "Na fila...")
        with cpu_lock:
            set_job(vid, "processing", "1/3 Baixando o audio...")
            opts = {"format": "bestaudio/best", "noplaylist": True, "quiet": True,
                    "outtmpl": str(out / "original.%(ext)s"),
                    "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3"}]}
            with YoutubeDL(opts) as ydl:
                ydl.download([watch_url(vid)])
            set_job(vid, "processing", "2/3 Separando o instrumental das vozes (pode demorar)...")
            separate(out / "original.mp3", out, MODEL_VOCALS,
                     {"Instrumental": "instrumental", "Vocals": "vozes"})
            set_job(vid, "processing", "3/3 Separando voz principal e vocais de apoio...")
            separate(out / "vozes.mp3", out, MODEL_KARAOKE,
                     {"Vocals": "principal", "Instrumental": "apoio"})
        meta = read_meta(out)
        meta["ready"] = True
        save_meta(out, meta)
        set_job(vid, "ready", "Pronto!")
    except Exception as error:
        app.logger.exception("Falha ao processar %s", vid)
        set_job(vid, "error", f"Erro: {error}")


meta_lock = threading.Lock()


PORT = 5000
MAX_QUEUE, MAX_PER_GUEST, MAX_SECONDS = 30, 3, 600
queue = []
queue_lock = threading.Lock()
# Unicas rotas liberadas para os outros aparelhos da rede.
GUEST_ENDPOINTS = {"guest", "search", "get_queue", "add_to_queue", "static",
                   "library", "song", "lyrics", "audio", "delete_song", "get_now", "set_now"}


def is_host():
    # Confere o IP e tambem o endereco digitado (evita DNS rebinding).
    name = urllib.parse.urlsplit("//" + request.host).hostname
    return request.remote_addr == "127.0.0.1" and name in ("127.0.0.1", "localhost")


@app.before_request
def restrict_guests():
    if not is_host() and request.endpoint not in GUEST_ENDPOINTS:
        abort(403)


def lan_ip():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("8.8.8.8", 80))   # nao envia dados; so descobre o IP local
            return s.getsockname()[0]
        except OSError:
            return None


def start_processing(info):
    out = folder(info["id"])
    out.mkdir(exist_ok=True)
    with meta_lock:
        if (out / "meta.json").exists():
            meta = read_meta(out)
        else:
            meta = summary(info)
            meta.update(ready=False, lyrics="", offset=0)
            save_meta(out, meta)
    with jobs_lock:
        running = jobs.get(info["id"], {}).get("status") == "processing"
        start = not meta["ready"] and not running
        if start:
            jobs[info["id"]] = {"status": "processing", "message": "Na fila..."}
    if start:
        threading.Thread(target=process, args=(info["id"],), daemon=True).start()
    return meta


def song_state(vid):
    meta_file = LIB / vid / "meta.json"
    if meta_file.exists() and read_meta(LIB / vid)["ready"]:
        return "ready"
    return jobs.get(vid, {}).get("status", "error")


@app.get("/fila")
def guest():
    return render_template("index.html", guest=True)


@app.get("/api/session")
def session_info():
    ip = lan_ip()
    return jsonify(url=f"http://{ip}:{PORT}/fila" if ip else None)


# "Tocando agora": o PC informa o que esta tocando e os outros aparelhos consultam.
now_playing = {}
now_lock = threading.Lock()


@app.get("/api/now")
def get_now():
    with now_lock:
        state = dict(now_playing)
    if not state or not (LIB / state["id"] / "meta.json").exists():
        return jsonify(id=None)
    elapsed = time.monotonic() - state.pop("updated")
    # Sem noticias do PC por muito tempo: a pagina foi fechada ou o PC dormiu.
    if elapsed > 15:
        return jsonify(id=None)
    if state["playing"]:
        state["position"] = min(state["position"] + elapsed, state["duration"])
    return jsonify(state)


@app.post("/api/now")
def set_now():
    # Qualquer aparelho pode informar o que toca nele. Exigir JSON barra outros sites.
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify(error="Pedido invalido."), 400
    owner = str(data.get("owner", ""))[:40]
    by = (str(data.get("by", "")).strip()[:30] or "Convidado") if not is_host() else "PC"
    if not owner:
        return jsonify(error="Pedido invalido."), 400
    if data.get("id") is None:
        with now_lock:  # so quem esta tocando pode encerrar
            if now_playing.get("owner") == owner:
                now_playing.clear()
        return jsonify(ok=True)
    path = folder(str(data["id"]))
    if not (path / "meta.json").exists():
        with now_lock:
            now_playing.clear()
        return jsonify(error="Musica nao encontrada."), 404
    try:
        position, duration, offset = (float(data[k]) for k in ("position", "duration", "offset"))
    except (KeyError, TypeError, ValueError):
        return jsonify(error="Pedido invalido."), 400
    if not all(map(math.isfinite, (position, duration, offset))):
        return jsonify(error="Pedido invalido."), 400
    with meta_lock:  # evita ler o arquivo enquanto a sincronia e gravada
        title = read_meta(path)["title"]
    state = {"id": path.name, "title": title, "owner": owner, "by": by,
             "lyrics": str(data.get("lyrics") or "")[:100000], "playing": data.get("playing") is True,
             "position": position, "duration": duration, "offset": offset,
             "updated": time.monotonic()}
    with now_lock:
        current = now_playing
        fresh = current and time.monotonic() - current["updated"] <= 15
        # Um aparelho pausado nao tira o lugar de outro que esta tocando.
        # Outro aparelho tocando so e substituido por quem acabou de tocar ou mexer (takeover).
        if fresh and current["owner"] != owner and current["playing"] and not (
                state["playing"] and data.get("takeover") is True):
            return jsonify(ok=True, ignored=True)
        now_playing.clear()
        now_playing.update(state)
    return jsonify(ok=True)


@app.get("/qr.svg")
def qr_code():
    import qrcode  # importado aqui: se faltar, so o QR Code para de funcionar
    from qrcode.image.svg import SvgPathFillImage
    ip = lan_ip()
    if not ip:
        abort(503)
    image = qrcode.make(f"http://{ip}:{PORT}/fila", image_factory=SvgPathFillImage, border=4)
    buffer = io.BytesIO()
    image.save(buffer)
    return Response(buffer.getvalue(), mimetype="image/svg+xml")


@app.get("/api/queue")
def get_queue():
    with queue_lock:
        items = [{k: v for k, v in e.items() if k != "ip"} for e in queue]
    return jsonify([{**e, "state": song_state(e["id"])} for e in items])


@app.post("/api/queue")
def add_to_queue():
    # Exigir JSON impede que outros sites enviem formularios para o app.
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify(error="Pedido invalido."), 400
    vid = str(data.get("id", ""))
    singer = str(data.get("singer", "")).strip()[:30] or "Convidado"
    if not ID_RE.fullmatch(vid):
        return jsonify(error="Musica invalida."), 400

    def limit_error():
        if len(queue) >= MAX_QUEUE:
            return "A fila esta cheia."
        if not is_host() and sum(e["ip"] == request.remote_addr for e in queue) >= MAX_PER_GUEST:
            return f"Limite de {MAX_PER_GUEST} musicas na fila por aparelho."
        if any(e["id"] == vid for e in queue):
            return "Essa musica ja esta na fila."

    with queue_lock:
        error = limit_error()
    if error:
        return jsonify(error=error), 409
    # Os dados vem do YouTube, nao do aparelho do convidado.
    try:
        with YoutubeDL({"quiet": True, "noplaylist": True, "skip_download": True}) as ydl:
            info = ydl.extract_info(watch_url(vid), download=False)
    except Exception:
        return jsonify(error="Nao consegui consultar esse video."), 502
    if info.get("is_live") or not 0 < (info.get("duration") or 0) <= MAX_SECONDS:
        return jsonify(error="Escolha um video de ate 10 minutos (sem ser ao vivo)."), 400
    with queue_lock:
        error = limit_error()
        if error:
            return jsonify(error=error), 409
        meta = start_processing(info)
        queue.append({"entry": uuid.uuid4().hex, "id": vid, "title": meta["title"],
                      "thumb": meta["thumb"], "singer": singer, "ip": request.remote_addr})
    return jsonify(ok=True), 201


@app.delete("/api/queue/<entry>")
def remove_from_queue(entry):
    with queue_lock:
        queue[:] = [e for e in queue if e["entry"] != entry]
    return jsonify(ok=True)


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/search")
def search():
    query = request.args.get("q", "").strip()
    if not query:
        return jsonify([])
    vid = video_id(query)
    if not vid and re.match(r"https?://", query, re.I):
        return jsonify(error="Use um link de video do YouTube."), 400
    try:
        opts = {"quiet": True, "noplaylist": True, "skip_download": True,
                "extract_flat": "in_playlist"}
        with YoutubeDL(opts) as ydl:
            if vid:
                results = [ydl.extract_info(watch_url(vid), download=False)]
            else:
                results = ydl.extract_info(f"ytsearch8:{query}", download=False)["entries"]
        return jsonify([summary(r) for r in results if r and ID_RE.fullmatch(r.get("id", ""))])
    except Exception as error:
        return jsonify(error=f"Falha na busca: {error}"), 502


@app.post("/api/songs")
def add_song():
    data = request.get_json(silent=True) or {}
    vid = str(data.get("id", ""))
    folder(vid)
    return jsonify(start_processing({**data, "id": vid}))


@app.get("/api/songs")
def library():
    paths = sorted(LIB.glob("*/meta.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    return jsonify([read_meta(p.parent) for p in paths])


@app.get("/api/songs/<vid>")
def song(vid):
    out = folder(vid)
    if not (out / "meta.json").exists():
        abort(404)
    meta = read_meta(out)
    default = ({"status": "ready", "message": "Pronto!"} if meta["ready"] else
               {"status": "error", "message": "Processamento interrompido."})
    return jsonify(**meta, job=jobs.get(vid, default))


@app.patch("/api/songs/<vid>")
def update_song(vid):
    out = folder(vid)
    data = request.get_json(silent=True) or {}
    with meta_lock:
        if not (out / "meta.json").exists():
            abort(404)
        meta = read_meta(out)
        if isinstance(data.get("lyrics"), str):
            meta["lyrics"] = data["lyrics"]
        if isinstance(data.get("offset"), (int, float)):
            meta["offset"] = round(data["offset"], 1)
        save_meta(out, meta)
    return jsonify(meta)


@app.delete("/api/songs/<vid>")
def delete_song(vid):
    out = folder(vid)
    trash = BASE / f".apagando-{uuid.uuid4().hex}"
    with queue_lock, meta_lock, jobs_lock:
        if not out.is_dir():
            return jsonify(error="Musica nao encontrada."), 404
        if jobs.get(vid, {}).get("status") == "processing":
            return jsonify(error="Espere o processamento terminar para apagar."), 409
        try:
            out.rename(trash)  # tira da biblioteca de uma vez
        except OSError:
            return jsonify(error="A musica pode estar em uso. Pare de tocar e tente de novo."), 409
        queue[:] = [e for e in queue if e["id"] != vid]
        jobs.pop(vid, None)
    shutil.rmtree(trash, ignore_errors=True)
    return jsonify(ok=True)


@app.get("/api/lyrics")
def lyrics():
    url = "https://lrclib.net/api/search?" + urllib.parse.urlencode(
        {"q": request.args.get("q", "")})
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "karaoke-web (projeto de estudante)"})
        with urllib.request.urlopen(req, timeout=15) as response:
            found = json.load(response)
    except Exception as error:
        return jsonify(error=f"Falha ao buscar letras: {error}"), 502
    return jsonify([
        {"title": f"{r.get('artistName', '')} - {r.get('trackName', '')}",
         "duration": int(r.get("duration") or 0), "lyrics": r["syncedLyrics"]}
        for r in found if r.get("syncedLyrics")])


@app.get("/audio/<vid>/<track>")
def audio(vid, track):
    if track not in TRACKS:
        abort(404)
    return send_from_directory(folder(vid), f"{track}.mp3")


if __name__ == "__main__":
    # 0.0.0.0 permite o acesso pela rede; restrict_guests() limita os convidados.
    print(f"Painel (neste PC): http://127.0.0.1:{PORT}")
    print(f"Convidados:        http://{lan_ip() or 'IP-DO-PC'}:{PORT}/fila")
    app.run(host="0.0.0.0", port=PORT, threaded=True, debug=False)
