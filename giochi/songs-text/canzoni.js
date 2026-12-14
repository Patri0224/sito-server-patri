const FILE_JSONL = "testi_italiani.jsonl";

const PAROLE_ESCLUSE_GIOCO = new Set([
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
]);

let brani = [];
let indiceParole = new Map();
let paroleGiocabili = [];
let parolaCorrente = "";

const elStatoDb = document.getElementById("stato-db");
const elParola = document.getElementById("parola-corrente");
const elConteggio = document.getElementById("conteggio-brani");
const elRisultati = document.getElementById("risultati");
const elFormImposta = document.getElementById("form-imposta");
const elInputImposta = document.getElementById("input-imposta-parola");
const elMsgImposta = document.getElementById("msg-imposta");
const elInputVerifica = document.getElementById("input-verifica");

function costruisciIndiceDaTestoJsonl(testoGrezzo) {
  const nuoviBrani = [];
  const nuovoIndice = new Map();
  const righeFile = testoGrezzo.split(/\r?\n/);

  for (const riga of righeFile) {
    if (!riga.trim()) continue;
    let dato;
    try {
      dato = JSON.parse(riga);
    } catch {
      continue;
    }
    if (!dato.artist || !dato.title || !dato.lyrics) continue;

    const idx = nuoviBrani.length;
    const testoPulito = dato.lyrics.replace(/\[.*?\]/g, "");
    const righeTesto = testoPulito
      .split(/\r?\n/)
      .map((r) => r.trim())
      .filter(Boolean);

    nuoviBrani.push({
      artist: dato.artist,
      title: dato.title,
      righe: righeTesto,
      ricerca: `${dato.artist} ${dato.title}`.toLowerCase(),
    });

    const matches = testoPulito.toLowerCase().match(/[a-zàèéìòù]+/g) || [];
    const paroleUniche = new Set(matches);
    for (const p of paroleUniche) {
      if (p.length > 2) {
        if (!nuovoIndice.has(p)) nuovoIndice.set(p, new Set());
        nuovoIndice.get(p).add(idx);
      }
    }
  }

  const minOccorrenze = nuoviBrani.length >= 30 ? 10 : 1;
  const giocabili = [];
  for (const [parola, ids] of nuovoIndice.entries()) {
    if (ids.size >= minOccorrenze && ids.size <= 450 && !PAROLE_ESCLUSE_GIOCO.has(parola)) {
      giocabili.push(parola);
    }
  }

  brani = nuoviBrani;
  indiceParole = nuovoIndice;
  paroleGiocabili = giocabili;

  elStatoDb.textContent = `${brani.length.toLocaleString("it-IT")} canzoni caricate | ${paroleGiocabili.length.toLocaleString("it-IT")} parole giocabili`;

  if (paroleGiocabili.length > 0 && (!parolaCorrente || !indiceParole.has(parolaCorrente))) {
    estraiNuovaParola();
  } else if (parolaCorrente) {
    aggiornaVistaParola();
  }
}

