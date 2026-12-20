import csv
import json
import re
import time
import unicodedata
from collections import Counter
from pathlib import Path

import requests

EXISTING_JSONLS = [
    Path("testi_italiani.jsonl"),
]
OUTPUT_JSONL = Path("testi_italiani.jsonl")

# Se hai aggiunto la colonna `lang` in MariaDB, impostala a "it" o "en"
INCLUDE_LANG_FIELD = False
DEFAULT_LANG = "en"

MIN_LYRICS_LEN = 120

BAD_WORDS = (
    "karaoke",
    "instrumental",
    "tribute",
    "lullaby",
    "sped up",
    "slowed",
    "8-bit",
    "parody",
)

CLEAN_PAREN_RE = re.compile(
    r"\s*[\(\[].*?(remaster|live|edit|version|mono|stereo|feat|ft\.|remix|acoustic|demo|deluxe|bonus).*?[\)\]]",
    re.IGNORECASE,
)
CLEAN_DASH_RE = re.compile(
    r"\s*-\s*(remaster|live|radio edit|single version|acoustic|mono|stereo).*$",
    re.IGNORECASE,
)

session = requests.Session()
session.headers.update({"User-Agent": "songs-text-updater/1.0"})


def clean_title(title: str) -> str:
    t = CLEAN_PAREN_RE.sub("", title)
    t = CLEAN_DASH_RE.sub("", t)
    return re.sub(r"\s+", " ", t).strip()


def normalize_key(artist: str, title: str) -> tuple[str, str]:
    def norm(s: str) -> str:
        s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode("ascii")
        s = s.lower()
        s = re.sub(r"[^a-z0-9]+", " ", s).strip()
        return s

    return norm(artist), norm(clean_title(title))


def is_junk(title: str) -> bool:
    tl = title.lower()
    return any(w in tl for w in BAD_WORDS)


def load_existing_keys(paths: list[Path]) -> set[tuple[str, str]]:
    keys = set()
    for p in paths:
        if not p.exists():
            continue
        with p.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                    keys.add(normalize_key(obj["artist"], obj["title"]))
                except (KeyError, json.JSONDecodeError):
                    continue
    return keys


def deezer_get(url: str, params: dict | None = None) -> dict:
    for _ in range(3):
        r = session.get(url, params=params, timeout=30)
        r.raise_for_status()
        data = r.json()
        if isinstance(data, dict) and data.get("error", {}).get("code") == 4:
            time.sleep(5)  # quota limit Deezer (50 req / 5s)
            continue
        time.sleep(0.15)
        return data
    return {}


def from_deezer_chart(limit: int = 100) -> list[tuple[str, str]]:
    data = deezer_get("https://api.deezer.com/chart/0/tracks", {"limit": limit})
    return [(t["artist"]["name"], t["title"]) for t in data.get("data", [])]


def from_deezer_playlist(playlist_id: int | str) -> list[tuple[str, str]]:
    tracks = []
    url = f"https://api.deezer.com/playlist/{playlist_id}/tracks?limit=100"
    while url:
        data = deezer_get(url)
        for t in data.get("data", []):
            tracks.append((t["artist"]["name"], t["title"]))
        url = data.get("next")
    return tracks


def from_deezer_search_playlists(query: str, max_playlists: int = 5) -> list[tuple[str, str]]:
    res = deezer_get("https://api.deezer.com/search/playlist", {"q": query, "limit": 15})
    tracks = []
    picked = 0
    for pl in res.get("data", []):
        if pl.get("nb_tracks", 0) < 20:
            continue
        print(f"  Playlist Deezer: {pl['title']} ({pl['nb_tracks']} brani, id={pl['id']})")
        tracks.extend(from_deezer_playlist(pl["id"]))
        picked += 1
        if picked >= max_playlists:
            break
    return tracks


def from_deezer_artist_top(artist_name: str, limit: int = 25) -> list[tuple[str, str]]:
    res = deezer_get("https://api.deezer.com/search/artist", {"q": artist_name, "limit": 3})
    items = res.get("data", [])
    if not items:
        return []
    artist_id = items[0]["id"]
    top = deezer_get(f"https://api.deezer.com/artist/{artist_id}/top", {"limit": limit})
    return [(t["artist"]["name"], t["title"]) for t in top.get("data", [])]


