let parolaCorrente = "";

const elStatoDb = document.getElementById("stato-db");
const elParola = document.getElementById("parola-corrente");
const elConteggio = document.getElementById("conteggio-brani");
const elRisultati = document.getElementById("risultati");
const elFormImposta = document.getElementById("form-imposta");
const elInputImposta = document.getElementById("input-imposta-parola");
const elMsgImposta = document.getElementById("msg-imposta");
const elInputVerifica = document.getElementById("input-verifica");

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

function aggiornaVistaParola(parola, conteggioBrani) {
  parolaCorrente = parola;
  elParola.textContent = parola ? parola.toUpperCase() : "---";
  elConteggio.textContent = `${conteggioBrani} brani in archivio`;
  elRisultati.innerHTML = "";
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

  elRisultati.innerHTML = (dati.soluzioni || [])
    .map((b) => {
      const versoHtml = b.verso
        ? `<div class="verso">→ "${evidenziaParola(b.verso, parolaCorrente)}"</div>`
        : "";
      return `
        <div class="box-esito esito-valido">
          <div class="titolo-brano">${escapeHtml(b.artist)} - ${escapeHtml(b.title)}</div>
          ${versoHtml}
        </div>
      `;
    })
    .join("");
}

async function verificaCanzone(query) {
  const pulita = query.trim();
  if (!pulita || !parolaCorrente) return;

  const resp = await fetch(
    `/api/canzoni/verifica?parola=${encodeURIComponent(parolaCorrente)}&q=${encodeURIComponent(pulita)}`
  );
  const dati = await resp.json();

  if (dati.stato === "non_trovata") {
    elRisultati.innerHTML = `
      <div class="box-esito esito-info">
        <strong>[?]</strong> Nessuna canzone trovata in archivio per "<strong>${escapeHtml(pulita)}</strong>".
      </div>
    `;
    return;
  }

  if (dati.stato === "valide") {
    elRisultati.innerHTML = dati.valide
      .map((b) => {
        const versiHtml = b.versi
          .map((v) => `<div class="verso">→ "${evidenziaParola(v, parolaCorrente)}"</div>`)
          .join("");
        return `
          <div class="box-esito esito-valido">
            <div class="titolo-brano">[VALIDE] ${escapeHtml(b.artist)} - ${escapeHtml(b.title)}</div>
            ${versiHtml}
          </div>
        `;
      })
      .join("");
    return;
  }

  if (dati.stato === "no") {
    const lista = dati.scartate
      .map((b) => `<li>${escapeHtml(b.artist)} - ${escapeHtml(b.title)}</li>`)
      .join("");
    elRisultati.innerHTML = `
      <div class="box-esito esito-no">
        <div class="titolo-brano">
          [NO] Ho trovato ${dati.totaleCandidati} brani per "${escapeHtml(pulita)}", ma NESSUNO contiene "${parolaCorrente.toUpperCase()}":
        </div>
        <ul class="lista-scartati">${lista}</ul>
      </div>
    `;
  }
}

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

// Avvio immediato
estraiNuovaParola();