async function caricaDalServer() {
  elStatoDb.textContent = "Ricaricamento testi_italiani.jsonl dal server...";
  try {
    const resp = await fetch(`${FILE_JSONL}?t=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const testo = await resp.text();
    costruisciIndiceDaTestoJsonl(testo);
  } catch (err) {
    elStatoDb.textContent = `Impossibile leggere ${FILE_JSONL} automaticamente (${err.message}). Usa "Carica .jsonl".`;
  }
}

function aggiornaVistaParola() {
  if (!parolaCorrente) return;
  const ids = indiceParole.get(parolaCorrente) || new Set();
  elParola.textContent = parolaCorrente.toUpperCase();
  elConteggio.textContent = `${ids.size} brani in archivio`;
  elRisultati.innerHTML = "";
  elInputVerifica.value = "";
  elInputVerifica.focus();
}

function estraiNuovaParola() {
  if (paroleGiocabili.length === 0) return;
  const scelta = paroleGiocabili[Math.floor(Math.random() * paroleGiocabili.length)];
  parolaCorrente = scelta;
  elMsgImposta.classList.add("hidden");
  aggiornaVistaParola();
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function trovaVersiConParola(righe, parola) {
  const esc = escapeRegExp(parola);
  const regexTest = new RegExp(`(^|[^a-zàèéìòù])${esc}(?=$|[^a-zàèéìòù])`, "i");
  const regexHighlight = new RegExp(`(^|[^a-zàèéìòù])(${esc})(?=$|[^a-zàèéìòù])`, "gi");

  return righe
    .filter((r) => regexTest.test(r))
    .map((r) => escapeHtml(r).replace(regexHighlight, "$1<mark>$2</mark>"));
}

function mostraSoluzioni() {
  if (!parolaCorrente) return;
  const ids = Array.from(indiceParole.get(parolaCorrente) || []);
  if (ids.length === 0) return;

  // Mescola e prende fino a 5 brani casuali
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const campione = ids.slice(0, 5);

  elRisultati.innerHTML = campione
    .map((idx) => {
      const b = brani[idx];
      const versi = trovaVersiConParola(b.righe, parolaCorrente);
      const primoVerso = versi[0] ? `<div class="verso">→ "${versi[0]}"</div>` : "";
      return `
        <div class="box-esito esito-valido">
          <div class="titolo-brano">${escapeHtml(b.artist)} - ${escapeHtml(b.title)}</div>
          ${primoVerso}
        </div>
      `;
    })
    .join("");
}

function verificaCanzone(query) {
  const pulita = query.trim().toLowerCase();
  if (!pulita || !parolaCorrente) return;

  const termini = pulita.split(/\s+/);
  const candidati = [];
  for (let idx = 0; idx < brani.length; idx++) {
    if (termini.every((t) => brani[idx].ricerca.includes(t))) {
      candidati.push(idx);
    }
  }

  if (candidati.length === 0) {
    elRisultati.innerHTML = `
      <div class="box-esito esito-info">
        <strong>[?]</strong> Nessuna canzone trovata in archivio per "<strong>${escapeHtml(query)}</strong>".
      </div>
    `;
    return;
  }

  const idsValidi = indiceParole.get(parolaCorrente) || new Set();
  const validiTrovati = candidati.slice(0, 10).filter((idx) => idsValidi.has(idx));

  if (validiTrovati.length > 0) {
    elRisultati.innerHTML = validiTrovati
      .map((idx) => {
        const b = brani[idx];
        const versi = trovaVersiConParola(b.righe, parolaCorrente)
          .slice(0, 3)
          .map((v) => `<div class="verso">→ "${v}"</div>`)
          .join("");
        return `
          <div class="box-esito esito-valido">
            <div class="titolo-brano">[VALIDE] ${escapeHtml(b.artist)} - ${escapeHtml(b.title)}</div>
            ${versi}
          </div>
        `;
      })
      .join("");
  } else {
    const esempiNo = candidati
      .slice(0, 5)
      .map((idx) => `<li>${escapeHtml(brani[idx].artist)} - ${escapeHtml(brani[idx].title)}</li>`)
      .join("");
    elRisultati.innerHTML = `
      <div class="box-esito esito-no">
        <div class="titolo-brano">
          [NO] Ho trovato ${candidati.length} brani per "${escapeHtml(query)}", ma NESSUNO contiene "${parolaCorrente.toUpperCase()}":
        </div>
        <ul class="lista-scartati">${esempiNo}</ul>
      </div>
    `;
  }
}

// Eventi pulsanti e form
document.getElementById("btn-nuova").addEventListener("click", estraiNuovaParola);

document.getElementById("btn-soluzioni").addEventListener("click", mostraSoluzioni);

document.getElementById("btn-ricarica").addEventListener("click", caricaDalServer);

document.getElementById("btn-toggle-imposta").addEventListener("click", () => {
  elFormImposta.classList.toggle("hidden");
  elMsgImposta.classList.add("hidden");
  if (!elFormImposta.classList.contains("hidden")) {
    elInputImposta.value = "";
    elInputImposta.focus();
  }
});

elFormImposta.addEventListener("submit", (e) => {
  e.preventDefault();
  const nuova = elInputImposta.value.trim().toLowerCase();
  if (!nuova) return;

  if (indiceParole.has(nuova)) {
    parolaCorrente = nuova;
    elFormImposta.classList.add("hidden");
    elMsgImposta.classList.add("hidden");
    aggiornaVistaParola();
  } else {
    elMsgImposta.textContent = `La parola "${nuova}" non compare in nessuna canzone dell'archivio.`;
    elMsgImposta.classList.remove("hidden");
  }
});

document.getElementById("form-verifica").addEventListener("submit", (e) => {
  e.preventDefault();
  verificaCanzone(elInputVerifica.value);
});

document.getElementById("input-file-jsonl").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    costruisciIndiceDaTestoJsonl(String(reader.result || ""));
  };
  reader.readAsText(file, "utf-8");
});

// Avvio automatico
caricaDalServer();