const IDB_NAME = "canzoni_offline_db";
const IDB_STORE = "pack";
const IDB_KEY = "main";
const LS_GIOCATORI_KEY = "canzoni_giocatori_v1";
const SYNC_INTERVAL_MS = 20000;

let brani = [];
let indiceParole = new Map();
let paroleGiocabili = [];
let versioneArchivio = null;

let parolaCorrente = "";
let criterioOrdine = "popolarita";
let statoRisultatiCorrente = null;

// Stato locale dei punti (source of truth sul telefono)
let statoGiocatori = {
  giocatori: [], // { nome, punti, attivo, utilizzi }
  eliminati: [], // nomi eliminati definitivamente dal DB in attesa di sync
  dirty: false,
  lastSync: 0,
};
let syncRevision = 0;
let syncInCorso = false;
let syncDebounceTimer = null;

const elStatoDb = document.getElementById("stato-db");
const elParola = document.getElementById("parola-corrente");
const elConteggio = document.getElementById("conteggio-brani");
const elRisultati = document.getElementById("risultati");
const elRisultatiToolbar = document.getElementById("risultati-toolbar");
const elRisultatiCount = document.getElementById("risultati-count");
const elFormImposta = document.getElementById("form-imposta");
const elInputImposta = document.getElementById("input-imposta-parola");
const elMsgImposta = document.getElementById("msg-imposta");
const elInputVerifica = document.getElementById("input-verifica");

const elStatoSyncPunti = document.getElementById("stato-sync-punti");
const elListaGiocatori = document.getElementById("lista-giocatori");
const elFormGiocatore = document.getElementById("form-giocatore");
const elInputGiocatore = document.getElementById("input-giocatore");
const elSuggerimentiGiocatori = document.getElementById("suggerimenti-giocatori");
const elBoxSalvati = document.getElementById("box-salvati");
const elListaSalvati = document.getElementById("lista-salvati");

// --- UTILITÀ ---
function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function evidenziaParola(verso, parola) {
  const esc = escapeRegExp(parola);
  const regex = new RegExp(`(^|[^a-zàèéìòù])(${esc})(?=$|[^a-zàèéìòù])`, "gi");
  return escapeHtml(verso).replace(regex, "$1<mark>$2</mark>");
}

function trovaVersi(testo, parola, max = 3) {
  const esc = escapeRegExp(parola);
  const regex = new RegExp(`(^|[^a-zàèéìòù])${esc}(?=$|[^a-zàèéìòù])`, "i");
  const trovati = [];
  let start = 0;

  while (start < testo.length && trovati.length < max) {
    let end = testo.indexOf("\n", start);
    if (end === -1) end = testo.length;
    const riga = testo.slice(start, end).trim();
    if (riga && regex.test(riga)) trovati.push(riga);
    start = end + 1;
  }
  return trovati;
}

async function fetchConTimeout(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// --- INDEXEDDB ARCHIVIO CANZONI ---
function apriIndexedDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("IndexedDB non supportato"));
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Errore IndexedDB"));
  });
}

