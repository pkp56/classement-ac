'use strict';
/**
 * Lecture des replays Assetto Corsa (`.acreplay`) pour en extraire les trajectoires.
 *
 * Format binaire non documenté, établi d'après le reverse-engineering de
 * Virtual Steward (Stripe76/ACLibrary, ACLibrary/Data/*.cs) :
 *   - en-tête : version (uint32), intervalle d'enregistrement en ms (double),
 *     trois chaînes AC (météo, circuit, configuration), puis nombre de voitures,
 *     index d'enregistrement courant, nombre de frames, nombre d'objets du circuit ;
 *   - objets du circuit : pour chaque frame, 4 octets + objets × 12 octets ;
 *   - puis, pour chaque voiture : cinq chaînes AC (voiture, pilote, nation, équipe,
 *     livrée), nombre de frames (uint32), nombre d'ailerons (uint32), 20 octets
 *     inconnus, puis (frames − 1) enregistrements de 276 octets (+ ailerons × 4),
 *     un dernier enregistrement de 256 octets (+ ailerons × 4), puis la liste des tours.
 *
 * Une chaîne AC est un int32 (longueur) suivi d'octets UTF-8. Dans un enregistrement
 * de 276 octets (ACCarFrame), on lit notamment : position x, y, z (offsets 0, 4, 8,
 * float32), orientation x, y, z (offsets 12, 14, 16, demi-précision, en radians),
 * numéro de tour (offset 246, uint8) et état connecté (offset 275, uint8).
 *
 * Ce module est volontairement sans dépendance : il sert à l'API (extraction des
 * positions à l'envoi d'un replay) et aux tests.
 */

const FRAME_BYTES = 276;
const LAST_FRAME_BYTES = 256;
const MAX_STRING_BYTES = 4096;
const MAX_CARS = 250;
const MAX_FRAMES = 20_000_000;

function readHalf(buf, offset) {
  const bits = buf.readUInt16LE(offset);
  const sign = (bits & 0x8000) ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * fraction * Math.pow(2, -24);
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * (1 + fraction / 1024) * Math.pow(2, exponent - 15);
}

function acString(buf, state) {
  const length = buf.readInt32LE(state.offset);
  state.offset += 4;
  if (length < 0 || length > MAX_STRING_BYTES || state.offset + length > buf.length) {
    throw new Error('Replay illisible : chaîne d\'en-tête invalide.');
  }
  const value = buf.toString('utf8', state.offset, state.offset + length);
  state.offset += length;
  return value;
}

/**
 * Lit un `.acreplay` et renvoie l'en-tête et, par voiture, les séries utiles.
 * @param {Buffer} buf contenu du fichier
 * @returns {{version:number,intervalMs:number,weather:string,track:string,trackConfig:string,
 *   frames:number,cars:Array<{carId:string,name:string,nation:string,team:string,livery:string,
 *   frames:number,x:Float32Array,z:Float32Array,heading:Float32Array,lap:Uint8Array,connected:Uint8Array,
 *   laps:number[]}>}>}
 */
function parseAcreplay(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 32) throw new Error('Replay illisible : fichier trop court.');
  const state = { offset: 0 };
  const u32 = () => { const v = buf.readUInt32LE(state.offset); state.offset += 4; return v; };
  const version = u32();
  const intervalMs = buf.readDoubleLE(state.offset); state.offset += 8;
  const weather = acString(buf, state);
  const track = acString(buf, state);
  const trackConfig = acString(buf, state);
  const carsNumber = u32();
  u32(); // index d'enregistrement courant
  const frames = u32();
  const objects = u32();
  if (!(intervalMs > 0 && intervalMs <= 2000)) throw new Error('Replay illisible : intervalle d\'enregistrement invalide.');
  if (carsNumber > MAX_CARS) throw new Error('Replay illisible : trop de voitures.');
  if (frames > MAX_FRAMES || objects > 10000) throw new Error('Replay illisible : dimensions invalide.');
  // Objets du circuit (soleil, objets animés) : une entrée de 4 octets + objets × 12 par frame.
  state.offset += frames * (4 + objects * 12);

  const cars = [];
  for (let c = 0; c < carsNumber; c++) {
    const carId = acString(buf, state);
    const name = acString(buf, state);
    const nation = acString(buf, state);
    const team = acString(buf, state);
    const livery = acString(buf, state);
    const carFrames = u32();
    const wings = u32();
    state.offset += 20;
    if (carFrames > MAX_FRAMES || wings > 64) throw new Error('Replay illisible : entête de voiture invalide.');
    const stride = FRAME_BYTES + wings * 4;
    const lastStride = LAST_FRAME_BYTES + wings * 4;
    const start = state.offset;
    const end = start + Math.max(0, carFrames - 1) * stride + (carFrames ? lastStride : 0);
    if (end > buf.length) throw new Error('Replay illisible : fichier tronqué.');
    const real = Math.max(0, carFrames - 1);
    const x = new Float32Array(carFrames), z = new Float32Array(carFrames), heading = new Float32Array(carFrames);
    const lap = new Uint8Array(carFrames), connected = new Uint8Array(carFrames);
    for (let i = 0; i < real; i++) {
      const base = start + i * stride;
      x[i] = buf.readFloatLE(base);
      z[i] = buf.readFloatLE(base + 8);
      heading[i] = readHalf(buf, base + 12);
      lap[i] = buf.readUInt8(base + 246);
      connected[i] = buf.readUInt8(base + 275);
    }
    // Le dernier enregistrement (256 octets) n'est pas une frame : Virtual Steward y recopie
    // l'avant-dernière frame pour conserver une chronologie de `carFrames` frames.
    if (carFrames) {
      const last = real ? real - 1 : 0;
      x[carFrames - 1] = x[last]; z[carFrames - 1] = z[last]; heading[carFrames - 1] = heading[last];
      lap[carFrames - 1] = lap[last]; connected[carFrames - 1] = connected[last];
    }
    state.offset = end;
    const lapsNumber = u32();
    if (lapsNumber > 100000) throw new Error('Replay illisible : liste des tours invalide.');
    const laps = [];
    for (let i = 0; i < lapsNumber; i++) { laps.push(u32()); u32(); }
    cars.push({ carId, name, nation, team, livery, frames: carFrames, x, z, heading, lap, connected, laps });
  }
  return { version, intervalMs, weather, track, trackConfig, frames, cars };
}

module.exports = { parseAcreplay, readHalf, FRAME_BYTES, LAST_FRAME_BYTES };
