from collections import deque
import json
import os
import re
import time
import requests

HEADERS = {
    "User-Agent": "PatrizioSongGame/1.0",
    "Accept": "application/json",
}

FILE_OUTPUT = "testi_italiani.jsonl"
FILE_STATO = "stato_crawler_deezer.json"

# Soglie ampie per includere tutti gli artisti conosciuti e le hit singole
SOGLIA_FAN_FAMOSO = 25_000       # Scarica fino a 100 brani dell'artista
SOGLIA_FAN_CONOSCIUTO = 1_000    # Scarica fino a 40 brani dell'artista
SOGLIA_RANK_BRANO = 150_000      # Cattura anche singole hit di artisti con pochissimi fan

# Ricerche mirate sulle canzoni più note e cantate in Italia
RICERCHE_PLAYLIST = [
    "Karaoke Italiano",
    "Canzoni Italiane Famose",
    "Top Italia",
    "Top 50 Italia",
    "Radio Italia",
    "Sanremo",
    "Sanremo Storia",
    "Tormentoni Estivi",
    "Pop Italiano",
    "Cantautori Italiani",
    "Rock Italiano",
    "Rap Italiano",
    "Trap Italia",
    "Indie Italia",
    "Anni 60 Italia",
    "Anni 70 Italia",
    "Anni 80 Italia",
    "Anni 90 Italia",
    "Anni 2000 Italia",
    "Anni 2010 Italia",
    "Hit Italiane 2020",
    "Hit Italiane 2022",
    "Hit Italiane 2024",
    "Hit Italiane 2025",
    "Hit Italiane 2026",
    "Sigle Cartoni Animati",
]

PAROLE_SPIA_IT = {
    "che", "non", "per", "con", "una", "sono", "come", "quando",
    "tutto", "della", "nella", "anche", "perché", "sempre", "mai",
    "mio", "mia", "tuo", "tua", "così", "questo", "questa"
}


def carica_brani_esistenti(file_jsonl: str) -> set[tuple[str, str]]:
    esistenti = set()
    if not os.path.exists(file_jsonl):
        return esistenti
    with open(file_jsonl, "r", encoding="utf-8") as f:
        for riga in f:
            try:
                dato = json.loads(riga)
                esistenti.add((dato["artist"].lower().strip(), dato["title"].lower().strip()))
            except (json.JSONDecodeError, KeyError):
                continue
    return esistenti


def carica_stato() -> tuple[set[int], deque[int]]:
    if not os.path.exists(FILE_STATO):
        return set(), deque()
    try:
        with open(FILE_STATO, "r", encoding="utf-8") as f:
            dati = json.load(f)
            return set(dati.get("visitati", [])), deque(dati.get("coda", []))
    except (json.JSONDecodeError, OSError):
        return set(), deque()


def salva_stato(visitati: set[int], coda: deque[int]):
    with open(FILE_STATO, "w", encoding="utf-8") as f:
        json.dump({"visitati": list(visitati), "coda": list(coda)}, f)


def pulisci_titolo(titolo: str) -> str:
    titolo = re.sub(r"\s*[\(\[].*?[\)\]]", "", titolo)
    return titolo.strip()


def testo_in_italiano(testo: str) -> bool:
    parole = set(re.findall(r"[a-zàèéìòù]+", testo.lower()))
    return len(parole.intersection(PAROLE_SPIA_IT)) >= 3


def richiesta_deezer(endpoint: str, params: dict | None = None, tentativi: int = 4) -> dict | None:
    url = f"https://api.deezer.com{endpoint}"
    for tentativo in range(tentativi):
        time.sleep(0.12)
        try:
            resp = requests.get(url, params=params, headers=HEADERS, timeout=15)
            if resp.status_code == 200:
                dati = resp.json()
                if isinstance(dati, dict) and "error" in dati:
                    if dati["error"].get("code") == 4:
                        time.sleep(3 * (tentativo + 1))
                        continue
                    return None
                return dati
            if resp.status_code in (429, 500, 502, 503, 504):
                time.sleep(2 * (tentativo + 1))
        except requests.RequestException:
            time.sleep(2 * (tentativo + 1))
    return None


def scarica_testo_lrclib(artista: str, titolo: str, album: str | None = None, durata: int | None = None) -> str | None:
    params_get = {"artist_name": artista, "track_name": titolo}
    if album:
        params_get["album_name"] = album
    if durata:
        params_get["duration"] = durata

    try:
        resp = requests.get("https://lrclib.net/api/get", params=params_get, headers=HEADERS, timeout=10)
        if resp.status_code == 200:
            testo = resp.json().get("plainLyrics")
            if testo:
                return testo

        resp_search = requests.get(
            "https://lrclib.net/api/search",
            params={"artist_name": artista, "track_name": titolo},
            headers=HEADERS,
            timeout=10,
        )
        if resp_search.status_code == 200:
            for item in resp_search.json():
                if item.get("plainLyrics"):
                    return item["plainLyrics"]
    except requests.RequestException:
        return None
    return None


