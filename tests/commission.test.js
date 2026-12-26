'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const bcrypt = require('bcryptjs');

const {
  pseudonymizeGuid,
  eventCommissionMode,
  verifyPilotIdentity,
  computeWarningSummary,
  filterCasesForViewer,
  FileCommissionStore
} = require('../tools/commission/store');

const GDSPGlobalRating = require('../assets/global-rating');

const ROOT = path.resolve(__dirname, '..');

const STEAM_ALICE = '76561198011111111';
const STEAM_BOB   = '76561198022222222';
const STEAM_CAROL = '76561198033333333';

const ID_ALICE = pseudonymizeGuid(STEAM_ALICE);
const ID_BOB   = pseudonymizeGuid(STEAM_BOB);
const ID_CAROL = pseudonymizeGuid(STEAM_CAROL);

function sampleEvents() {
  return [
    {
      slug: 'champ-lola-2026',
      name: 'Championnat Lola T290',
      kind: 'championship',
      points_config: { pointsScale: [25, 18, 15, 12, 10], globalCoef: 1 },
      data: {
        sessions: [
          {
            date: '2026-10-07T20:30:00Z',
            track: 'spa_1966',
            type: 'QUALIFY',
            results: [
              { id: ID_ALICE, name: 'Alice Martin', team: 'Team A', laps: 5, best: 120000, time: 600000 },
              { id: ID_BOB, name: 'Bob Dupont', team: 'Team B', laps: 5, best: 120500, time: 602000 },
              { id: ID_CAROL, name: 'Carol Petit', team: 'Team C', laps: 5, best: 121000, time: 605000 }
            ]
          },
          {
            date: '2026-10-07T21:00:00Z',
            track: 'spa_1966',
            type: 'RACE',
            results: [
              { id: ID_ALICE, name: 'Alice Martin', team: 'Team A', grid: 1, laps: 12, best: 120100, time: 1450000 },
              { id: ID_BOB, name: 'Bob Dupont', team: 'Team B', grid: 2, laps: 12, best: 120400, time: 1453000 },
              { id: ID_CAROL, name: 'Carol Petit', team: 'Team C', grid: 3, laps: 12, best: 120900, time: 1460000 }
            ]
          },
          {
            date: '2026-10-21T21:00:00Z',
            track: 'monza_1966',
            type: 'RACE',
            results: [
              { id: ID_ALICE, name: 'Alice Martin', team: 'Team A', grid: 1, laps: 15, best: 95000, time: 1430000 },
              { id: ID_BOB, name: 'Bob Dupont', team: 'Team B', grid: 2, laps: 15, best: 95200, time: 1432000 }
            ]
          }
        ],
        penMap: {
          [`0:1:${ID_BOB}`]: { timeAdd: 0, dq: false, warning: true, note: 'Tassage léger M1' },
          [`1:0:${ID_BOB}`]: { timeAdd: 5, dq: false, warning: true, note: 'Freinage tardif M2' }
        }
      }
    },
    {
      slug: 'cup-alfa-2026',
      name: 'Cup Alfa GTA',
      kind: 'cup',
      points_config: { pointsScale: [25, 18, 15], globalCoef: 0.75 },
      data: {
        sessions: [
          {
            date: '2026-11-04T21:00:00Z',
            track: 'brands_hatch',
            type: 'RACE',
            results: [
              { id: ID_BOB, name: 'Bob Dupont', team: 'Team B', grid: 1, laps: 10, best: 88000, time: 890000 },
              { id: ID_CAROL, name: 'Carol Petit', team: 'Team C', grid: 2, laps: 10, best: 88400, time: 895000 }
            ]
          }
        ],
        penMap: {
          [`0:0:${ID_BOB}`]: { timeAdd: 0, dq: false, warning: true, note: 'Rentrée en piste imprudente' }
        }
      }
    },
    {
      slug: 'open-vintage-2026',
      name: 'Open Vintage Automne',
      kind: 'open',
      points_config: { pointsScale: [25, 18, 15], globalCoef: 0.5 },
      data: {
        sessions: [
          {
            date: '2026-11-08T21:00:00Z',
            track: 'imola',
            type: 'RACE',
            results: [
              { id: ID_BOB, name: 'Bob Dupont', team: 'Team B', grid: 1, laps: 10, best: 99000, time: 999000 }
            ]
          }
        ],
        penMap: {
          [`0:0:${ID_BOB}`]: { timeAdd: 0, dq: false, warning: true, note: 'Ne doit pas compter en Commission' }
        }
      }
    },
    {
      slug: 'fiesta-fun-2026',
      name: 'Fiesta Fun GDSP',
      kind: 'fiesta',
      points_config: { pointsScale: [25, 18], globalCoef: 0 },
      data: { sessions: [], penMap: {} }
    },
    {
      slug: 'archive-saison-2025',
      name: 'Saison Archivée 2025',
      kind: 'archive',
      points_config: { pointsScale: [25, 18, 15], globalCoef: 1 },
      data: {
        sessions: [
          {
            date: '2025-06-10T21:00:00Z',
            track: 'le_mans_1967',
            type: 'RACE',
            results: [
              { id: ID_ALICE, name: 'Alice Martin', team: 'Team A', grid: 1, laps: 12, best: 210000, time: 2550000 },
              { id: ID_BOB, name: 'Bob Dupont', team: 'Team B', grid: 2, laps: 12, best: 210500, time: 2560000 }
            ]
          }
        ],
        penMap: {
          [`0:0:${ID_ALICE}`]: { timeAdd: 15, dq: false, warning: false, note: 'Dépassement sous drapeau jaune' }
        }
      }
    }
  ];
}