async function leggiPackLocale() {
  const db = await apriIndexedDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function salvaPackLocale(pack) {
  const db = await apriIndexedDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put({
      key: IDB_KEY,
      version: pack.version,
      brani: pack.brani,
      indice: pack.indice,
      giocabili: pack.giocabili,
      salvatoIl: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function applicaPackInMemoria(pack) {
  brani = (pack.brani || []).map((b) => ({
    artist: b[0],
    title: b[1],
    lyrics: b[2],
    popolarita: b[3] || 0,
    ricerca: `${b[0]} ${b[1]}`.toLowerCase(),
  }));

  indiceParole = new Map(Object.entries(pack.indice || {}));
  paroleGiocabili = pack.giocabili || [];
  versioneArchivio = pack.version || null;
}

function aggiornaTestoStatoDb(suffisso) {
  const base = `${brani.length.toLocaleString("it-IT")} canzoni | ${paroleGiocabili.length.toLocaleString("it-IT")} parole giocabili`;
  elStatoDb.textContent = suffisso ? `${base} • ${suffisso}` : base;
}

async function scaricaPackOffline(versioneAttesa) {
  const query = versioneAttesa ? `?v=${encodeURIComponent(versioneAttesa)}` : `?t=${Date.now()}`;
  const resp = await fetchConTimeout(`/api/canzoni/offline-pack${query}`, { cache: "no-store" }, 60000);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const pack = await resp.json();

  if (!pack || !Array.isArray(pack.brani)) {
    throw new Error("Pacchetto non valido");
  }
  if (pack.brani.length === 0 && brani.length > 0) {
    return false; // Evita di sovrascrivere un archivio locale pieno con uno vuoto
  }

  applicaPackInMemoria(pack);
  try {
    await salvaPackLocale(pack);
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
  } catch {
    // Se il browser non permette il salvataggio persistente, resta comunque in RAM
  }
  return true;
}

async function inizializzaArchivioCanzoni() {
  let haLocale = false;
  try {
    const packLocale = await leggiPackLocale();
    if (packLocale && Array.isArray(packLocale.brani) && packLocale.brani.length > 0) {
      applicaPackInMemoria(packLocale);
      haLocale = true;
      aggiornaTestoStatoDb("pronto offline");
      estraiNuovaParola();
    }
  } catch {
    haLocale = false;
  }

  if (!haLocale) {
    elStatoDb.textContent = "Primo download archivio offline in corso...";
    try {
      await scaricaPackOffline(null);
      aggiornaTestoStatoDb("pronto offline");
      estraiNuovaParola();
    } catch {
      elStatoDb.textContent = "Connettiti una prima volta per scaricare le canzoni offline.";
    }
    return;
  }

  // Controllo silenzioso in background se il server ha nuovi brani
  try {
    const resp = await fetchConTimeout("/api/canzoni/offline-version", { cache: "no-store" }, 4000);
    if (!resp.ok) return;
    const info = await resp.json();
    if (info.version && info.version !== versioneArchivio && info.totaleBrani > 0) {
      aggiornaTestoStatoDb("aggiornamento copia offline...");
      await scaricaPackOffline(info.version);
      aggiornaTestoStatoDb("offline aggiornato");
      if (!parolaCorrente) estraiNuovaParola();
      else aggiornaConteggioParolaCorrente();
    }
  } catch {
    // Offline o server non raggiungibile: resta tutto silenziosamente utilizzabile
  }
}

// --- LOGICA GIOCO COMPLETAMENTE LOCALE ---
function aggiornaConteggioParolaCorrente() {
  if (!parolaCorrente) return;
  const ids = indiceParole.get(parolaCorrente) || [];
  elConteggio.textContent = `${ids.length} brani in archivio`;
}

function aggiornaVistaParola(parola) {
  parolaCorrente = parola;
  elParola.textContent = parola ? parola.toUpperCase() : "---";
  aggiornaConteggioParolaCorrente();
  statoRisultatiCorrente = null;
  renderRisultati();
  elInputVerifica.value = "";
  elInputVerifica.focus();
}

function estraiNuovaParola() {
  if (paroleGiocabili.length === 0) return;
  const scelta = paroleGiocabili[Math.floor(Math.random() * paroleGiocabili.length)];
  elMsgImposta.classList.add("hidden");
  aggiornaVistaParola(scelta);
}

function ordinaListaBrani(lista) {
  const copia = [...lista];
  if (criterioOrdine === "titolo") {
    copia.sort((a, b) => {
      const cmp = a.title.localeCompare(b.title, "it", { sensitivity: "base" });
      return cmp !== 0 ? cmp : a.artist.localeCompare(b.artist, "it", { sensitivity: "base" });
    });
  } else {
    copia.sort((a, b) => {
      const diff = (b.popolarita || 0) - (a.popolarita || 0);
      return diff !== 0 ? diff : a.title.localeCompare(b.title, "it", { sensitivity: "base" });
    });
  }
  return copia;
}

function renderRisultati() {
  elRisultati.scrollTop = 0;

  if (!statoRisultatiCorrente) {
    elRisultatiToolbar.classList.add("hidden");
    elRisultati.innerHTML = "";
    return;
  }

  const { tipo, items, query } = statoRisultatiCorrente;

  if (tipo === "non_trovata") {
    elRisultatiToolbar.classList.add("hidden");
    elRisultati.innerHTML = `
      <div class="box-esito esito-info">
        <strong>[?]</strong> Nessuna canzone trovata in archivio per "<strong>${escapeHtml(query)}</strong>".
      </div>
    `;
    return;
  }

  const ordinati = ordinaListaBrani(items);
  elRisultatiToolbar.classList.remove("hidden");

  if (tipo === "soluzioni") {
    elRisultatiCount.textContent = `${ordinati.length} soluzioni trovate`;
    elRisultati.innerHTML = ordinati
      .map((b) => {
        const versoHtml = b.verso
          ? `<div class="verso">→ "${evidenziaParola(b.verso, parolaCorrente)}"</div>`
          : "";
        return `
          <div class="box-esito esito-valido">
            <div class="titolo-brano">${escapeHtml(b.title)} — <span style="font-weight:400;color:#cbd5e1">${escapeHtml(b.artist)}</span></div>
            ${versoHtml}
          </div>
        `;
      })
      .join("");
    return;
  }

  if (tipo === "valide") {
    elRisultatiCount.textContent = `${ordinati.length} brani validi per "${escapeHtml(query)}"`;
    elRisultati.innerHTML = ordinati
      .map((b) => {
        const versiHtml = b.versi
          .map((v) => `<div class="verso">→ "${evidenziaParola(v, parolaCorrente)}"</div>`)
          .join("");
        return `
          <div class="box-esito esito-valido">
            <div class="titolo-brano">[VALIDE] ${escapeHtml(b.title)} — <span style="font-weight:400;color:#cbd5e1">${escapeHtml(b.artist)}</span></div>
            ${versiHtml}
          </div>
        `;
      })
      .join("");
    return;
  }

  if (tipo === "no") {
    elRisultatiCount.textContent = `${ordinati.length} brani trovati (nessuno valido)`;
    elRisultati.innerHTML = `
      <div class="box-esito esito-no">
        <div class="titolo-brano">
          [NO] Ho trovato ${ordinati.length} brani per "${escapeHtml(query)}", ma NESSUNO contiene "${parolaCorrente.toUpperCase()}":
        </div>
        <ul class="lista-scartati">
          ${ordinati.map((b) => `<li>${escapeHtml(b.title)} — ${escapeHtml(b.artist)}</li>`).join("")}
        </ul>
      </div>
    `;
  }
}

function mostraSoluzioni() {
  if (!parolaCorrente) return;
  const ids = indiceParole.get(parolaCorrente) || [];
  const soluzioni = ids.map((idx) => {
    const b = brani[idx];
    const versi = trovaVersi(b.lyrics, parolaCorrente, 1);
    return {
      artist: b.artist,
      title: b.title,
      verso: versi[0] || "",
      popolarita: b.popolarita,
    };
  });

  statoRisultatiCorrente = { tipo: "soluzioni", items: soluzioni, query: "" };
  renderRisultati();
}

function verificaCanzone(query) {
  const pulita = query.trim();
  if (!pulita || !parolaCorrente) return;

  const termini = pulita.toLowerCase().split(/\s+/);
  const candidati = [];
  for (let idx = 0; idx < brani.length; idx++) {
    if (termini.every((t) => brani[idx].ricerca.includes(t))) {
      candidati.push(idx);
    }
  }

  if (candidati.length === 0) {
    statoRisultatiCorrente = { tipo: "non_trovata", items: [], query: pulita };
    renderRisultati();
    return;
  }

  const idsValidi = new Set(indiceParole.get(parolaCorrente) || []);
  const validiTrovati = candidati.filter((idx) => idsValidi.has(idx));

  if (validiTrovati.length > 0) {
    const valide = validiTrovati.map((idx) => {
      const b = brani[idx];
      return {
        artist: b.artist,
        title: b.title,
        versi: trovaVersi(b.lyrics, parolaCorrente, 3),
        popolarita: b.popolarita,
      };
    });
    statoRisultatiCorrente = { tipo: "valide", items: valide, query: pulita };
  } else {
    const scartate = candidati.map((idx) => ({
      artist: brani[idx].artist,
      title: brani[idx].title,
      popolarita: brani[idx].popolarita,
    }));
    statoRisultatiCorrente = { tipo: "no", items: scartate, query: pulita };
  }

  renderRisultati();
}

// --- AGGIORNAMENTO DATABASE SERVER (SOLO ONLINE) ---
async function sincronizzaDatabaseServer() {
  const btn = document.getElementById("btn-ricarica");
  btn.disabled = true;
  elStatoDb.textContent = "Sincronizzazione testi_italiani.jsonl nel server...";
  try {
    const resp = await fetchConTimeout("/api/canzoni/sincronizza", { method: "POST" }, 60000);
    const dati = await resp.json();
    if (!resp.ok) throw new Error(dati.error || "Errore server");
    await scaricaPackOffline(null);
    if (!parolaCorrente) estraiNuovaParola();
    else aggiornaConteggioParolaCorrente();
    aggiornaTestoStatoDb(`+${dati.nuoviInseriti} nuovi • offline aggiornato`);
  } catch {
    aggiornaTestoStatoDb("offline: aggiorna DB solo con rete");
  } finally {
    btn.disabled = false;
  }
}

// --- PUNTI E GIOCATORI LOCALI CON SYNC SILENZIOSO ---
function caricaGiocatoriDaLocalStorage() {
  try {
    const raw = localStorage.getItem(LS_GIOCATORI_KEY);
    if (!raw) return false;
    const dati = JSON.parse(raw);
    if (dati && Array.isArray(dati.giocatori)) {
      statoGiocatori = {
        giocatori: dati.giocatori,
        eliminati: Array.isArray(dati.eliminati) ? dati.eliminati : [],
        dirty: Boolean(dati.dirty),
        lastSync: Number(dati.lastSync) || 0,
      };
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function salvaGiocatoriSuLocalStorage() {
  try {
    localStorage.setItem(LS_GIOCATORI_KEY, JSON.stringify(statoGiocatori));
  } catch {
    // ignore
  }
}

function aggiornaEtichettaSync() {
  if (!elStatoSyncPunti) return;
  if (statoGiocatori.dirty) {
    elStatoSyncPunti.textContent = "salvati sul telefono";
  } else if (statoGiocatori.lastSync > 0) {
    elStatoSyncPunti.textContent = "sincronizzati";
  } else {
    elStatoSyncPunti.textContent = "";
  }
}

function segnaModificaLocale() {
  syncRevision++;
  statoGiocatori.dirty = true;
  salvaGiocatoriSuLocalStorage();
  renderGiocatori();
  aggiornaEtichettaSync();

  clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(() => {
    sincronizzaGiocatoriSilenziosa();
  }, 1500);
}

function renderGiocatori() {
  const attivi = statoGiocatori.giocatori.filter((g) => g.attivo);
  const salvati = statoGiocatori.giocatori
    .filter((g) => !g.attivo)
    .sort((a, b) => {
      const diff = (b.utilizzi || 1) - (a.utilizzi || 1);
      return diff !== 0 ? diff : a.nome.localeCompare(b.nome, "it", { sensitivity: "base" });
    })
    .slice(0, 40);

  if (attivi.length === 0) {
    elListaGiocatori.innerHTML = `<p class="giocatore-vuoto">Nessun giocatore in partita. Aggiungine uno qui sotto.</p>`;
  } else {
    elListaGiocatori.innerHTML = attivi
      .map(
        (g) => `
        <div class="riga-giocatore" data-nome="${escapeHtml(g.nome)}">
          <div class="giocatore-info">
            <span class="giocatore-nome">${escapeHtml(g.nome)}</span>
          </div>
          <div class="giocatore-azioni">
            <span class="giocatore-punti">${g.punti}</span>
            <button type="button" class="btn-punti btn-plus" data-action="plus" title="Aggiungi 1 punto">+</button>
            <button type="button" class="btn-punti btn-minus" data-action="minus" title="Togli 1 punto">-</button>
            <button type="button" class="btn-punti btn-elimina-giocatore" data-action="rimuovi" title="Togli dalla partita">Elimina</button>
          </div>
        </div>
      `
      )
      .join("");
  }

  if (salvati.length === 0) {
    elBoxSalvati.classList.add("hidden");
    elListaSalvati.innerHTML = "";
  } else {
    elBoxSalvati.classList.remove("hidden");
    elListaSalvati.innerHTML = salvati
      .map(
        (s) => `
        <div class="chip-salvato">
          <button type="button" class="chip-aggiungi" data-nome="${escapeHtml(s.nome)}">+ ${escapeHtml(s.nome)}</button>
          <button type="button" class="chip-cancella" data-nome="${escapeHtml(s.nome)}" title="Elimina dal database">✕</button>
        </div>
      `
      )
      .join("");
  }
}

function trovaGiocatore(nome) {
  const key = nome.trim().toLowerCase();
  return statoGiocatori.giocatori.find((g) => g.nome.toLowerCase() === key) || null;
}

function aggiungiGiocatore(nome) {
  const pulito = nome.trim().slice(0, 100);
  if (!pulito) return;

  const key = pulito.toLowerCase();
  statoGiocatori.eliminati = statoGiocatori.eliminati.filter((n) => n.toLowerCase() !== key);

  const esistente = trovaGiocatore(pulito);
  if (esistente) {
    if (!esistente.attivo) esistente.punti = 0;
    esistente.attivo = true;
    esistente.utilizzi = (esistente.utilizzi || 1) + 1;
  } else {
    statoGiocatori.giocatori.push({
      nome: pulito,
      punti: 0,
      attivo: true,
      utilizzi: 1,
    });
  }

  elInputGiocatore.value = "";
  elSuggerimentiGiocatori.classList.add("hidden");
  segnaModificaLocale();
}

function aggiornaPuntiGiocatore(nome, delta) {
  const g = trovaGiocatore(nome);
  if (!g) return;
  g.punti = (parseInt(g.punti, 10) || 0) + delta;
  segnaModificaLocale();
}

function rimuoviGiocatoreDaPartita(nome) {
  const g = trovaGiocatore(nome);
  if (!g) return;
  g.attivo = false;
  g.punti = 0;
  segnaModificaLocale();
}

function eliminaGiocatoreDefinitivamente(nome) {
  const key = nome.trim().toLowerCase();
  const esistente = trovaGiocatore(nome);
  if (!esistente) return;
  statoGiocatori.giocatori = statoGiocatori.giocatori.filter((g) => g.nome.toLowerCase() !== key);
  if (!statoGiocatori.eliminati.some((n) => n.toLowerCase() === key)) {
    statoGiocatori.eliminati.push(esistente.nome);
  }
  segnaModificaLocale();
}

function azzeraPuntiAttivi() {
  let cambiato = false;
  for (const g of statoGiocatori.giocatori) {
    if (g.attivo && g.punti !== 0) {
      g.punti = 0;
      cambiato = true;
    }
  }
  if (cambiato) segnaModificaLocale();
}

async function caricaGiocatoriDalServerSePulito() {
  if (statoGiocatori.dirty) {
    sincronizzaGiocatoriSilenziosa();
    return;
  }
  try {
    const resp = await fetchConTimeout("/api/canzoni/giocatori", { cache: "no-store" }, 4000);
    if (!resp.ok || statoGiocatori.dirty) return;
    const dati = await resp.json();

    const lista = [];
    for (const a of dati.attivi || []) {
      const prec = trovaGiocatore(a.nome);
      lista.push({
        nome: a.nome,
        punti: parseInt(a.punti, 10) || 0,
        attivo: true,
        utilizzi: prec ? prec.utilizzi || 1 : 1,
      });
    }
    for (const s of dati.salvati || []) {
      lista.push({
        nome: s.nome,
        punti: 0,
        attivo: false,
        utilizzi: Math.max(1, parseInt(s.utilizzi, 10) || 1),
      });
    }

    statoGiocatori.giocatori = lista;
    statoGiocatori.lastSync = Date.now();
    salvaGiocatoriSuLocalStorage();
    renderGiocatori();
    aggiornaEtichettaSync();
  } catch {
    // Offline o server irraggiungibile: resta silenziosamente su localStorage
  }
}

async function sincronizzaGiocatoriSilenziosa() {
  if (syncInCorso || !statoGiocatori.dirty) return;
  if (typeof navigator.onLine === "boolean" && !navigator.onLine) return;

  syncInCorso = true;
  const revisioneInviata = syncRevision;
  const payload = {
    giocatori: statoGiocatori.giocatori.map((g) => ({
      nome: g.nome,
      punti: g.punti,
      attivo: g.attivo,
      utilizzi: g.utilizzi || 1,
    })),
    eliminati: [...statoGiocatori.eliminati],
  };

  try {
    const resp = await fetchConTimeout(
      "/api/canzoni/giocatori/sync",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      5000
    );

    if (resp.ok && syncRevision === revisioneInviata) {
      statoGiocatori.dirty = false;
      statoGiocatori.eliminati = [];
      statoGiocatori.lastSync = Date.now();
      salvaGiocatoriSuLocalStorage();
      aggiornaEtichettaSync();
    }
  } catch {
    // Nessun errore mostrato: riproverà al prossimo intervallo o al ritorno online
  } finally {
    syncInCorso = false;
  }
}

// --- EVENTI UI ---
document.querySelectorAll(".btn-sort").forEach((btn) => {
  btn.addEventListener("click", () => {
    criterioOrdine = btn.dataset.sort;
    document.querySelectorAll(".btn-sort").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    renderRisultati();
  });
});

document.getElementById("btn-nuova").addEventListener("click", estraiNuovaParola);
document.getElementById("btn-soluzioni").addEventListener("click", mostraSoluzioni);
document.getElementById("btn-ricarica").addEventListener("click", sincronizzaDatabaseServer);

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
    elFormImposta.classList.add("hidden");
    elMsgImposta.classList.add("hidden");
    aggiornaVistaParola(nuova);
  } else {
    elMsgImposta.textContent = `La parola "${nuova}" non compare in nessuna canzone dell'archivio.`;
    elMsgImposta.classList.remove("hidden");
  }
});

document.getElementById("form-verifica").addEventListener("submit", (e) => {
  e.preventDefault();
  verificaCanzone(elInputVerifica.value);
});

document.getElementById("input-file-jsonl").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  elStatoDb.textContent = `Caricamento di ${file.name} nel server...`;
  try {
    const testo = await file.text();
    const resp = await fetchConTimeout(
      "/api/canzoni/upload-testo",
      {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: testo,
      },
      120000
    );
    const dati = await resp.json();
    if (!resp.ok) throw new Error(dati.error || "Errore upload");
    await scaricaPackOffline(null);
    if (!parolaCorrente) estraiNuovaParola();
    else aggiornaConteggioParolaCorrente();
    aggiornaTestoStatoDb(`+${dati.nuoviInseriti} nuovi • offline aggiornato`);
  } catch {
    aggiornaTestoStatoDb("upload non riuscito (serve connessione)");
  } finally {
    e.target.value = "";
  }
});

elListaGiocatori.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const riga = btn.closest(".riga-giocatore");
  const nome = riga?.dataset.nome;
  if (!nome) return;

  const action = btn.dataset.action;
  if (action === "plus") aggiornaPuntiGiocatore(nome, 1);
  if (action === "minus") aggiornaPuntiGiocatore(nome, -1);
  if (action === "rimuovi") rimuoviGiocatoreDaPartita(nome);
});

