import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_MENU_PHOTOS, menuPhotos, photoSlotsLeft, addPhotos, removePhoto, movePhoto, photoPayload } from '../src/menuPhotos.js';

const [a, b, c] = ['https://img.example/a.jpg', 'https://img.example/b.jpg', 'https://img.example/c.jpg'];

test('a menu lists every photo, or its one photo when it was saved before several existed', () => {
  assert.deepEqual(menuPhotos({ image_url: a, image_urls: [b, c] }), [b, c]);
  assert.deepEqual(menuPhotos({ image_url: a, image_urls: [] }), [a]);
  assert.deepEqual(menuPhotos({ image_url: a }), [a]);
  assert.deepEqual(menuPhotos({ image_url: null }), []);
  assert.deepEqual(menuPhotos(null), []);
  assert.deepEqual(menuPhotos({ image_urls: 'not a list', image_url: ' ' }), []);
});

test('adding keeps order, drops repeats and stops at five', () => {
  assert.equal(MAX_MENU_PHOTOS, 5);
  assert.deepEqual(addPhotos([a], [b, a, c]), [a, b, c]);
  const many = Array.from({ length: 9 }, (_, i) => `https://img.example/${i}.jpg`);
  assert.equal(addPhotos([a], many).length, 5);
  assert.equal(addPhotos([a], many)[0], a);
  assert.equal(photoSlotsLeft([a, b]), 3);
  assert.equal(photoSlotsLeft(many), 0);
});

test('removing and moving', () => {
  assert.deepEqual(removePhoto([a, b, c], 1), [a, c]);
  assert.deepEqual(removePhoto([a], 0), []);
  assert.deepEqual(movePhoto([a, b, c], 2, -1), [a, c, b]);
  assert.deepEqual(movePhoto([a, b, c], 0, 1), [b, a, c]);
  assert.deepEqual(movePhoto([a, b, c], 0, -1), [a, b, c]);   // already first
  assert.deepEqual(movePhoto([a, b, c], 2, 1), [a, b, c]);    // already last
  assert.deepEqual(movePhoto([a, b, c], 7, -1), [a, b, c]);
});

test('the save request carries the list and its first photo for older servers', () => {
  assert.deepEqual(photoPayload([b, a]), { image_urls: [b, a], image_url: b });
  assert.deepEqual(photoPayload([]), { image_urls: [], image_url: null });
});