test('Commission : vérification cryptographique Nom + SteamID64 contre les identifiants pseudonymisés GDSP', () => {
  const evs = sampleEvents();

  // Identité exacte (insensible à la casse et aux accents)
  const ok = verifyPilotIdentity({ name: '  alice martin ', steamId: STEAM_ALICE }, evs);
  assert.equal(ok.ok, true);
  assert.equal(ok.pilot.driverId, ID_ALICE);
  assert.equal(ok.pilot.name, 'Alice Martin');

  // Mauvais SteamID64 pour Alice (celui de Bob)
  const wrongSteam = verifyPilotIdentity({ name: 'Alice Martin', steamId: STEAM_BOB }, evs);
  assert.equal(wrongSteam.ok, false);
  assert.match(wrongSteam.error, /ne correspond pas/i);

  // Format SteamID64 invalide
  const invalidFormat = verifyPilotIdentity({ name: 'Alice Martin', steamId: '12345' }, evs);
  assert.equal(invalidFormat.ok, false);
  assert.match(invalidFormat.error, /SteamID64 invalide/i);

  // SteamID64 inconnu de tous les résultats
  const unknownSteam = verifyPilotIdentity({ name: 'Inconnu', steamId: '76561198999999999' }, evs);
  assert.equal(unknownSteam.ok, false);
  assert.match(unknownSteam.error, /Aucun pilote/i);
});

test('Commission : compteurs d’avertissements Championnat & Global (Opens et Fiestas exclus, archives exposant leurs décisions)', () => {
  const evs = sampleEvents();
  assert.equal(eventCommissionMode({ kind: 'open' }), 'none');
  assert.equal(eventCommissionMode({ kind: 'fiesta' }), 'none');
  assert.equal(eventCommissionMode({ kind: 'trackday' }), 'none');
  assert.equal(eventCommissionMode({ kind: 'championship', data: { eventInfo: { noCommission: true } } }), 'none');
  assert.equal(eventCommissionMode({ kind: 'archive' }), 'archive');
  assert.equal(eventCommissionMode({ kind: 'championship' }), 'active');

  // Bob a 2 avertissements sur champ-lola-2026 et 1 sur cup-alfa-2026 => 3 au Global.
  // L'Open (open-vintage-2026) et la Fiesta sont exclus de la Commission.
  const s1 = computeWarningSummary(evs, { championshipWarningThreshold: 3, globalWarningThreshold: 3 }, []);
  assert.equal(s1.byEvent['open-vintage-2026'], undefined);
  assert.equal(s1.byEvent['fiesta-fun-2026'], undefined);

  const bobChamp1 = s1.byEvent['champ-lola-2026'].drivers.find(d => d.driverId === ID_BOB);
  assert.equal(bobChamp1.warnings, 2);
  assert.equal(bobChamp1.alertReached, false);

  const bobGlobal1 = s1.global.drivers.find(d => d.driverId === ID_BOB);
  assert.equal(bobGlobal1.warnings, 3);
  assert.equal(bobGlobal1.eventsCount, 2);
  assert.equal(bobGlobal1.alertReached, true);
  assert.equal(s1.global.alertsCount, 1);

  // L'événement archivé expose bien ses décisions historiques dans legacyDecisionsByEvent
  assert.equal(s1.legacyDecisionsByEvent['archive-saison-2025'].length, 1);
  assert.equal(s1.legacyDecisionsByEvent['archive-saison-2025'][0].timeAdd, 15);
  assert.match(s1.legacyDecisionsByEvent['archive-saison-2025'][0].note, /drapeau jaune/);

  // Abaissement du seuil Championnat à 2 => alerte Championnat déclenchée aussi
  const s2 = computeWarningSummary(evs, { championshipWarningThreshold: 2, globalWarningThreshold: 5 }, []);
  assert.equal(s2.byEvent['champ-lola-2026'].drivers.find(d => d.driverId === ID_BOB).alertReached, true);
  assert.equal(s2.global.drivers.find(d => d.driverId === ID_BOB).alertReached, false);
});

