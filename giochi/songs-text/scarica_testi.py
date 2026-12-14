from collections import Counter, deque
import json
import os
import re
import time
import requests

HEADERS = {
    "User-Agent": "PatrizioLyricsAnalyzer/2.0",
    "Accept": "application/json",
}

FILE_OUTPUT = "testi_italiani.jsonl"
FILE_STATO = "stato_crawler_deezer.json"

# --- SOGLIE CONFIGURABILI ---
SOGLIA_FAN_FAMOSO = 50_000       # Scarica fino a 100 brani dell'artista
SOGLIA_FAN_CONOSCIUTO = 5_000    # Scarica fino a 35 brani dell'artista
SOGLIA_RANK_BRANO = 300_000      # Soglia per salvare brani ascoltati di artisti poco famosi

# Punti di partenza per coprire decenni e generi italiani diversi
RICERCHE_PLAYLIST_INIZIALI = [
    "Top Italia",
    "Hit Italiane",
    "Sanremo",
    "Rap Italiano",
    "Trap Italia",
    "Indie Italia",
    "Cantautori Italiani",
    "Rock Italiano",
    "Anni 2000 Italia",
    "Anni 90 Italia",
    "Anni 80 Italia",
    "Classici Italiani",
]

PAROLE_SPIA_IT = {
    "che", "non", "per", "con", "una", "sono", "come", "quando",
    "tutto", "della", "nella", "anche", "perché", "sempre", "mai",
    "mio", "mia", "tuo", "tua", "così", "questo", "questa"
}


def carica_brani_esistenti(file_jsonl: str) -> set[tuple[str, str]]:
    """Carica le coppie (artista, titolo) già salvate per evitare duplicati."""
    esistenti = set()
    if not os.path.exists(file_jsonl):
        return esistenti

    with open(file_jsonl, "r", encoding="utf-8") as f:
        for riga in f:
            try:
                dato = json.loads(riga)
                chiave = (dato["artist"].lower().strip(), dato["title"].lower().strip())
                esistenti.add(chiave)
            except (json.JSONDecodeError, KeyError):
                continue
    return esistenti


def carica_stato_crawler() -> tuple[set[int], deque[int]]:
    """Riprende la coda degli artisti da esplorare se lo script viene riavviato."""
    if not os.path.exists(FILE_STATO):
        return set(), deque()
    try:
        with open(FILE_STATO, "r", encoding="utf-8") as f:
            dati = json.load(f)
            return set(dati.get("visitati", [])), deque(dati.get("coda", []))
    except (json.JSONDecodeError, OSError):
        return set(), deque()


def salva_stato_crawler(visitati: set[int], coda: deque[int]):
    """Salva su disco lo stato di avanzamento nel grafo degli artisti."""
    with open(FILE_STATO, "w", encoding="utf-8") as f:
        json.dump({"visitati": list(visitati), "coda": list(coda)}, f)


def pulisci_titolo(titolo: str) -> str:
    """Rimuove diciture accessorie come (Live), (Remastered), (feat. ...)."""
    titolo = re.sub(r"\s*[\(\[].*?[\)\]]", "", titolo)
    return titolo.strip()


def testo_in_italiano(testo: str) -> bool:
    """Verifica che il testo sia effettivamente in lingua italiana."""
    parole = set(re.findall(r"[a-zàèéìòù]+", testo.lower()))
    return len(parole.intersection(PAROLE_SPIA_IT)) >= 3


def richiesta_deezer(endpoint: str, params: dict | None = None, tentativi: int = 4) -> dict | None:
    """Esegue una chiamata all'API pubblica di Deezer gestendo eventuali limiti di quota."""
    url = f"https://api.deezer.com{endpoint}"
    for tentativo in range(tentativi):
        time.sleep(0.15)  # Deezer consente fino a 50 richieste ogni 5 secondi
        try:
            resp = requests.get(url, params=params, headers=HEADERS, timeout=15)
            if resp.status_code == 200:
                dati = resp.json()
                # Deezer segnala il rate limit dentro il JSON con error.code == 4
                if isinstance(dati, dict) and "error" in dati:
                    if dati["error"].get("code") == 4:
                        attesa = 3 * (tentativo + 1)
                        print(f"  [!] Limite temporaneo Deezer, attendo {attesa}s...")
                        time.sleep(attesa)
                        continue
                    return None
                return dati
            if resp.status_code in (429, 500, 502, 503, 504):
                time.sleep(2 * (tentativo + 1))
                continue
        except requests.RequestException:
            time.sleep(2 * (tentativo + 1))
    return None


