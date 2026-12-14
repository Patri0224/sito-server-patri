let parolaCorrente = "";
let criterioOrdine = "popolarita"; // "popolarita" | "titolo"
let statoRisultatiCorrente = null;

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

// Elementi segnapunti
const elListaGiocatori = document.getElementById("lista-giocatori");
const elFormGiocatore = document.getElementById("form-giocatore");
const elInputGiocatore = document.getElementById("input-giocatore");
const elSuggerimentiGiocatori = document.getElementById("suggerimenti-giocatori");
const elBoxSalvati = document.getElementById("box-salvati");
const elListaSalvati = document.getElementById("lista-salvati");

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

function evidenziaParola(verso, parola) {
  const esc = escapeRegExp(parola);
  const regex = new RegExp(`(^|[^a-zàèéìòù])(${esc})(?=$|[^a-zàèéìòù])`, "gi");
  return escapeHtml(verso).replace(regex, "$1<mark>$2</mark>");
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
    elRisultatiCount.textContent = `${ordinati.length} brani validi per "${query}"`;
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

function aggiornaVistaParola(parola, conteggioBrani) {
  parolaCorrente = parola;
  elParola.textContent = parola ? parola.toUpperCase() : "---";
  elConteggio.textContent = `${conteggioBrani} brani in archivio`;
  statoRisultatiCorrente = null;
  renderRisultati();
  elInputVerifica.value = "";
  elInputVerifica.focus();
}

async function estraiNuovaParola() {
  try {
    const resp = await fetch("/api/canzoni/nuova");
    const dati = await resp.json();
    elStatoDb.textContent = `${dati.totaleBrani.toLocaleString("it-IT")} canzoni nel DB | ${dati.totaleParoleGiocabili.toLocaleString("it-IT")} parole giocabili`;
    elMsgImposta.classList.add("hidden");
    aggiornaVistaParola(dati.parola, dati.conteggioBrani);
  } catch (err) {
    elStatoDb.textContent = `Errore di connessione al server (${err.message})`;
  }
}

async function sincronizzaDatabase() {
  const btn = document.getElementById("btn-ricarica");
  btn.disabled = true;
  elStatoDb.textContent = "Sincronizzazione testi_italiani.jsonl nel database...";
  try {
    const resp = await fetch("/api/canzoni/sincronizza", { method: "POST" });
    const dati = await resp.json();
    if (!resp.ok) throw new Error(dati.error || "Errore server");
    await estraiNuovaParola();
    elStatoDb.textContent += ` (+${dati.nuoviInseriti} nuovi brani aggiunti)`;
  } catch (err) {
    elStatoDb.textContent = `Errore sincronizzazione: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
}

async function mostraSoluzioni() {
  if (!parolaCorrente) return;
  const resp = await fetch(`/api/canzoni/soluzioni?parola=${encodeURIComponent(parolaCorrente)}`);
  const dati = await resp.json();

  statoRisultatiCorrente = {
    tipo: "soluzioni",
    items: dati.soluzioni || [],
    query: "",
  };
  renderRisultati();
}

async function verificaCanzone(query) {
  const pulita = query.trim();
  if (!pulita || !parolaCorrente) return;

  const resp = await fetch(
    `/api/canzoni/verifica?parola=${encodeURIComponent(parolaCorrente)}&q=${encodeURIComponent(pulita)}`
  );
  const dati = await resp.json();

  if (dati.stato === "non_trovata") {
    statoRisultatiCorrente = { tipo: "non_trovata", items: [], query: pulita };
  } else if (dati.stato === "valide") {
    statoRisultatiCorrente = { tipo: "valide", items: dati.valide || [], query: pulita };
  } else if (dati.stato === "no") {
    statoRisultatiCorrente = { tipo: "no", items: dati.scartate || [], query: pulita };
  }
  renderRisultati();
}

// --- FUNZIONI SEGNAPUNTI E GIOCATORI ---
async function caricaGiocatori() {
  try {
    const resp = await fetch("/api/canzoni/giocatori");
    const dati = await resp.json();
    renderGiocatori(dati.attivi || [], dati.salvati || []);
  } catch (err) {
    console.error("Errore caricamento giocatori:", err);
  }
}

function renderGiocatori(attivi, salvati) {
  if (attivi.length === 0) {
    elListaGiocatori.innerHTML = `<p class="giocatore-vuoto">Nessun giocatore in partita. Aggiungine uno qui sotto.</p>`;
  } else {
    elListaGiocatori.innerHTML = attivi
      .map(
        (g) => `
        <div class="riga-giocatore" data-id="${g.id}">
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
          <button type="button" class="chip-cancella" data-id="${s.id}" title="Elimina dal database">✕</button>
        </div>
      `
      )
      .join("");
  }
}

async function aggiungiGiocatore(nome) {
  const pulito = nome.trim();
  if (!pulito) return;

  await fetch("/api/canzoni/giocatori/aggiungi", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nome: pulito }),
  });

  elInputGiocatore.value = "";
  elSuggerimentiGiocatori.classList.add("hidden");
  await caricaGiocatori();
}

async function aggiornaPuntiGiocatore(id, delta) {
  await fetch("/api/canzoni/giocatori/punti", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, delta }),
  });
  await caricaGiocatori();
}

async function rimuoviGiocatoreDaPartita(id) {
  await fetch("/api/canzoni/giocatori/rimuovi", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  await caricaGiocatori();
}

async function eliminaGiocatoreDalDb(id) {
  await fetch("/api/canzoni/giocatori/elimina-db", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  await caricaGiocatori();
}

// Eventi ordinamento risultati
document.querySelectorAll(".btn-sort").forEach((btn) => {
  btn.addEventListener("click", () => {
    criterioOrdine = btn.dataset.sort;
    document.querySelectorAll(".btn-sort").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    renderRisultati();
  });
});

// Eventi pulsanti principali
document.getElementById("btn-nuova").addEventListener("click", estraiNuovaParola);
document.getElementById("btn-soluzioni").addEventListener("click", mostraSoluzioni);
document.getElementById("btn-ricarica").addEventListener("click", sincronizzaDatabase);

document.getElementById("btn-toggle-imposta").addEventListener("click", () => {
  elFormImposta.classList.toggle("hidden");
  elMsgImposta.classList.add("hidden");
  if (!elFormImposta.classList.contains("hidden")) {
    elInputImposta.value = "";
    elInputImposta.focus();
  }
});

elFormImposta.addEventListener("submit", async (e) => {
  e.preventDefault();
  const nuova = elInputImposta.value.trim().toLowerCase();
  if (!nuova) return;

  const resp = await fetch("/api/canzoni/imposta", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parola: nuova }),
  });
  const dati = await resp.json();

  if (dati.ok) {
    elFormImposta.classList.add("hidden");
    elMsgImposta.classList.add("hidden");
    aggiornaVistaParola(dati.parola, dati.conteggioBrani);
  } else {
    elMsgImposta.textContent = dati.error;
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
  elStatoDb.textContent = `Caricamento di ${file.name} nel database MySQL...`;
  try {
    const testo = await file.text();
    const resp = await fetch("/api/canzoni/upload-testo", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: testo,
    });
    const dati = await resp.json();
    if (!resp.ok) throw new Error(dati.error || "Errore upload");
    await estraiNuovaParola();
    elStatoDb.textContent += ` (+${dati.nuoviInseriti} nuovi brani inseriti)`;
  } catch (err) {
    elStatoDb.textContent = `Errore upload: ${err.message}`;
  } finally {
    e.target.value = "";
  }
});

// Eventi segnapunti
elListaGiocatori.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const riga = btn.closest(".riga-giocatore");
  const id = Number(riga?.dataset.id);
  if (!id) return;

  const action = btn.dataset.action;
  if (action === "plus") aggiornaPuntiGiocatore(id, 1);
  if (action === "minus") aggiornaPuntiGiocatore(id, -1);
  if (action === "rimuovi") rimuoviGiocatoreDaPartita(id);
});

elListaSalvati.addEventListener("click", (e) => {
  const btnAggiungi = e.target.closest(".chip-aggiungi");
  if (btnAggiungi) {
    aggiungiGiocatore(btnAggiungi.dataset.nome || "");
    return;
  }
  const btnCancella = e.target.closest(".chip-cancella");
  if (btnCancella) {
    const id = Number(btnCancella.dataset.id);
    if (id) eliminaGiocatoreDalDb(id);
  }
});

elFormGiocatore.addEventListener("submit", (e) => {
  e.preventDefault();
  aggiungiGiocatore(elInputGiocatore.value);
});

document.getElementById("btn-azzera-punti").addEventListener("click", async () => {
  await fetch("/api/canzoni/giocatori/azzera", { method: "POST" });
  await caricaGiocatori();
});

elInputGiocatore.addEventListener("input", async () => {
  const q = elInputGiocatore.value.trim();
  if (!q) {
    elSuggerimentiGiocatori.classList.add("hidden");
    elSuggerimentiGiocatori.innerHTML = "";
    return;
  }

  try {
    const resp = await fetch(`/api/canzoni/giocatori/suggerimenti?q=${encodeURIComponent(q)}`);
    const lista = await resp.json();
    if (!lista.length) {
      elSuggerimentiGiocatori.classList.add("hidden");
      return;
    }

    elSuggerimentiGiocatori.innerHTML = lista
      .map(
        (item) => `
        <button type="button" class="suggerimento-item" data-nome="${escapeHtml(item.nome)}">
          <span>${escapeHtml(item.nome)}</span>
          <span class="suggerimento-tag">${item.attivo ? "già in partita" : "nel database"}</span>
        </button>
      `
      )
      .join("");
    elSuggerimentiGiocatori.classList.remove("hidden");
  } catch {
    elSuggerimentiGiocatori.classList.add("hidden");
  }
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

// Avvio immediato
estraiNuovaParola();
caricaGiocatori();