test('Commission : confidentialité des réclamations en attente (`public_decisions_private_pending`)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-com-store-'));
  const filePath = path.join(dir, 'commission.json');
  const store = await new FileCommissionStore(filePath).init();

  const cPending = await store.createCase({
    status: 'pending',
    origin: 'pilot_protest',
    eventSlug: 'champ-lola-2026',
    complainantId: ID_ALICE,
    complainantName: 'Alice Martin',
    respondentId: ID_BOB,
    respondentName: 'Bob Dupont',
    description: 'Contact au tour 3 virage 1.'
  });
  const cDecided = await store.createCase({
    status: 'decided',
    origin: 'pilot_protest',
    eventSlug: 'champ-lola-2026',
    complainantId: ID_CAROL,
    complainantName: 'Carol Petit',
    respondentId: ID_BOB,
    respondentName: 'Bob Dupont',
    description: 'Freinage tardif au tour 7.',
    decision: { verdictType: 'sanction', warning: true, reason: 'Responsabilité retenue' }
  });

  const all = await store.listCases();
  assert.equal(all.length, 2);

  // Public : ne voit que le dossier jugé, jamais la réclamation en attente
  const pubView = filterCasesForViewer(all, { role: 'public' });
  assert.deepEqual(pubView.map(c => c.id), [cDecided.id]);

  // Carol (pilote tiers non impliqué dans cPending) : ne voit pas cPending
  const carolView = filterCasesForViewer(all, { role: 'pilot', driverId: ID_CAROL });
  assert.deepEqual(carolView.map(c => c.id), [cDecided.id]);

  // Alice (plaignante) et Bob (mis en cause) : voient cPending + cDecided
  const aliceView = filterCasesForViewer(all, { role: 'pilot', driverId: ID_ALICE });
  assert.equal(aliceView.length, 2);
  const bobView = filterCasesForViewer(all, { role: 'pilot', driverId: ID_BOB });
  assert.equal(bobView.length, 2);

  // Commissaire : voit l’intégralité des dossiers
  const stewardView = filterCasesForViewer(all, { role: 'steward', user: 'commissaire' });
  assert.equal(stewardView.length, 2);
  assert.ok(stewardView.some(c => c.id === cPending.id));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('Serveur HTTP Commission : connexions Pilote & Commissaire, réclamation privée, droit de réponse, jugement synchronisé avec penMap & Global, et sauvegarde complète', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-com-http-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const commissionFile = path.join(dir, 'commission-store.json');
  // Les sessions de test sont passées : délais coupés au départ, puis réactivés plus bas.
  fs.writeFileSync(commissionFile, JSON.stringify({
    settings: { championshipWarningThreshold: 3, globalWarningThreshold: 5, protestDeadlineHours: 0, responseDeadlineHours: 0 },
    nextCaseNumber: 1,
    cases: []
  }), 'utf8');
  const excFile = path.join(dir, 'exclusions.json');
  fs.writeFileSync(excFile, JSON.stringify({ ids: {} }), 'utf8');

  // État mutable en mémoire du mock backend des événements pour vérifier la synchronisation directe penMap
  const backendState = new Map(sampleEvents().map(ev => [ev.slug, JSON.parse(JSON.stringify(ev))]));

  const steamChecks = [];
  const mockBackend = http.createServer((req, res) => {
    // Faux point OpenID Steam : vérifie la demande check_authentication.
    if (req.method === 'POST' && req.url === '/openid/login') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        steamChecks.push(body);
        const ok = body.get('openid.mode') === 'check_authentication' && body.get('openid.sig') === 'good-signature';
        res.setHeader('Content-Type', 'text/plain');
        res.end('ns:http://specs.openid.net/auth/2.0\nis_valid:' + (ok ? 'true' : 'false') + '\n');
      });
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === '/api/events') {
      const list = [...backendState.values()].map(e => ({
        slug: e.slug,
        name: e.name,
        kind: e.kind,
        points_config: e.points_config,
        updated_at: '2026-11-20T12:00:00Z'
      }));
      return res.end(JSON.stringify({ events: list }));
    }
    const mGet = req.url.match(/^\/api\/events\/([^/]+)$/);
    if (req.method === 'GET' && mGet) {
      const ev = backendState.get(decodeURIComponent(mGet[1]));
      if (!ev) { res.statusCode = 404; return res.end(JSON.stringify({ error: 'not found' })); }
      return res.end(JSON.stringify(ev));
    }
    const mPost = req.url.match(/^\/api\/events\/([^/]+)\/data$/);
    if (req.method === 'POST' && mPost) {
      const slug = decodeURIComponent(mPost[1]);
      const ev = backendState.get(slug);
      if (!ev) { res.statusCode = 404; return res.end(JSON.stringify({ error: 'not found' })); }
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        ev.data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        res.end(JSON.stringify({ updatedAt: new Date().toISOString() }));
      });
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'unknown' }));
  });
  mockBackend.listen(0, '127.0.0.1');
  await once(mockBackend, 'listening');
  t.after(() => mockBackend.close());

  const sock = net.createServer();
  sock.listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port;
  await new Promise(r => sock.close(r));

  const stewardHash = await bcrypt.hash('steward-secret-pass', 4);
  const adminHash = await bcrypt.hash('admin-secret-pass', 4);
  const jwtSecret = 'commission-integration-jwt-secret-0123456789abcdef';

  const child = spawn(process.execPath, ['app.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      LIVE_TIMING_ENABLED: 'false',
      EVENTS_SOURCE: 'backend',
      BACKEND_URL: `http://127.0.0.1:${mockBackend.address().port}`,
      DATABASE_URL: '',
      EVENTS_DATABASE_URL: '',
      COMMISSION_DATABASE_URL: '',
      COMMISSION_STORE_FILE: commissionFile,
      COMMISSION_PILOT_LEGACY_LOGIN: '1',
      COMMISSION_STEAM_OPENID_URL: `http://127.0.0.1:${mockBackend.address().port}/openid/login`,
      GLOBAL_EXCLUSIONS_FILE: excFile,
      ADMIN_USERNAME: 'adminchef',
      ADMIN_PASSWORD: adminHash,
      STEWARD_USERNAME: 'juge1',
      STEWARD_PASSWORD: stewardHash,
      JWT_SECRET: jwtSecret
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => child.kill('SIGKILL'));

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', d => {
      if (String(d).includes('démarré')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('arrêt prématuré ' + code)); });
  });

  const base = `http://127.0.0.1:${port}`;

  // 1. La page /commission est servie publiquement et le fichier brut /data/commission-store.json est protégé (404)
  const pageRes = await fetch(`${base}/commission`);
  assert.equal(pageRes.status, 200);
  assert.match(await pageRes.text(), /Commission de Course/);
  const redirRes = await fetch(`${base}/commission.html?event=champ-lola-2026`, { redirect: 'manual' });
  assert.equal(redirRes.status, 301);
  assert.equal(redirRes.headers.get('location'), '/commission?event=champ-lola-2026');

  // 2 bis. Connexion Pilote par Steam OpenID (parcours complet avec un faux Steam)
  const steamEndpoint = `http://127.0.0.1:${mockBackend.address().port}/openid/login`;
  const steamStart = await fetch(`${base}/api/commission/pilot/steam`, { redirect: 'manual' });
  assert.equal(steamStart.status, 302);
  const steamRedirect = new URL(steamStart.headers.get('location'));
  assert.equal(steamRedirect.origin + steamRedirect.pathname, steamEndpoint);
  assert.equal(steamRedirect.searchParams.get('openid.mode'), 'checkid_setup');
  const returnTo = steamRedirect.searchParams.get('openid.return_to');
  assert.ok(returnTo.startsWith(`${base}/api/commission/pilot/steam/return?state=`));
  const stateCookie = steamStart.headers.get('set-cookie').split(';')[0];
  assert.match(stateCookie, /^gdsp_dev_steam_state=/);
  const steamAnswer = (steamId, sig) => {
    const q = new URLSearchParams({
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.op_endpoint': steamEndpoint,
      'openid.claimed_id': 'https://steamcommunity.com/openid/id/' + steamId,
      'openid.identity': 'https://steamcommunity.com/openid/id/' + steamId,
      'openid.return_to': returnTo,
      'openid.response_nonce': '2026-12-26T12:00:00Zabc',
      'openid.assoc_handle': '1234567890',
      'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
      'openid.sig': sig
    });
    return returnTo + '&' + q.toString();
  };
  // Signature refusée par Steam -> pas de session
  let steamBack = await fetch(steamAnswer(STEAM_ALICE, 'bad-signature'), { redirect: 'manual', headers: { Cookie: stateCookie } });
  assert.equal(steamBack.status, 303);
  assert.equal(steamBack.headers.get('location'), '/commission?pilot=invalid');
  assert.doesNotMatch(String(steamBack.headers.get('set-cookie') || ''), /gdsp_dev_pilot=[^;]/);
  // Sans le cookie d'état (lien rejoué ou forgé) -> expiré, sans appel à Steam
  const checksBefore = steamChecks.length;
  steamBack = await fetch(steamAnswer(STEAM_ALICE, 'good-signature'), { redirect: 'manual' });
  assert.equal(steamBack.headers.get('location'), '/commission?pilot=expired');
  assert.equal(steamChecks.length, checksBefore);
  // Parcours valide -> session Pilote d'Alice, sans saisir de nom
  steamBack = await fetch(steamAnswer(STEAM_ALICE, 'good-signature'), { redirect: 'manual', headers: { Cookie: stateCookie } });
  assert.equal(steamBack.headers.get('location'), '/commission?pilot=ok');
  const steamPilotCookie = steamBack.headers.get('set-cookie').split(',').map(c => c.trim()).find(c => c.startsWith('gdsp_dev_pilot=')).split(';')[0];
  const steamSession = await (await fetch(`${base}/api/commission/session`, { headers: { Cookie: steamPilotCookie } })).json();
  assert.equal(steamSession.pilot.authenticated, true);
  assert.equal(steamSession.pilot.driverId, ID_ALICE);
  assert.equal(steamChecks.at(-1).get('openid.mode'), 'check_authentication');
  // Compte Steam inconnu des résultats -> refus explicite
  const start2 = await fetch(`${base}/api/commission/pilot/steam`, { redirect: 'manual' });
  const state2 = start2.headers.get('set-cookie').split(';')[0];
  const returnTo2 = new URL(start2.headers.get('location')).searchParams.get('openid.return_to');
  const unknownUrl = steamAnswer('76561198999999999', 'good-signature').replace(returnTo, returnTo2).replace(encodeURIComponent(returnTo), encodeURIComponent(returnTo2));
  steamBack = await fetch(unknownUrl, { redirect: 'manual', headers: { Cookie: state2 } });
  assert.equal(steamBack.headers.get('location'), '/commission?pilot=unknown');

  // 2. Connexion Pilote Alice (Nom + SteamID64)
  const badPilotLogin = await fetch(`${base}/api/commission/pilot/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Alice Martin', steamId: STEAM_BOB })
  });
  assert.equal(badPilotLogin.status, 401);

  const aliceLogin = await fetch(`${base}/api/commission/pilot/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Alice Martin', steamId: STEAM_ALICE })
  });
  assert.equal(aliceLogin.status, 200);
  const aliceCookie = aliceLogin.headers.get('set-cookie').split(';')[0];
  const aliceJson = await aliceLogin.json();
  assert.equal(aliceJson.pilot.driverId, ID_ALICE);
  // Le jeton Pilote est signé par une clé propre au rôle : ni JWT_SECRET ni
  // ADMIN_PASSWORD bruts ne le vérifient (pas d'attaque hors ligne du mot de passe).
  const pilotJwt = decodeURIComponent(aliceCookie.slice(aliceCookie.indexOf('=') + 1));
  const jsonwebtoken = require('jsonwebtoken');
  assert.throws(() => jsonwebtoken.verify(pilotJwt, jwtSecret, { algorithms: ['HS256'] }));
  assert.throws(() => jsonwebtoken.verify(pilotJwt, adminHash, { algorithms: ['HS256'] }));

  // 3. Alice dépose une réclamation contre Bob sur Manche 1 Course 1 (roundIndex=0, sessionIndex=1)
  // Sans CSRF -> 403
  const noCsrfProtest = await fetch(`${base}/api/commission/cases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
    body: JSON.stringify({
      eventSlug: 'champ-lola-2026',
      roundIndex: 0,
      sessionIndex: 1,
      respondentId: ID_BOB,
      description: 'Bob me percute à l’épingle La Source au tour 2.'
    })
  });
  assert.equal(noCsrfProtest.status, 403);

  // Dépôt sur un Open ou une Fiesta -> refusé (400, pas de Commission sur ces événements)
  const openProtest = await fetch(`${base}/api/commission/cases`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: aliceCookie,
      'X-GDSP-Commission-CSRF': aliceJson.csrfToken
    },
    body: JSON.stringify({
      eventSlug: 'open-vintage-2026',
      roundIndex: 0,
      sessionIndex: 0,
      respondentId: ID_BOB,
      description: 'Tentative de réclamation sur un Open sans Commission.'
    })
  });
  assert.equal(openProtest.status, 400);

  // Dépôt par un pilote sur un événement archivé / clôturé -> refusé (400)
  const archiveProtest = await fetch(`${base}/api/commission/cases`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: aliceCookie,
      'X-GDSP-Commission-CSRF': aliceJson.csrfToken
    },
    body: JSON.stringify({
      eventSlug: 'archive-saison-2025',
      roundIndex: 0,
      sessionIndex: 0,
      respondentId: ID_BOB,
      description: 'Tentative de réclamation sur un événement clôturé.'
    })
  });
  assert.equal(archiveProtest.status, 400);

  const createRes = await fetch(`${base}/api/commission/cases`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: aliceCookie,
      'X-GDSP-Commission-CSRF': aliceJson.csrfToken
    },
    body: JSON.stringify({
      eventSlug: 'champ-lola-2026',
      roundIndex: 0,
      sessionIndex: 1,
      respondentId: ID_BOB,
      lapOrTime: 'Tour 2 · La Source',
      evidenceUrl: 'https://youtu.be/demo123',
      description: 'Bob me percute à l’épingle La Source au tour 2 et repart sans attendre.'
    })
  });
  assert.equal(createRes.status, 201);
  const createdCase = (await createRes.json()).case;
  assert.equal(createdCase.caseNumber, 1);
  assert.equal(createdCase.status, 'pending');

  // Le store JSON sur disque n'est jamais exposé publiquement
  assert.equal((await fetch(`${base}/data/commission-store.json`)).status, 404);

  // 4. Visiteur non connecté : overview ne renvoie PAS la réclamation en attente,
  // exclut les Opens/Fiestas du catalogue, et expose les décisions d'archive
  const publicOv = await (await fetch(`${base}/api/commission/overview`)).json();
  assert.equal(publicOv.viewer.role, 'public');
  assert.equal(publicOv.cases.length, 0);
  assert.equal(publicOv.stats.pendingTotal, 1);
  assert.equal(publicOv.catalog.some(e => e.slug === 'open-vintage-2026'), false);
  assert.equal(publicOv.catalog.some(e => e.slug === 'fiesta-fun-2026'), false);
  const archCat = publicOv.catalog.find(e => e.slug === 'archive-saison-2025');
  assert.ok(archCat);
  assert.equal(archCat.commissionMode, 'archive');
  assert.equal(publicOv.legacyDecisionsByEvent['archive-saison-2025'].length, 1);

  // 5. Carol (autre pilote non impliqué) : ne voit PAS la réclamation entre Alice et Bob
  const carolLogin = await fetch(`${base}/api/commission/pilot/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Carol Petit', steamId: STEAM_CAROL })
  });
  const carolCookie = carolLogin.headers.get('set-cookie').split(';')[0];
  const carolOv = await (await fetch(`${base}/api/commission/overview`, { headers: { Cookie: carolCookie } })).json();
  assert.equal(carolOv.cases.length, 0);

  // 6. Bob (pilote visé) se connecte, voit le dossier et dépose sa réponse en défense
  const bobLogin = await fetch(`${base}/api/commission/pilot/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bob Dupont', steamId: STEAM_BOB })
  });
  const bobCookie = bobLogin.headers.get('set-cookie').split(';')[0];
  const bobJson = await bobLogin.json();
  const bobOv = await (await fetch(`${base}/api/commission/overview`, { headers: { Cookie: bobCookie } })).json();
  assert.equal(bobOv.cases.length, 1);

  const respNoteRes = await fetch(`${base}/api/commission/cases/${createdCase.id}/response`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: bobCookie,
      'X-GDSP-Commission-CSRF': bobJson.csrfToken
    },
    body: JSON.stringify({ respondentNote: 'Blocage de roues involontaire sur piste froide, désolé.' })
  });
  assert.equal(respNoteRes.status, 200);

  // 7. Connexion Commissaire dédiée (`juge1`) : ajuste les seuils et rend le verdict
  const stewardLogin = await fetch(`${base}/api/commission/steward/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'juge1', password: 'steward-secret-pass' })
  });
  assert.equal(stewardLogin.status, 200);
  const stewardCookie = stewardLogin.headers.get('set-cookie').split(';')[0];
  const stewardJson = await stewardLogin.json();

  // Réglage seuils : Championnat = 2, Global = 3
  const setRes = await fetch(`${base}/api/commission/settings`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Cookie: stewardCookie,
      'X-GDSP-Commission-CSRF': stewardJson.csrfToken
    },
    body: JSON.stringify({ championshipWarningThreshold: 2, globalWarningThreshold: 3 })
  });
  assert.equal(setRes.status, 200);
  const setJson = await setRes.json();
  assert.equal(setJson.settings.protestDeadlineHours, 0, 'délais inchangés quand ils ne sont pas envoyés');

  // Délai de réclamation : 48 h après la dernière session de la manche (7 octobre 2026) -> dépassé
  const badDeadline = await fetch(`${base}/api/commission/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: stewardCookie, 'X-GDSP-Commission-CSRF': stewardJson.csrfToken },
    body: JSON.stringify({ championshipWarningThreshold: 2, globalWarningThreshold: 3, protestDeadlineHours: 9999 })
  });
  assert.equal(badDeadline.status, 400);
  const deadlineRes = await fetch(`${base}/api/commission/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: stewardCookie, 'X-GDSP-Commission-CSRF': stewardJson.csrfToken },
    body: JSON.stringify({ championshipWarningThreshold: 2, globalWarningThreshold: 3, protestDeadlineHours: 48, responseDeadlineHours: 72 })
  });
  assert.equal(deadlineRes.status, 200);
  assert.equal((await deadlineRes.json()).settings.responseDeadlineHours, 72);
  const lateProtest = await fetch(`${base}/api/commission/cases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: aliceCookie, 'X-GDSP-Commission-CSRF': aliceJson.csrfToken },
    body: JSON.stringify({
      eventSlug: 'champ-lola-2026', roundIndex: 0, sessionIndex: 1, respondentId: ID_BOB,
      description: 'Réclamation déposée bien après la fin du délai.'
    })
  });
  assert.equal(lateProtest.status, 400);
  const lateJson = await lateProtest.json();
  assert.match(lateJson.error, /Délai de réclamation dépassé/);
  assert.equal(lateJson.protestDeadline, '2026-10-09T21:00:00.000Z');
  const deadlineOv = await (await fetch(`${base}/api/commission/overview`, { headers: { Cookie: aliceCookie } })).json();
  const lolaCat = deadlineOv.catalog.find(e => e.slug === 'champ-lola-2026');
  assert.equal(lolaCat.rounds[0].protestDeadline, '2026-10-09T21:00:00.000Z');
  assert.equal(deadlineOv.settings.protestDeadlineHours, 48);
  const aliceCase = deadlineOv.cases.find(c => c.id === createdCase.id);
  assert.equal(aliceCase.responseDeadline, new Date(Date.parse(aliceCase.createdAt) + 72 * 3600 * 1000).toISOString());

  // Jugement du dossier #1 : +10s en course, -3 pts au championnat, avertissement=true, propreté major (-20) sans atténuation
  const judgeRes = await fetch(`${base}/api/commission/cases/${createdCase.id}/judge`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: stewardCookie,
      'X-GDSP-Commission-CSRF': stewardJson.csrfToken
    },
    body: JSON.stringify({
      verdictType: 'sanction',
      sanctionedDriverId: ID_BOB,
      warning: true,
      timeAdd: 10,
      pointsDelta: -3,
      dq: false,
      conductSeverity: 'major',
      conductReturned: false,
      conductIntentional: false,
      reason: 'Freinage tardif à La Source avec perte de positions pour Alice.'
    })
  });
  assert.equal(judgeRes.status, 200);
  const judgeJson = await judgeRes.json();
  assert.equal(judgeJson.syncedStandings, true);
  // Bob atteint le seuil Championnat (>=2) et Global (>=3) -> alerte visuelle remontée immédiatement
  assert.equal(judgeJson.warningStatus.championship.alertReached, true);
  assert.equal(judgeJson.warningStatus.global.alertReached, true);

  // 8. Vérifier la synchronisation directe dans `penMap` de l'événement (classement Championnat + score Propreté Global)
  const syncedEv = backendState.get('champ-lola-2026');
  const sessionPen = syncedEv.data.penMap[`0:1:${ID_BOB}`];
  assert.equal(sessionPen.timeAdd, 10);
  assert.equal(sessionPen.warning, true);
  assert.match(sessionPen.note, /\[Dossier #1\]/);

  // Vérifier la compatibilité directe avec GDSPGlobalRating.conduct() utilisé par le classement Global
  const conductEval = GDSPGlobalRating.conduct(sessionPen);
  assert.equal(conductEval.reviewed, true);
  assert.equal(conductEval.pending, false);
  assert.equal(conductEval.score, 80); // 100 - 20 (major)

  const champPen = syncedEv.data.penMap[`champ:${ID_BOB}:case-1`];
  assert.equal(champPen.pointsDelta, -3);

  // 9. La décision clôturée est désormais visible publiquement par tous les visiteurs
  const publicAfter = await (await fetch(`${base}/api/commission/overview`)).json();
  assert.equal(publicAfter.cases.length, 1);
  assert.equal(publicAfter.cases[0].status, 'decided');
  assert.equal(publicAfter.cases[0].decision.timeAdd, 10);

  // 10. La sauvegarde complète /api/admin/full-backup inclut les dossiers et réglages de la Commission
  const adminTokenRes = await fetch(`${base}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'adminchef', password: 'admin-secret-pass' })
  });
  // Note: EVENTS_SOURCE=backend mais authorizeLocalMods accepte un JWT signé localement
  const { signAdminToken } = require('../tools/events/api');
  const bearer = signAdminToken('adminchef', { JWT_SECRET: jwtSecret });
  void adminTokenRes;
  const backupRes = await fetch(`${base}/api/admin/full-backup`, {
    headers: { Authorization: `Bearer ${bearer}` }
  });
  assert.equal(backupRes.status, 200);
  const archive = await backupRes.json();
  assert.ok(archive.commission);
  assert.equal(archive.commission.settings.championshipWarningThreshold, 2);
  assert.equal(archive.commission.cases.length, 1);

  // 11. Ouverture d'enquête d'office par le commissaire + suppression nettoyant aussi penMap
  const inquiryRes = await fetch(`${base}/api/commission/cases`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: stewardCookie,
      'X-GDSP-Commission-CSRF': stewardJson.csrfToken
    },
    body: JSON.stringify({
      origin: 'steward_inquiry',
      eventSlug: 'champ-lola-2026',
      respondentId: ID_CAROL,
      description: 'Ouverture d’office suite au seuil ou absence non prévenue.'
    })
  });
  assert.equal(inquiryRes.status, 201);
  const inquiryCase = (await inquiryRes.json()).case;
  assert.equal(inquiryCase.origin, 'steward_inquiry');

  const judgeInqRes = await fetch(`${base}/api/commission/cases/${inquiryCase.id}/judge`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: stewardCookie,
      'X-GDSP-Commission-CSRF': stewardJson.csrfToken
    },
    body: JSON.stringify({
      verdictType: 'sanction',
      sanctionedDriverId: ID_CAROL,
      pointsDelta: -5,
      reason: 'Sanction manuelle décidée par la Commission (−5 pts au championnat).'
    })
  });
  assert.equal(judgeInqRes.status, 200);
  assert.equal(backendState.get('champ-lola-2026').data.penMap[`champ:${ID_CAROL}:case-2`].pointsDelta, -5);

  const delRes = await fetch(`${base}/api/commission/cases/${inquiryCase.id}`, {
    method: 'DELETE',
    headers: {
      Cookie: stewardCookie,
      'X-GDSP-Commission-CSRF': stewardJson.csrfToken
    }
  });
  assert.equal(delRes.status, 200);
  assert.equal(backendState.get('champ-lola-2026').data.penMap[`champ:${ID_CAROL}:case-2`], undefined);
});

