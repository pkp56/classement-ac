'use strict';
/*
 * Vidéos de course (MP4) de l'onglet Replay : une vidéo par course, nommée
 * `<slug>-m<manche>-course-<course>.mp4`. Contrat vérifié ici : noms de fichiers
 * (aucun chemin accepté), liste publique, lecture en flux avec Range (206),
 * envoi et suppression réservés à l'administrateur, plafond de taille.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const {
  createEventVideos, videoName, isVideoFilename, parseVideoFilename, isMp4Upload, DEFAULT_MAX_UPLOAD_BYTES
} = require('../tools/lib/event-videos');

test('Vidéos : noms de fichiers normalisés, un par course, et refus des chemins', () => {
  assert.equal(videoName('gdsp-cup-2026', 1, 1), 'gdsp-cup-2026-m1-course-1.mp4');
  assert.equal(videoName('gdsp-cup-2026', 12, 2), 'gdsp-cup-2026-m12-course-2.mp4');
  assert.equal(videoName('gdsp-cup-2026', '3', '2'), 'gdsp-cup-2026-m3-course-2.mp4');
  for (const bad of [['', 1, 1], ['/etc', 1, 1], ['a b', 1, 1], ['-lead', 1, 1], ['ok', 0, 1], ['ok', 1, 0], ['ok', 100, 1], ['ok', 1, 11], ['ok', 1.5, 1], ['ok', null, 1]]) {
    assert.equal(videoName(...bad), null, JSON.stringify(bad));
  }
  assert.equal(isVideoFilename('gdsp-cup-2026-m1-course-2.mp4'), true);
  assert.deepEqual(parseVideoFilename('gdsp-cup-2026-m1-course-2.mp4'), { slug: 'gdsp-cup-2026', round: 1, course: 2 });
  // Un slug peut lui-même finir par -m3-course-2 : l'analyse reste correcte.
  assert.deepEqual(parseVideoFilename('foo-m3-course-2-m1-course-1.mp4'), { slug: 'foo-m3-course-2', round: 1, course: 1 });
  for (const bad of ['../x.mp4', '..%2Fx.mp4', 'gdsp-cup-2026-m1-course-1.mp4/', 'gdsp-cup-2026-m01-course-1.mp4', 'gdsp-cup-2026-m1-course-1.MP4', '.upload-x.tmp', 'gdsp-cup-2026-m1-course-1.avi', '', 'x'.repeat(200) + '-m1-course-1.mp4']) {
    assert.equal(isVideoFilename(bad), false, bad);
    assert.equal(parseVideoFilename(bad), null, bad);
  }
  assert.equal(isMp4Upload('course.mp4', 'video/mp4'), true);
  assert.equal(isMp4Upload('COURSE.MP4', ''), true);
  assert.equal(isMp4Upload('course.mp4', 'application/octet-stream'), true);
  assert.equal(isMp4Upload('course.mkv', 'video/x-matroska'), false);
  assert.equal(isMp4Upload('course.mp4', 'video/quicktime'), false);
  assert.equal(DEFAULT_MAX_UPLOAD_BYTES, 4 * 1024 * 1024 * 1024);
});

/** Décrit un dossier où un temporaire d'envoi est resté, pour un échec lisible. */
function describeTempLeak(dir) {
  const names = fs.readdirSync(dir);
  const temps = names.filter(n => /^\.upload-[0-9a-f-]{36}\.tmp$/i.test(n));
  if (!temps.length) return 'contenu inattendu : ' + JSON.stringify(names);
  const details = temps.map(n => {
    try { const st = fs.statSync(path.join(dir, n)); return `${n} (${st.size} octets)`; }
    catch (_) { return n; }
  });
  return 'fichier(s) temporaire(s) d’envoi resté(s) dans le dossier : ' + details.join(', ');
}