elListaSalvati.addEventListener("click", (e) => {
  const btnAggiungi = e.target.closest(".chip-aggiungi");
  if (btnAggiungi) {
    aggiungiGiocatore(btnAggiungi.dataset.nome || "");
    return;
  }
  const btnCancella = e.target.closest(".chip-cancella");
  if (btnCancella) {
    eliminaGiocatoreDefinitivamente(btnCancella.dataset.nome || "");
  }
});

elFormGiocatore.addEventListener("submit", (e) => {
  e.preventDefault();
  aggiungiGiocatore(elInputGiocatore.value);
});

document.getElementById("btn-azzera-punti").addEventListener("click", azzeraPuntiAttivi);

// Autocompletamento istantaneo offline sui nomi salvati localmente
elInputGiocatore.addEventListener("input", () => {
  const q = elInputGiocatore.value.trim().toLowerCase();
  if (!q) {
    elSuggerimentiGiocatori.classList.add("hidden");
    elSuggerimentiGiocatori.innerHTML = "";
    return;
  }

  const lista = statoGiocatori.giocatori
    .filter((g) => g.nome.toLowerCase().includes(q))
    .sort((a, b) => {
      const aPref = a.nome.toLowerCase().startsWith(q) ? 0 : 1;
      const bPref = b.nome.toLowerCase().startsWith(q) ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      const diff = (b.utilizzi || 1) - (a.utilizzi || 1);
      return diff !== 0 ? diff : a.nome.localeCompare(b.nome, "it", { sensitivity: "base" });
    })
    .slice(0, 8);

  if (!lista.length) {
    elSuggerimentiGiocatori.classList.add("hidden");
    return;
  }

  elSuggerimentiGiocatori.innerHTML = lista
    .map(
      (item) => `
      <button type="button" class="suggerimento-item" data-nome="${escapeHtml(item.nome)}">
        <span>${escapeHtml(item.nome)}</span>
        <span class="suggerimento-tag">${item.attivo ? "già in partita" : "salvato"}</span>
      </button>
    `
    )
    .join("");
  elSuggerimentiGiocatori.classList.remove("hidden");
});

elSuggerimentiGiocatori.addEventListener("click", (e) => {
  const item = e.target.closest(".suggerimento-item");
  if (!item) return;
  aggiungiGiocatore(item.dataset.nome || "");
});

document.addEventListener("click", (e) => {
  if (!e.target.closest(".autocomplete-wrap")) {
    elSuggerimentiGiocatori.classList.add("hidden");
  }
});

// Retry automatico silenzioso dei punti
setInterval(() => {
  sincronizzaGiocatoriSilenziosa();
}, SYNC_INTERVAL_MS);

window.addEventListener("online", () => {
  sincronizzaGiocatoriSilenziosa();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    sincronizzaGiocatoriSilenziosa();
  }
});

// Registrazione Service Worker limitata a /giochi/songs-text/
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
  });
}

// --- AVVIO IMMEDIATO ---
caricaGiocatoriDaLocalStorage();
renderGiocatori();
aggiornaEtichettaSync();
caricaGiocatoriDalServerSePulito();
inizializzaArchivioCanzoni();