def salva_se_valido(f_out, esistenti, artista, titolo_grezzo, album, durata, rank, tag) -> bool:
    titolo = pulisci_titolo(titolo_grezzo)
    if not titolo:
        return False

    chiave = (artista.lower().strip(), titolo.lower().strip())
    if chiave in esistenti:
        return False

    testo = scarica_testo_lrclib(artista, titolo, album=album, durata=durata)
    time.sleep(0.1)

    if testo and testo_in_italiano(testo):
        record = {
            "artist": artista,
            "title": titolo,
            "lyrics": testo,
        }
        f_out.write(json.dumps(record, ensure_ascii=False) + "\n")
        f_out.flush()
        esistenti.add(chiave)
        print(f"  [+] ({tag}) {artista} - {titolo}")
        return True
    return False


def espandi_archivio(obiettivo_nuovi: int = 15000):
    esistenti = carica_brani_esistenti(FILE_OUTPUT)
    visitati, coda = carica_stato()
    print(f"Brani già in archivio: {len(esistenti)} | Artisti già esplorati: {len(visitati)}")

    nuovi_salvati = 0
    playlist_viste = set()

    try:
        with open(FILE_OUTPUT, "a", encoding="utf-8") as f_out:
            # 1. Scansiona tutte le playlist chiave (karaoke, decenni, Sanremo, generi)
            for query in RICERCHE_PLAYLIST:
                if nuovi_salvati >= obiettivo_nuovi:
                    break
                print(f"\n=== Cerco playlist: '{query}' ===")
                ris = richiesta_deezer("/search/playlist", {"q": query, "limit": 8})
                if not ris:
                    continue

                for pl in ris.get("data", []):
                    pl_id = pl.get("id")
                    if not pl_id or pl_id in playlist_viste:
                        continue
                    playlist_viste.add(pl_id)

                    tracce_ris = richiesta_deezer(f"/playlist/{pl_id}/tracks", {"limit": 100})
                    if not tracce_ris:
                        continue

                    for traccia in tracce_ris.get("data", []):
                        if nuovi_salvati >= obiettivo_nuovi:
                            break
                        art = traccia.get("artist") or {}
                        art_id = art.get("id")
                        art_nome = art.get("name", "")
                        rank = traccia.get("rank", 0)

                        if art_id and art_id not in visitati and art_id not in coda:
                            coda.append(art_id)

                        if art_nome and rank >= SOGLIA_RANK_BRANO:
                            album = (traccia.get("album") or {}).get("title")
                            if salva_se_valido(
                                f_out, esistenti, art_nome, traccia.get("title", ""),
                                album, traccia.get("duration"), rank, "Playlist"
                            ):
                                nuovi_salvati += 1

            salva_stato(visitati, coda)

            # 2. Esplora a raggiera tutti gli artisti raccolti e i loro correlati
            while coda and nuovi_salvati < obiettivo_nuovi:
                art_id = coda.popleft()
                if art_id in visitati:
                    continue
                visitati.add(art_id)

                info = richiesta_deezer(f"/artist/{art_id}")
                if not info:
                    continue

                nome_artista = info.get("name", "")
                nb_fan = info.get("nb_fan", 0)

                if nb_fan >= SOGLIA_FAN_FAMOSO:
                    limite = 100
                    solo_hit = False
                elif nb_fan >= SOGLIA_FAN_CONOSCIUTO:
                    limite = 40
                    solo_hit = False
                else:
                    limite = 15
                    solo_hit = True

                print(f"\nArtista: {nome_artista} (fan: {nb_fan}) | Totale archivio: {len(esistenti)}")
                top = richiesta_deezer(f"/artist/{art_id}/top", {"limit": limite})
                if not top:
                    continue

                trovati_it = 0
                for traccia in top.get("data", []):
                    if nuovi_salvati >= obiettivo_nuovi:
                        break
                    rank = traccia.get("rank", 0)
                    if solo_hit and rank < SOGLIA_RANK_BRANO:
                        continue

                    album = (traccia.get("album") or {}).get("title")
                    if salva_se_valido(
                        f_out, esistenti, nome_artista, traccia.get("title", ""),
                        album, traccia.get("duration"), rank, f"fan:{nb_fan}"
                    ):
                        nuovi_salvati += 1
                        trovati_it += 1

                if trovati_it > 0 and nb_fan >= SOGLIA_FAN_CONOSCIUTO:
                    correlati = richiesta_deezer(f"/artist/{art_id}/related")
                    if correlati:
                        for rel in correlati.get("data", []):
                            rel_id = rel.get("id")
                            if rel_id and rel_id not in visitati and rel_id not in coda:
                                coda.append(rel_id)

                if len(visitati) % 15 == 0:
                    salva_stato(visitati, coda)

    except KeyboardInterrupt:
        print("\n[!] Interrotto manualmente, stato salvato.")

    salva_stato(visitati, coda)
    print(f"\nFinito! Aggiunti {nuovi_salvati} brani. Totale in archivio: {len(esistenti)}.")


if __name__ == "__main__":
    espandi_archivio(obiettivo_nuovi=15000)