def from_spotify_history_json(path: Path, min_ms: int = 30000, min_plays: int = 1) -> list[tuple[str, str]]:
    """Accetta sia Extended Streaming History che l'export standard di Spotify."""
    counter: Counter[tuple[str, str]] = Counter()
    with path.open("r", encoding="utf-8") as f:
        records = json.load(f)
    for rec in records:
        artist = rec.get("master_metadata_album_artist_name") or rec.get("artistName")
        title = rec.get("master_metadata_track_name") or rec.get("trackName")
        ms = rec.get("ms_played") if "ms_played" in rec else rec.get("msPlayed", 0)
        if artist and title and (ms or 0) >= min_ms:
            counter[(artist.strip(), title.strip())] += 1
    return [pair for pair, count in counter.most_common() if count >= min_plays]


def from_csv_list(path: Path) -> list[tuple[str, str]]:
    """Accetta CSV con colonne artist/title oppure Track Name/Artist Name(s)."""
    tracks = []
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            artist = (row.get("artist") or row.get("Artist Name(s)") or row.get("Artist") or "").strip()
            title = (row.get("title") or row.get("Track Name") or row.get("Title") or "").strip()
            if artist and title:
                # Spotify/Exportify separa più artisti con ";" o ","
                artist = artist.split(";")[0].split(",")[0].strip()
                tracks.append((artist, title))
    return tracks


def fetch_lyrics(artist: str, title: str) -> str | None:
    cleaned = clean_title(title)

    # 1. Match diretto
    try:
        r = session.get(
            "https://lrclib.net/api/get",
            params={"artist_name": artist, "track_name": cleaned},
            timeout=30,
        )
        if r.status_code == 200:
            data = r.json()
            lyrics = data.get("plainLyrics")
            if not data.get("instrumental") and lyrics and len(lyrics.strip()) >= MIN_LYRICS_LEN:
                return lyrics.strip()
    except requests.RequestException:
        pass

    # 2. Fallback ricerca
    try:
        r = session.get(
            "https://lrclib.net/api/search",
            params={"artist_name": artist, "track_name": cleaned},
            timeout=30,
        )
        if r.status_code == 200:
            for item in r.json():
                lyrics = item.get("plainLyrics")
                if not item.get("instrumental") and lyrics and len(lyrics.strip()) >= MIN_LYRICS_LEN:
                    return lyrics.strip()
    except requests.RequestException:
        pass

    return None


def main() -> None:
    seen = load_existing_keys(EXISTING_JSONLS + [OUTPUT_JSONL])
    print(f"Chiavi già presenti (skip duplicati): {len(seen)}")

    candidates: list[tuple[str, str]] = []

    # --- A. Worldwide / Inglesi ---
    candidates.extend(from_deezer_chart(limit=100))
    for q in [
        "Greatest Hits of All Time",
        "80s 90s 2000s hits",
        "Top 100 Pop Hits",
        "Classic Rock Greatest Hits",
    ]:
        candidates.extend(from_deezer_search_playlists(q, max_playlists=3))

    # --- B. Esempio: altre italiane via ricerca playlist Deezer ---
    # for q in ["Sanremo classici", "Successi italiani anni 90 2000", "Indie Italia", "Rap italiano classici"]:
    #     candidates.extend(from_deezer_search_playlists(q, max_playlists=3))

    # --- C. Esempio: esportazione personale Spotify JSON o CSV ---
    # for json_file in Path("spotify_export").glob("Streaming_History_Audio_*.json"):
    #     candidates.extend(from_spotify_history_json(json_file, min_plays=2))
    # candidates.extend(from_csv_list(Path("playlist.csv")))

    # --- D. Esempio: playlist specifica per ID Deezer ---
    # candidates.extend(from_deezer_playlist(3155776842))

    # Deduplica interna + filtro spazzatura
    to_fetch = []
    for artist, title in candidates:
        if is_junk(title):
            continue
        ctitle = clean_title(title)
        key = normalize_key(artist, ctitle)
        if not key[0] or not key[1] or key in seen:
            continue
        seen.add(key)
        to_fetch.append((artist.strip(), ctitle))

    print(f"Nuovi brani candidati da cercare su LRCLIB: {len(to_fetch)}")

    added = 0
    with OUTPUT_JSONL.open("a", encoding="utf-8") as out:
        for idx, (artist, title) in enumerate(to_fetch, 1):
            lyrics = fetch_lyrics(artist, title)
            if lyrics:
                row = {"artist": artist, "title": title, "lyrics": lyrics}
                if INCLUDE_LANG_FIELD:
                    row["lang"] = DEFAULT_LANG
                out.write(json.dumps(row, ensure_ascii=False) + "\n")
                out.flush()
                added += 1
                print(f"[{idx}/{len(to_fetch)}] OK ({added}): {artist} - {title}")
            else:
                print(f"[{idx}/{len(to_fetch)}] MISS: {artist} - {title}")
            time.sleep(0.15)

    print(f"Completato: aggiunti {added} testi in {OUTPUT_JSONL}")


if __name__ == "__main__":
    main()
