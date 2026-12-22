const express = require('express');
const mysql = require('mysql2');
const path = require('path');
const app = express();
const port = 3000;

const connection = mysql.createConnection({
  host: 'database',
  user: 'utente_sito',
  password: 'Patrizio.24',
  database: 'db_sito'
});

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.get('/giochi/songs-text/sw.js', (req, res) => {
  res.set('Content-Type', 'application/javascript; charset=utf-8');
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'giochi', 'songs-text', 'sw.js'));
});

app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// 1. GET: Restituisce la lista della spesa
app.get('/api/spesa', (req, res) => {
  connection.query('SELECT * FROM spesa ORDER BY priorita ASC, nome ASC', (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results);
  });
});

// 2. POST: Aggiunge alla lista della spesa E aggiorna lo storico dei cibi
app.post('/api/spesa/aggiungi', (req, res) => {
  let { nome, priorita, quantita } = req.body;
  if (priorita === "" || priorita === undefined) priorita = null;
  if (quantita === "" || quantita === undefined) quantita = null;

  const querySpesa = 'INSERT INTO spesa (nome, priorita, quantita) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE priorita=?, quantita=?';
  connection.query(querySpesa, [nome, priorita, quantita, priorita, quantita], (err) => {
    if (err) return res.status(500).json({ error: err.message });

    // Aggiorna lo storico aumentando di 1 il contatore se il nome esiste già
    const queryStorico = 'INSERT INTO storico_cibi (nome, utilizzi) VALUES (?, 1) ON DUPLICATE KEY UPDATE utilizzi = utilizzi + 1';
    connection.query(queryStorico, [nome], (errStorico) => {
      if (errStorico) console.error('Errore aggiornamento storico:', errStorico);
      res.json({ success: true });
    });
  });
});

// 3. GET: Cerca nei cibi storici ordinando per prefisso, frequenza d'uso e ordine alfabetico
app.get('/api/suggerimenti', (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json([]);

  const query = `
    SELECT nome, utilizzi 
    FROM storico_cibi 
    WHERE nome LIKE ? 
    ORDER BY 
      CASE WHEN nome LIKE ? THEN 0 ELSE 1 END ASC,
      utilizzi DESC,
      nome ASC
    LIMIT 10
  `;

  connection.query(query, [`%${q}%`, `${q}%`], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results);
  });
});