def scarica_testo_lrclib(artista: str, titolo: str, album: str | None = None, durata: int | None = None) -> str | None:
    """Recupera il testo da LRCLIB tramite match esatto o ricerca testuale."""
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


def salva_se_valido(
    f_out,
    esistenti: set[tuple[str, str]],
    artista: str,
    titolo_grezzo: str,
    album: str | None,
    durata: int | None,
    rank: int,
    etichetta_origine: str,
) -> bool:
    """Scarica il testo da LRCLIB e lo salva su file se è nuovo e in italiano."""
    titolo = pulisci_titolo(titolo_grezzo)
    if not titolo:
        return False

    chiave = (artista.lower().strip(), titolo.lower().strip())
    if chiave in esistenti:
        return False

    testo = scarica_testo_lrclib(artista, titolo, album=album, durata=durata)
    time.sleep(0.15)

    if testo and testo_in_italiano(testo):
        record = {
            "artist": artista,
            "title": titolo,
            "rank_deezer": rank,
            "lyrics": testo,
        }
        f_out.write(json.dumps(record, ensure_ascii=False) + "\n")
        f_out.flush()
        esistenti.add(chiave)
        print(f"  [+] ({etichetta_origine}) {artista} - {titolo}")
        return True

    return False


def esplora_playlist_iniziali(f_out, esistenti: set[tuple[str, str]], visitati: set[int], coda: deque[int], obiettivo: int) -> int:
    """Cerca playlist italiane per popolare la coda artisti e catturare hit di artisti minori."""
    salvati = 0
    playlist_viste = set()

    for query in RICERCHE_PLAYLIST_INIZIALI:
        if salvati >= obiettivo:
            break
        print(f"\nCerco playlist per: '{query}'...")
        ris = richiesta_deezer("/search/playlist", {"q": query, "limit": 6})
        if not ris:
            continue

        for pl in ris.get("data", []):
            pl_id = pl.get("id")
            if not pl_id or pl_id in playlist_viste:
                continue
            playlist_viste.add(pl_id)

            dettagli_pl = richiesta_deezer(f"/playlist/{pl_id}")
            if not dettagli_pl:
                continue

            tracce = dettagli_pl.get("tracks", {}).get("data", [])
            for traccia in tracce:
                if salvati >= obiettivo:
                    break

                artista_obj = traccia.get("artist") or {}
                art_id = artista_obj.get("id")
                art_nome = artista_obj.get("name", "")
                rank = traccia.get("rank", 0)

                if art_id and art_id not in visitati and art_id not in coda:
                    coda.append(art_id)

                # Cattura subito i brani abbastanza ascoltati presenti nelle playlist,
                # anche se l'artista ha pochi fan
                if rank >= SOGLIA_RANK_BRANO and art_nome:
                    album = (traccia.get("album") or {}).get("title")
                    if salva_se_valido(
                        f_out, esistenti, art_nome, traccia.get("title", ""),
                        album, traccia.get("duration"), rank, f"Hit playlist rank:{rank}"
                    ):
                        salvati += 1

    return salvati


