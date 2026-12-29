'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'assets', 'site-admin.js'), 'utf8');
const code = src.slice(src.indexOf('function pastedEmoji('), src.indexOf('function pasteBriefing('));
const { pastedEmoji, mergePastedEmojis } = new Function(code + ';return {pastedEmoji,mergePastedEmojis};')();
const img = attrs => ({ getAttribute: name => attrs[name] ?? null });

test('collage Discord : les emojis reviennent à leur place dans le texte brut', () => {
  const plain = "1 - Horsma Club  \r\n2 - Vake Saburtalo 60's   - de nuit\r\n\r\nFin";
  const pieces = [{ text: '1 - Horsma Club ' }, { emoji: '🇫🇮' }, { text: ' ' }, { emoji: '🌤️' },
    { text: "\n2 - Vake Saburtalo 60's " }, { emoji: '🇬🇪' }, { text: ' ' }, { emoji: '🌄' }, { text: ' - de nuit\n\nFin' }];
  assert.equal(mergePastedEmojis(plain, pieces), "1 - Horsma Club 🇫🇮 🌤️\n2 - Vake Saburtalo 60's 🇬🇪 🌄 - de nuit\n\nFin");
});

test('collage : emoji en début de ligne, déjà présent, ou texte différent', () => {
  assert.equal(mergePastedEmojis('Titre\nTexte', [{ text: 'Titre\n' }, { emoji: '🏁' }, { text: 'Texte' }]), 'Titre\n🏁Texte');
  assert.equal(mergePastedEmojis('Course 🏁 fin', [{ text: 'Course ' }, { emoji: '🏁' }, { text: ' fin' }]), 'Course 🏁 fin');
  assert.equal(mergePastedEmojis('Rien à voir', [{ text: 'autre' }, { emoji: '🏁' }]), 'Rien à voir');
});

test('collage : seules les images qui sont des emojis sont reprises', () => {
  assert.equal(pastedEmoji(img({ alt: '🇱🇻' })), '🇱🇻');
  assert.equal(pastedEmoji(img({ alt: ':flag_fi:' })), '🇫🇮');
  assert.equal(pastedEmoji(img({ alt: ':gdsp:' })), '');
  assert.equal(pastedEmoji(img({ alt: 'Photo du circuit 🏁' })), '');
  assert.equal(pastedEmoji(img({})), '');
});