// 4. POST: Elimina un singolo elemento
app.post('/api/spesa/elimina-singolo', (req, res) => {
  const { nome } = req.body;
  connection.query('DELETE FROM spesa WHERE nome = ?', [nome], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

// 5. POST: Svuota la lista completa
app.post('/api/spesa/svuota-tutto', (req, res) => {
  connection.query('TRUNCATE TABLE spesa', (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});




const fs = require('fs');
const readline = require('readline');
const { Readable } = require('stream');
const zlib = require('zlib');
const { promisify } = require('util');

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const db = connection.promise();
const PERCORSO_JSONL = path.join(__dirname, 'giochi', 'songs-text', 'testi_italiani.jsonl');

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

let cacheBrani = [];
let cacheOfflineVersion = '0-0-0';
let cacheOfflinePackGzip = null;
let cacheOfflinePackPromise = null;
let cacheIndiceParole = new Map();
let cacheParoleGiocabili = [];

async function initTabellaCanzoni() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS canzoni (
      id INT AUTO_INCREMENT PRIMARY KEY,
      artist VARCHAR(255) NOT NULL,
      title VARCHAR(255) NOT NULL,
      lyrics MEDIUMTEXT NOT NULL,
      UNIQUE KEY uq_artist_title (artist(190), title(190))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

async function importaStreamJsonl(stream) {
  await initTabellaCanzoni();
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  let batch = [];
  let inseritiTotali = 0;

  for await (const riga of rl) {
    if (!riga.trim()) continue;
    try {
      const dato = JSON.parse(riga);
      if (!dato.artist || !dato.title || !dato.lyrics) continue;
      batch.push([dato.artist.trim(), dato.title.trim(), dato.lyrics]);

      if (batch.length >= 250) {
        const [res] = await db.query(
          'INSERT IGNORE INTO canzoni (artist, title, lyrics) VALUES ?',
          [batch]
        );
        inseritiTotali += res.affectedRows || 0;
        batch = [];
      }
    } catch {
      // Ignora eventuali righe non valide
    }
  }

  if (batch.length > 0) {
    const [res] = await db.query(
      'INSERT IGNORE INTO canzoni (artist, title, lyrics) VALUES ?',
      [batch]
    );
    inseritiTotali += res.affectedRows || 0;
  }

  return inseritiTotali;
}

async function sincronizzaJsonlSuMysql() {
  if (!fs.existsSync(PERCORSO_JSONL)) {
    throw new Error(
      `File non trovato in ${PERCORSO_JSONL}. Verifica che sia stato pushato su GitHub oppure usa "Carica .jsonl".`
    );
  }
  const stream = fs.createReadStream(PERCORSO_JSONL, { encoding: 'utf-8' });
  return await importaStreamJsonl(stream);
}


async function ricaricaIndiceInMemoria() {
  await initTabellaCanzoni();
  const [rows] = await db.query('SELECT id, artist, title, lyrics FROM canzoni ORDER BY id ASC');

  const conteggioArtisti = new Map();
  for (const row of rows) {
    const artKey = row.artist.trim().toLowerCase();
    conteggioArtisti.set(artKey, (conteggioArtisti.get(artKey) || 0) + 1);
  }

  const nuoviBrani = [];
  const nuovoIndice = new Map();
  let maxId = 0;

  for (const row of rows) {
    if (row.id > maxId) maxId = row.id;

    const idx = nuoviBrani.length;
    const testoPulito = row.lyrics.replace(/\[.*?\]/g, '');
    const righeTesto = testoPulito
      .split(/\r?\n/)
      .map((r) => r.trim())
      .filter(Boolean);

    const artKey = row.artist.trim().toLowerCase();
    const braniArtista = conteggioArtisti.get(artKey) || 1;
    const popolarita = braniArtista * 100000 - row.id;

    nuoviBrani.push({
      artist: row.artist,
      title: row.title,
      righe: righeTesto,
      ricerca: `${row.artist} ${row.title}`.toLowerCase(),
      popolarita,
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
    if (ids.size >= minOccorrenze && ids.size <= 1200 && !PAROLE_ESCLUSE_GIOCO.has(parola)) {
      giocabili.push(parola);
    }
  }

  cacheBrani = nuoviBrani;
  cacheIndiceParole = nuovoIndice;
  cacheParoleGiocabili = giocabili;
  cacheOfflineVersion = `${nuoviBrani.length}-${maxId}-${giocabili.length}`;
  cacheOfflinePackGzip = null;
  cacheOfflinePackPromise = null;
}

async function ottieniOfflinePackGzip() {
  if (cacheOfflinePackGzip) return cacheOfflinePackGzip;
  if (cacheOfflinePackPromise) return cacheOfflinePackPromise;

  const versioneInCostruzione = cacheOfflineVersion;
  cacheOfflinePackPromise = (async () => {
    const indiceObj = Object.create(null);
    for (const [parola, ids] of cacheIndiceParole.entries()) {
      indiceObj[parola] = Array.from(ids);
    }

    const pack = {
      version: versioneInCostruzione,
      brani: cacheBrani.map((b) => [b.artist, b.title, b.righe.join('\n'), b.popolarita]),
      indice: indiceObj,
      giocabili: cacheParoleGiocabili,
    };

    const jsonBuf = Buffer.from(JSON.stringify(pack), 'utf-8');
    const gzBuf = await gzipAsync(jsonBuf);

    if (versioneInCostruzione === cacheOfflineVersion) {
      cacheOfflinePackGzip = gzBuf;
    }
    return gzBuf;
  })();

  try {
    return await cacheOfflinePackPromise;
  } finally {
    cacheOfflinePackPromise = null;
  }
}


functionm trovaVersiConParolaServer(righe, parola) {
  const esc = parola.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(^|[^a-zàèéìòù])${esc}(?=$|[^a-zàèéìòù])`, 'i');
  return righe.filter((r) => regex.test(r));
}

// All'avvio del server carica da MySQL (e importa da testi_italiani.jsonl se la tabella è vuota)
(async () => {
  try {
    await ricaricaIndiceInMemoria();
    if (cacheBrani.length === 0 && fs.existsSync(PERCORSO_JSONL)) {
      await sincronizzaJsonlSuMysql();
      await ricaricaIndiceInMemoria();
    }
    console.log(`Archivio canzoni pronto: ${cacheBrani.length} brani indicizzati.`);
  } catch (err) {
    console.error('Errore inizializzazione canzoni:', err.message);
  }
})();

// API 1a: Sincronizza giochi/songs-text/testi_italiani.jsonl nel DB MySQL
app.post('/api/canzoni/sincronizza', async (req, res) => {
  try {
    const nuoviInseriti = await sincronizzaJsonlSuMysql();
    await ricaricaIndiceInMemoria();
    res.json({
      success: true,
      nuoviInseriti,
      totaleBrani: cacheBrani.length,
      totaleParoleGiocabili: cacheParoleGiocabili.length,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API 1b: Carica un file .jsonl direttamente dal browser dentro MySQL
app.post(
  '/api/canzoni/upload-testo',
  express.text({ type: 'text/plain', limit: '100mb' }),
  async (req, res) => {
    try {
      if (!req.body || typeof req.body !== 'string') {
        return res.status(400).json({ error: 'File vuoto o non valido.' });
      }
      const nuoviInseriti = await importaStreamJsonl(Readable.from([req.body]));
      await ricaricaIndiceInMemoria();
      res.json({
        success: true,
        nuoviInseriti,
        totaleBrani: cacheBrani.length,
        totaleParoleGiocabili: cacheParoleGiocabili.length,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

// API 2: Estrae una nuova parola casuale
app.get('/api/canzoni/nuova', (req, res) => {
  if (cacheParoleGiocabili.length === 0) {
    return res.json({
      parola: '',
      conteggioBrani: 0,
      totaleBrani: cacheBrani.length,
      totaleParoleGiocabili: 0,
    });
  }
  const parola = cacheParoleGiocabili[Math.floor(Math.random() * cacheParoleGiocabili.length)];
  const ids = cacheIndiceParole.get(parola) || new Set();
  res.json({
    parola,
    conteggioBrani: ids.size,
    totaleBrani: cacheBrani.length,
    totaleParoleGiocabili: cacheParoleGiocabili.length,
  });
});

// API 3: Imposta una parola specifica
app.post('/api/canzoni/imposta', (req, res) => {
  const parola = (req.body.parola || '').trim().toLowerCase();
  if (!parola || !cacheIndiceParole.has(parola)) {
    return res.json({
      ok: false,
      error: `La parola "${parola}" non compare in nessuna canzone dell'archivio.`,
    });
  }
  const ids = cacheIndiceParole.get(parola);
  res.json({
    ok: true,
    parola,
    conteggioBrani: ids.size,
  });
});

// API 4: Mostra TUTTE le soluzioni per la parola corrente
app.get('/api/canzoni/soluzioni', (req, res) => {
  const parola = (req.query.parola || '').trim().toLowerCase();
  const ids = Array.from(cacheIndiceParole.get(parola) || []);

  const soluzioni = ids
    .map((idx) => {
      const b = cacheBrani[idx];
      const versi = trovaVersiConParolaServer(b.righe, parola);
      return {
        artist: b.artist,
        title: b.title,
        verso: versi[0] || '',
        popolarita: b.popolarita,
      };
    })
    .sort((a, b) => b.popolarita - a.popolarita);

  res.json({ soluzioni });
});

// API 5: Verifica canzone o artista per la parola corrente (restituisce tutti i match)
app.get('/api/canzoni/verifica', (req, res) => {
  const parola = (req.query.parola || '').trim().toLowerCase();
  const q = (req.query.q || '').trim().toLowerCase();
  if (!parola || !q) return res.json({ stato: 'vuota' });

  const termini = q.split(/\s+/);
  const candidati = [];
  for (let idx = 0; idx < cacheBrani.length; idx++) {
    if (termini.every((t) => cacheBrani[idx].ricerca.includes(t))) {
      candidati.push(idx);
    }
  }

  if (candidati.length === 0) {
    return res.json({ stato: 'non_trovata' });
  }

  const idsValidi = cacheIndiceParole.get(parola) || new Set();
  const validiTrovati = candidati.filter((idx) => idsValidi.has(idx));

  if (validiTrovati.length > 0) {
    const valide = validiTrovati
      .map((idx) => {
        const b = cacheBrani[idx];
        return {
          artist: b.artist,
          title: b.title,
          versi: trovaVersiConParolaServer(b.righe, parola).slice(0, 3),
          popolarita: b.popolarita,
        };
      })
      .sort((a, b) => b.popolarita - a.popolarita);

    return res.json({ stato: 'valide', valide });
  }

  const scartate = candidati
    .map((idx) => ({
      artist: cacheBrani[idx].artist,
      title: cacheBrani[idx].title,
      popolarita: cacheBrani[idx].popolarita,
    }))
    .sort((a, b) => b.popolarita - a.popolarita);

  res.json({
    stato: 'no',
    totaleCandidati: candidati.length,
    scartate,
  });
});




// --- GESTIONE PUNTI E GIOCATORI CANZONI ---
async function initTabellaGiocatori() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS giocatori_canzoni (
      id INT AUTO_INCREMENT PRIMARY KEY,
      nome VARCHAR(100) NOT NULL UNIQUE,
      punti INT NOT NULL DEFAULT 0,
      attivo TINYINT(1) NOT NULL DEFAULT 1,
      utilizzi INT NOT NULL DEFAULT 1
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

initTabellaGiocatori().catch((err) =>
  console.error('Errore inizializzazione giocatori_canzoni:', err.message)
);

// Restituisce i giocatori nella partita attiva e quelli salvati in precedenza
app.get('/api/canzoni/giocatori', async (req, res) => {
  try {
    await initTabellaGiocatori();
    const [attivi] = await db.query(
      'SELECT id, nome, punti FROM giocatori_canzoni WHERE attivo = 1 ORDER BY id ASC'
    );
    const [salvati] = await db.query(
      'SELECT id, nome, utilizzi FROM giocatori_canzoni WHERE attivo = 0 ORDER BY utilizzi DESC, nome ASC LIMIT 40'
    );
    res.json({ attivi, salvati });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Autocompletamento mentre digiti un nome già presente nel DB
app.get('/api/canzoni/giocatori/suggerimenti', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json([]);

  try {
    const [rows] = await db.query(
      `SELECT id, nome, attivo, utilizzi
       FROM giocatori_canzoni
       WHERE nome LIKE ?
       ORDER BY CASE WHEN nome LIKE ? THEN 0 ELSE 1 END ASC, utilizzi DESC, nome ASC
       LIMIT 8`,
      [`%${q}%`, `${q}%`]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Aggiunge un nuovo giocatore o riattiva uno già salvato nel DB
app.post('/api/canzoni/giocatori/aggiungi', async (req, res) => {
  const nome = (req.body.nome || '').trim();
  if (!nome) return res.status(400).json({ error: 'Nome vuoto' });

  try {
    await initTabellaGiocatori();
    await db.query(
      `INSERT INTO giocatori_canzoni (nome, punti, attivo, utilizzi)
       VALUES (?, 0, 1, 1)
       ON DUPLICATE KEY UPDATE
         punti = IF(attivo = 0, 0, punti),
         attivo = 1,
         utilizzi = utilizzi + 1`,
      [nome]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Aggiorna i punti (+1 o -1)
app.post('/api/canzoni/giocatori/punti', async (req, res) => {
  const id = Number(req.body.id);
  const delta = Number(req.body.delta);
  if (!id || !Number.isFinite(delta)) {
    return res.status(400).json({ error: 'Parametri non validi' });
  }

  try {
    await db.query('UPDATE giocatori_canzoni SET punti = punti + ? WHERE id = ?', [delta, id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toglie il giocatore dalla partita corrente (il nome resta salvato nel DB)
app.post('/api/canzoni/giocatori/rimuovi', async (req, res) => {
  const id = Number(req.body.id);
  if (!id) return res.status(400).json({ error: 'ID non valido' });

  try {
    await db.query('UPDATE giocatori_canzoni SET attivo = 0, punti = 0 WHERE id = ?', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Elimina definitivamente un nome salvato dal database
app.post('/api/canzoni/giocatori/elimina-db', async (req, res) => {
  const id = Number(req.body.id);
  if (!id) return res.status(400).json({ error: 'ID non valido' });

  try {
    await db.query('DELETE FROM giocatori_canzoni WHERE id = ?', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Azzera i punti di tutti i giocatori attivi
app.post('/api/canzoni/giocatori/azzera', async (req, res) => {
  try {
    await db.query('UPDATE giocatori_canzoni SET punti = 0 WHERE attivo = 1');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});




// Controllo leggero della versione dell'archivio offline
app.get('/api/canzoni/offline-version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    version: cacheOfflineVersion,
    totaleBrani: cacheBrani.length,
    totaleParoleGiocabili: cacheParoleGiocabili.length,
  });
});

// Scarica il pacchetto completo già indicizzato e compresso gzip
app.get('/api/canzoni/offline-pack', async (req, res) => {
  try {
    const gzBuf = await ottieniOfflinePackGzip();
    res.set('Cache-Control', 'no-store');
    res.set('Vary', 'Accept-Encoding');

    const accettaGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    if (accettaGzip) {
      res.set('Content-Type', 'application/json; charset=utf-8');
      res.set('Content-Encoding', 'gzip');
      return res.send(gzBuf);
    }

    const rawBuf = await gunzipAsync(gzBuf);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.send(rawBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Riceve lo stato dei punti salvato sul telefono e lo aggiorna su MySQL
app.post('/api/canzoni/giocatori/sync', async (req, res) => {
  try {
    await initTabellaGiocatori();
    const giocatori = Array.isArray(req.body.giocatori) ? req.body.giocatori : [];
    const eliminati = Array.isArray(req.body.eliminati) ? req.body.eliminati : [];

    const nomiEliminati = eliminati
      .map((n) => String(n || '').trim().slice(0, 100))
      .filter(Boolean);

    if (nomiEliminati.length > 0) {
      await db.query('DELETE FROM giocatori_canzoni WHERE nome IN (?)', [nomiEliminati]);
    }

    const righe = [];
    for (const g of giocatori) {
      const nome = String(g?.nome || '').trim().slice(0, 100);
      if (!nome) continue;
      const punti = parseInt(g.punti, 10) || 0;
      const attivo = g.attivo ? 1 : 0;
      const utilizzi = Math.max(1, parseInt(g.utilizzi, 10) || 1);
      righe.push([nome, punti, attivo, utilizzi]);
    }

    if (righe.length > 0) {
      await db.query(
        `INSERT INTO giocatori_canzoni (nome, punti, attivo, utilizzi)
         VALUES ?
         ON DUPLICATE KEY UPDATE
           punti = VALUES(punti),
           attivo = VALUES(attivo),
           utilizzi = GREATEST(utilizzi, VALUES(utilizzi))`,
        [righe]
      );
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});




app.listen(port, () => {
  console.log(`Server API Spesa attivo sulla porta ${port}`);
});