test('PgCommissionStore : requêtes SQL paramétrées pour settings et cases', async () => {
  const { PgCommissionStore } = require('../tools/commission/store');
  const calls = [];
  let settingsRow = {
    championship_warning_threshold: 3,
    global_warning_threshold: 5,
    updated_at: new Date('2026-11-20T10:00:00Z'),
    updated_by: 'system'
  };
  const caseRows = [];
  const fakePool = {
    async query(sql, params = []) {
      calls.push({ sql: sql.trim(), params });
      if (/^CREATE SCHEMA/.test(sql.trim())) return { rows: [], rowCount: 0 };
      if (/FROM commission\.settings/.test(sql)) return { rows: [settingsRow] };
      if (/INSERT INTO commission\.settings/.test(sql)) {
        settingsRow = {
          championship_warning_threshold: params[0],
          global_warning_threshold: params[1],
          updated_at: new Date('2026-11-20T11:00:00Z'),
          updated_by: params[2]
        };
        return { rows: [settingsRow] };
      }
      if (/INSERT INTO commission\.cases/.test(sql)) {
        const row = {
          id: params[0],
          case_number: caseRows.length + 1,
          created_at: new Date('2026-11-20T11:05:00Z'),
          updated_at: new Date('2026-11-20T11:05:00Z'),
          status: params[1],
          origin: params[2],
          event_slug: params[3],
          event_name: params[4],
          round_index: params[5],
          session_index: params[6],
          session_label: params[7],
          lap_or_time: params[8],
          complainant_id: params[9],
          complainant_name: params[10],
          respondent_id: params[11],
          respondent_name: params[12],
          description: params[13],
          evidence_url: params[14],
          respondent_note: params[15],
          decision: params[16] ? JSON.parse(params[16]) : null
        };
        caseRows.push(row);
        return { rows: [row] };
      }
      if (/SELECT \* FROM commission\.cases WHERE id = \$1/.test(sql)) {
        const found = caseRows.find(r => r.id === params[0]);
        return { rows: found ? [found] : [] };
      }
      if (/SELECT \* FROM commission\.cases ORDER BY/.test(sql)) {
        return { rows: caseRows.slice().reverse() };
      }
      if (/UPDATE commission\.cases/.test(sql)) {
        const found = caseRows.find(r => r.id === params[0]);
        if (!found) return { rows: [] };
        found.status = params[1];
        found.respondent_id = params[2];
        found.respondent_name = params[3];
        found.respondent_note = params[4];
        found.description = params[5];
        found.evidence_url = params[6];
        found.decision = params[7] ? JSON.parse(params[7]) : null;
        return { rows: [found] };
      }
      if (/DELETE FROM commission\.cases/.test(sql)) {
        const idx = caseRows.findIndex(r => r.id === params[0]);
        if (idx >= 0) { caseRows.splice(idx, 1); return { rowCount: 1 }; }
        return { rowCount: 0 };
      }
      return { rows: [] };
    }
  };

  const store = await new PgCommissionStore(fakePool).init();
  const s = await store.updateSettings({ championshipWarningThreshold: 4, globalWarningThreshold: 7 }, 'steward1');
  assert.equal(s.championshipWarningThreshold, 4);
  assert.equal(s.globalWarningThreshold, 7);

  const created = await store.createCase({
    eventSlug: 'champ-lola-2026',
    eventName: 'Championnat Lola',
    complainantId: ID_ALICE,
    complainantName: 'Alice',
    respondentId: ID_BOB,
    respondentName: 'Bob',
    description: 'Dossier PostgreSQL test.'
  });
  assert.equal(created.caseNumber, 1);

  const updated = await store.updateCase(created.id, { status: 'decided', decision: { verdictType: 'racing_incident', reason: 'RAS' } });
  assert.equal(updated.status, 'decided');
  assert.equal((await store.listCases()).length, 1);
  assert.equal(await store.deleteCase(created.id), true);
  assert.equal((await store.listCases()).length, 0);
});

test('Commission : connexion Nom + SteamID64 désactivée par défaut (Steam OpenID obligatoire)', async t => {
  const express = require('express');
  const { mountCommissionRoutes } = require('../tools/commission/api');
  const app = express();
  app.use(express.json());
  mountCommissionRoutes(app, { env: { JWT_SECRET: 'x'.repeat(40) }, getCommissionStore: async () => null, loadFullEvents: async () => [], saveEventData: async () => null });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/commission/pilot/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Alice Martin', steamId: STEAM_ALICE })
  });
  assert.equal(r.status, 410);
  assert.equal((await r.json()).code, 'steam-login-required');
});