test('Vidéos : liste publique, lecture Range 206, envoi et suppression administrateur, plafond de taille', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-videos-'));
  const small = createEventVideos({ dir, maxUploadBytes: 16 });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  small.mount(app, { verifyAdmin: async req => req.get('x-test-admin') === '1' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = { 'x-test-admin': '1' };
  const upload = (bytes, fields, headers = {}) => {
    const form = new FormData();
    form.append('eventSlug', fields.eventSlug);
    form.append('round', String(fields.round));
    form.append('course', String(fields.course));
    form.append('video', new Blob([bytes], { type: 'video/mp4' }), fields.filename || 'ma video quelconque.mp4');
    return fetch(base + '/api/admin/videos/upload', { method: 'POST', headers, body: form });
  };
  try {
    // Dossier vide : liste publique sans les détails serveur.
    let r = await fetch(base + '/api/videos');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { files: [] });

    // La liste administrateur expose dossier et plafond ; sans session → 401.
    r = await fetch(base + '/api/admin/videos');
    assert.equal(r.status, 401);
    r = await fetch(base + '/api/admin/videos', { headers: admin });
    const listing = await r.json();
    assert.equal(listing.directory, path.resolve(dir));
    assert.equal(listing.maxUploadBytes, 16);

    // Envoi : authentification obligatoire, puis plafond, type et paramètres.
    const payload = Buffer.from('%PDF-FAKE-VIDEO!', 'latin1'); // 16 octets exactement
    assert.equal(payload.length, 16);
    r = await upload(Buffer.alloc(8), { eventSlug: 'gdsp-cup', round: 1, course: 1 });
    assert.equal(r.status, 401);
    r = await upload(Buffer.alloc(17), { eventSlug: 'gdsp-cup', round: 1, course: 1 }, admin);
    assert.equal(r.status, 413);
    r = await upload(Buffer.alloc(8), { eventSlug: 'gdsp-cup', round: 1, course: 1 }, admin);
    assert.equal(r.status, 201);
    const created = await r.json();
    assert.equal(created.name, 'gdsp-cup-m1-course-1.mp4');
    assert.equal(created.url, '/api/videos/gdsp-cup-m1-course-1.mp4');
    assert.equal(created.size, 8);
    assert.ok(fs.existsSync(path.join(dir, 'gdsp-cup-m1-course-1.mp4')));
    // Aucun fichier temporaire résiduel. Message explicite : un nom `.upload-*`
    // désigne le temporaire de multer, un autre nom une convention inattendue.
    assert.deepEqual(fs.readdirSync(dir), ['gdsp-cup-m1-course-1.mp4'], describeTempLeak(dir));

    r = await upload(Buffer.alloc(4), { eventSlug: 'gdsp-cup', round: 0, course: 1 }, admin);
    assert.equal(r.status, 400);
    r = await upload(Buffer.alloc(4), { eventSlug: '../x', round: 1, course: 1 }, admin);
    assert.equal(r.status, 400);
    r = await upload(Buffer.alloc(4), { eventSlug: 'gdsp-cup', round: 1, course: 1, filename: 'video.mkv' }, admin);
    assert.equal(r.status, 400);
    assert.deepEqual(fs.readdirSync(dir), ['gdsp-cup-m1-course-1.mp4'], describeTempLeak(dir));

    // Liste publique : événement, manche, course, taille, URL.
    r = await fetch(base + '/api/videos');
    const listed = await r.json();
    assert.deepEqual(listed.files.map(f => [f.slug, f.round, f.course, f.size, f.url]), [['gdsp-cup', 1, 1, 8, '/api/videos/gdsp-cup-m1-course-1.mp4']]);

    // Lecture : 200 entier, puis Range → 206 partiel (lecture/pause/déplacement).
    r = await fetch(base + '/api/videos/gdsp-cup-m1-course-1.mp4');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'video/mp4');
    assert.equal(r.headers.get('accept-ranges'), 'bytes');
    assert.equal((await r.arrayBuffer()).byteLength, 8);
    r = await fetch(base + '/api/videos/gdsp-cup-m1-course-1.mp4', { headers: { Range: 'bytes=2-5' } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-range'), 'bytes 2-5/8');
    assert.equal((await r.arrayBuffer()).byteLength, 4);
    r = await fetch(base + '/api/videos/gdsp-cup-m1-course-2.mp4');
    assert.equal(r.status, 404);
    r = await fetch(base + '/api/videos/' + encodeURIComponent('..%2Fsecret.mp4'));
    assert.equal(r.status, 404);

    // Suppression : administrateur uniquement, puis vidéo réellement retirée.
    r = await fetch(base + '/api/admin/videos/gdsp-cup-m1-course-1.mp4', { method: 'DELETE' });
    assert.equal(r.status, 401);
    r = await fetch(base + '/api/admin/videos/gdsp-cup-m1-course-1.mp4', { method: 'DELETE', headers: admin });
    assert.equal(r.status, 200);
    assert.deepEqual(fs.readdirSync(dir), []);
    r = await fetch(base + '/api/videos/gdsp-cup-m1-course-1.mp4');
    assert.equal(r.status, 404);
    // Supprimer une vidéo absente n'est pas une erreur.
    r = await fetch(base + '/api/admin/videos/gdsp-cup-m1-course-1.mp4', { method: 'DELETE', headers: admin });
    assert.equal(r.status, 200);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Vidéos : remplacer une vidéo existante et ignorer fichiers temporaires ou noms étrangers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-videos-'));
  try {
    const videos = createEventVideos({ dir });
    // Fichiers présents mais non conformes : jamais listés ni servis.
    fs.writeFileSync(path.join(dir, '.upload-abc.tmp'), 'tmp');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'gdsp-cup-m1-course-7.mp4'), 'seven');
    fs.writeFileSync(path.join(dir, 'un-evenement-m2-course-1.mp4'), 'two');
    let listing = await videos.list();
    assert.deepEqual(listing.files.map(f => f.name), ['gdsp-cup-m1-course-7.mp4', 'un-evenement-m2-course-1.mp4']);
    assert.equal(await videos.locate('notes.txt'), null);
    assert.equal(await videos.locate('.upload-abc.tmp'), null);

    // store() renomme le fichier temporaire en nom définitif et remplace l'existant.
    const tmp = path.join(dir, '.upload-replace.tmp');
    fs.writeFileSync(tmp, 'new-content');
    assert.equal(await videos.store(tmp, 'gdsp-cup', 1, 7), 'gdsp-cup-m1-course-7.mp4');
    assert.equal(fs.readFileSync(path.join(dir, 'gdsp-cup-m1-course-7.mp4'), 'utf8'), 'new-content');
    assert.ok(!fs.existsSync(tmp));
    await assert.rejects(videos.store(path.join(dir, '.upload-none.tmp'), 'bad slug', 1, 1), /invalide/);
    await videos.remove('gdsp-cup-m1-course-7.mp4');
    listing = await videos.list();
    assert.deepEqual(listing.files.map(f => f.name), ['un-evenement-m2-course-1.mp4']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Vidéos : un envoi refusé (plafond dépassé) ne laisse aucun fichier temporaire', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-videos-leak-'));
  const videos = createEventVideos({ dir, maxUploadBytes: 16 });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  videos.mount(app, { verifyAdmin: async () => true });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Multer écrit le fichier PUIS découvre le dépassement : sans nettoyage, le
    // temporaire reste dans le dossier et apparaît à côté des vidéos.
    const form = new FormData();
    form.append('eventSlug', 'gdsp-cup');
    form.append('round', '1');
    form.append('course', '1');
    form.append('video', new Blob([Buffer.alloc(17)], { type: 'video/mp4' }), 'grosse-video.mp4');
    const res = await fetch(base + '/api/admin/videos/upload', { method: 'POST', body: form });
    assert.equal(res.status, 413);
    assert.deepEqual(fs.readdirSync(dir), [], describeTempLeak(dir));
    // La liste publique reste vide et cohérente.
    assert.deepEqual(await (await fetch(base + '/api/videos')).json(), { files: [] });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Vidéos : la réponse d’un envoi refusé arrive APRÈS le nettoyage du temporaire', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-videos-order-'));
  const videos = createEventVideos({ dir, maxUploadBytes: 16 * 1024 * 1024 });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  videos.mount(app, { verifyAdmin: async () => true });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (slug, round) => {
    const form = new FormData();
    form.append('eventSlug', slug);
    form.append('round', String(round));
    form.append('course', '1');
    form.append('video', new Blob([Buffer.alloc(4)], { type: 'video/mp4' }), 'v.mp4');
    return fetch(base + '/api/admin/videos/upload', { method: 'POST', body: form });
  };
  try {
    // Un premier envoi valide (201) laisse un fichier définitif.
    assert.equal((await send('gdsp-cup', 1)).status, 201);
    // Envoi refusé (400, slug invalide) : à l'instant où la réponse arrive, le
    // temporaire doit déjà avoir disparu. Mesuré sans le correctif : 5 réponses
    // sur 400 arrivaient avant le nettoyage fait par le `finally`, d'où
    // l'exposition passagère d'un `.upload-*.tmp` dans la liste publique.
    for (let i = 0; i < 120; i += 1) {
      const res = await send('a b', 1);
      assert.equal(res.status, 400);
      await res.json();
      assert.deepEqual(fs.readdirSync(dir), ['gdsp-cup-m1-course-1.mp4'],
        `tour ${i} : un temporaire subsistait encore au moment de la réponse`);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
