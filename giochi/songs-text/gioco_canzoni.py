from collections import defaultdict
import json
import os
import random
import re

FILE_TESTI = "testi_italiani.jsonl"

# Parole grammaticali troppo banali da non estrarre come sfida
PAROLE_ESCLUSE_GIOCO = {
    "il", "lo", "la", "i", "gli", "le", "un", "uno", "una",
    "di", "a", "da", "in", "con", "su", "per", "tra", "fra",
    "al", "allo", "alla", "ai", "agli", "alle", "dal", "dalla", "dai",
    "del", "dello", "della", "dei", "degli", "delle", "nel", "nella", "nei",
    "sul", "sulla", "sui", "e", "ed", "o", "ma", "però", "che", "chi", "cui",
    "non", "ne", "io", "tu", "lui", "lei", "noi", "voi", "loro", "me", "te",
    "se", "sé", "mi", "ti", "si", "ci", "vi", "li", "ce", "ve",
    "mio", "mia", "miei", "mie", "tuo", "tua", "tuoi", "tue", "suo", "sua",
    "questo", "questa", "questi", "queste", "quello", "quella", "quelli", "quelle",
    "quel", "ogni", "altro", "altra", "altri", "altre", "tutto", "tutta", "tutti", "tutte",
    "come", "quando", "dove", "cosa", "così", "perché", "mentre", "quindi", "allora",
    "più", "meno", "molto", "poco", "tanto", "troppo", "anche", "ancora", "sempre", "mai",
    "ora", "adesso", "poi", "prima", "dopo", "già", "qui", "qua", "là", "lì", "solo",
    "è", "sono", "sei", "siamo", "era", "ero", "ho", "hai", "ha", "abbiamo", "hanno",
    "fa", "fai", "faccio", "fare", "fatto", "va", "vai", "vado", "sa", "sai", "so",
    "oh", "ah", "eh", "uh", "na", "yeah", "ya", "yo", "hey", "dai", "beh", "boh"
}


def carica_indice(file_jsonl: str):
    if not os.path.exists(file_jsonl):
        raise FileNotFoundError(f"File {file_jsonl} non trovato!")

    brani = []
    # Mappa: parola -> set di indici dei brani che la contengono
    indice_parole = defaultdict(set)

    with open(file_jsonl, "r", encoding="utf-8") as f:
        for idx, riga in enumerate(f):
            dato = json.loads(riga)
            testo_pulito = re.sub(r"\[.*?\]", "", dato["lyrics"])
            righe = [r.strip() for r in testo_pulito.splitlines() if r.strip()]

            brani.append({
                "artist": dato["artist"],
                "title": dato["title"],
                "righe": righe,
                "ricerca": f"{dato['artist']} {dato['title']}".lower(),
            })

            parole_brano = set(re.findall(r"[a-zàèéìòù]+", testo_pulito.lower()))
            for p in parole_brano:
                if len(p) > 2:
                    indice_parole[p].add(idx)

    # Seleziona le parole giocabili (presenti in almeno 10 brani e non più di 450)
    parole_giocabili = [
        p for p, ids in indice_parole.items()
        if 10 <= len(ids) <= 450 and p not in PAROLE_ESCLUSE_GIOCO
    ]

    return brani, indice_parole, parole_giocabili


def trova_versi_con_parola(righe: list[str], parola: str) -> list[str]:
    pattern = re.compile(rf"\b{re.escape(parola)}\b", re.IGNORECASE)
    return [r for r in righe if pattern.search(r)]


def avvia_gioco():
    print("Caricamento archivio canzoni in corso...")
    brani, indice_parole, parole_giocabili = carica_indice(FILE_TESTI)
    print(f"Pronto! {len(brani)} canzoni caricate | {len(parole_giocabili)} parole giocabili.\n")
    print("Comandi durante il turno:")
    print("  - Scrivi il titolo o l'artista cantato per verificare subito")
    print("  - Scrivi '!parola' (es. !sole) per impostare tu una parola")
    print("  - Scrivi 's' per vedere 5 possibili soluzioni")
    print("  - Premi INVIO a vuoto per estrarre una nuova parola\n")

    parola_corrente = random.choice(parole_giocabili)

    while True:
        ids_validi = indice_parole[parola_corrente]
        print("=" * 55)
        print(f"PAROLA ESTRATTA:  >>>  {parola_corrente.upper()}  <<<   ({len(ids_validi)} brani in archivio)")
        print("=" * 55)

        while True:
            comando = input("\nVerifica canzone/artista (oppure INVIO per nuova parola): ").strip()

            if comando == "":
                parola_corrente = random.choice(parole_giocabili)
                break

            if comando.startswith("!"):
                nuova = comando[1:].strip().lower()
                if nuova in indice_parole:
                    parola_corrente = nuova
                    break
                else:
                    print(f"  [!] La parola '{nuova}' non compare in nessuna canzone dell'archivio.")
                    continue

            if comando.lower() == "s":
                campione = random.sample(list(ids_validi), min(5, len(ids_validi)))
                print("\n  Esempi di canzoni valide:")
                for idx in campione:
                    b = brani[idx]
                    versi = trova_versi_con_parola(b["righe"], parola_corrente)
                    esempio_verso = f' -> "{versi[0]}"' if versi else ""
                    print(f"   * {b['artist']} - {b['title']}{esempio_verso}")
                continue

            # Cerca tra i brani che corrispondono al testo digitato (es. "vasco" o "vita spericolata")
            termini = comando.lower().split()
            candidati = [
                idx for idx, b in enumerate(brani)
                if all(t in b["ricerca"] for t in termini)
            ]

            if not candidati:
                print(f"  [?] Nessuna canzone trovata in archivio per '{comando}'.")
                continue

            trovato_match = False
            for idx in candidati[:10]:  # Mostra al massimo i primi 10 brani corrispondenti
                b = brani[idx]
                if idx in ids_validi:
                    trovato_match = True
                    versi = trova_versi_con_parola(b["righe"], parola_corrente)
                    print(f"\n  [VALIDE] {b['artist']} - {b['title']}")
                    for v in versi[:3]:
                        print(f"     -> \"{v}\"")

            if not trovato_match:
                print(f"\n  [NO] Ho trovato {len(candidati)} brani per '{comando}', ma NESSUNO contiene '{parola_corrente.upper()}':")
                for idx in candidati[:5]:
                    print(f"     - {brani[idx]['artist']} - {brani[idx]['title']}")


if __name__ == "__main__":
    avvia_gioco()