def raccogli_per_popolarita(obiettivo_nuovi_testi: int = 2000):
    """Combina playlist iniziali ed espansione a raggiera sugli artisti italiani."""
    esistenti = carica_brani_esistenti(FILE_OUTPUT)
    visitati, coda = carica_stato_crawler()
    print(f"Testi già in archivio: {len(esistenti)} | Artisti già esplorati: {len(visitati)}")

    nuovi_salvati = 0

    try:
        with open(FILE_OUTPUT, "a", encoding="utf-8") as f_out:
            # Fase 1: se la coda artisti è vuota, popola dai semi delle playlist
            if not coda:
                nuovi_salvati += esplora_playlist_iniziali(
                    f_out, esistenti, visitati, coda, obiettivo_nuovi_testi
                )
                salva_stato_crawler(visitati, coda)

            # Fase 2: esplora gli artisti in coda e i loro correlati
            while coda and nuovi_salvati < obiettivo_nuovi_testi:
                art_id = coda.popleft()
                if art_id in visitati:
                    continue
                visitati.add(art_id)

                info_artista = richiesta_deezer(f"/artist/{art_id}")
                if not info_artista:
                    continue

                nome_artista = info_artista.get("name", "")
                nb_fan = info_artista.get("nb_fan", 0)

                # Decide quanti brani prendere in base alla popolarità dell'artista
                if nb_fan >= SOGLIA_FAN_FAMOSO:
                    limite_brani = 100
                    solo_hit = False
                    fascia = f"Famoso ({nb_fan} fan)"
                elif nb_fan >= SOGLIA_FAN_CONOSCIUTO:
                    limite_brani = 35
                    solo_hit = False
                    fascia = f"Conosciuto ({nb_fan} fan)"
                else:
                    limite_brani = 10
                    solo_hit = True
                    fascia = f"Nicchia ({nb_fan} fan - solo brani con rank >= {SOGLIA_RANK_BRANO})"

                print(f"\nArtista: {nome_artista} [{fascia}] (nuovi: {nuovi_salvati}/{obiettivo_nuovi_testi})")
                top_brani = richiesta_deezer(f"/artist/{art_id}/top", {"limit": limite_brani})
                if not top_brani:
                    continue

                brani_italiani_trovati = 0
                for traccia in top_brani.get("data", []):
                    if nuovi_salvati >= obiettivo_nuovi_testi:
                        break

                    rank = traccia.get("rank", 0)
                    if solo_hit and rank < SOGLIA_RANK_BRANO:
                        continue

                    album = (traccia.get("album") or {}).get("title")
                    salvato = salva_se_valido(
                        f_out, esistenti, nome_artista, traccia.get("title", ""),
                        album, traccia.get("duration"), rank, f"fan:{nb_fan}"
                    )
                    if salvato:
                        nuovi_salvati += 1
                        brani_italiani_trovati += 1

                # Espande il grafo solo se l'artista canta in italiano ed è almeno un po' conosciuto
                if brani_italiani_trovati > 0 and nb_fan >= SOGLIA_FAN_CONOSCIUTO:
                    correlati = richiesta_deezer(f"/artist/{art_id}/related")
                    if correlati:
                        for rel in correlati.get("data", []):
                            rel_id = rel.get("id")
                            if rel_id and rel_id not in visitati and rel_id not in coda:
                                coda.append(rel_id)

                if len(visitati) % 10 == 0:
                    salva_stato_crawler(visitati, coda)

    except KeyboardInterrupt:
        print("\n[!] Interruzione manuale: salvo lo stato e passo al conteggio...")

    salva_stato_crawler(visitati, coda)
    print(f"\nSessione completata: +{nuovi_salvati} nuovi testi (totale in archivio: {len(esistenti)}).")


def analizza_parole(file_jsonl: str, top_n: int = 30) -> list[str]:
    """Estrae tutte le parole nell'array e stampa le più frequenti."""
    if not os.path.exists(file_jsonl):
        return []

    stopwords = {
        "il", "lo", "la", "i", "gli", "le", "un", "uno", "una",
        "di", "a", "da", "in", "con", "su", "per", "tra", "fra",
        "e", "o", "ma", "che", "non", "si", "mi", "ti", "ci", "vi",
        "ha", "ho", "hai", "è", "sono", "sei", "al", "del", "nel",
        "alla", "della", "nella", "dei", "degli", "delle", "ai", "nei",
        "se", "io", "tu", "lui", "lei", "noi", "voi", "loro", "me", "te",
        "più", "come", "quando", "dove", "cosa", "tutto", "tutti", "anche",
        "questo", "questa", "quello", "quella", "qui", "qua", "là", "già",
        "però", "così", "poi", "ora", "adesso", "sempre", "mai", "solo",
        "mio", "mia", "miei", "mie", "tuo", "tua", "tuoi", "tue", "suo", "sua"
    }

    tutte_le_parole = []
    with open(file_jsonl, "r", encoding="utf-8") as f:
        for riga in f:
            dato = json.loads(riga)
            parole = re.findall(r"[a-zàèéìòù]+", dato["lyrics"].lower())
            tutte_le_parole.extend(p for p in parole if p not in stopwords and len(p) > 1)

    conteggio = Counter(tutte_le_parole)
    print(f"\nTotale parole valide nell'array: {len(tutte_le_parole)}")
    print(f"Parole uniche distinte: {len(conteggio)}")
    print(f"\nTop {top_n} parole più usate:")
    for parola, freq in conteggio.most_common(top_n):
        print(f"  {parola}: {freq}")

    return tutte_le_parole


if __name__ == "__main__":
    # Avvia la raccolta mirata per popolarità (puoi interrompere con Ctrl+C e riprendere quando vuoi)
    raccogli_per_popolarita(obiettivo_nuovi_testi=2000)
    array_parole = analizza_parole(FILE_OUTPUT, top_n=30)
