import assert from "node:assert/strict";
import test from "node:test";

import { selectGalleryItem } from "./browser-gallery-selection.mjs";

const items = [
  { index: 1, formats: [{ id: "e1-img", itemIndex: 1, kind: "image" }] },
  { index: 3, formats: [{ id: "e3-img", itemIndex: 3, kind: "image" }] },
];

test("gallery source indexes map to compact UI positions without changing download indexes", () => {
  assert.deepEqual(selectGalleryItem(items, 3), { position: 1, sourceIndex: 3, item: items[1] });
  assert.deepEqual(selectGalleryItem(items, 1), { position: 0, sourceIndex: 1, item: items[0] });
  assert.deepEqual(selectGalleryItem(items, null), { position: 0, sourceIndex: 1, item: items[0] });
  assert.deepEqual(selectGalleryItem([items[1]], null), { position: 0, sourceIndex: 3, item: items[1] });
});

test("gallery selection fails closed for missing, duplicate, or malformed source indexes", () => {
  assert.throws(() => selectGalleryItem(items, 2), /source item 2/);
  assert.throws(() => selectGalleryItem([], 1), /single media|no gallery/);
  assert.throws(() => selectGalleryItem([items[0], items[0]], 1), /unique/);
  assert.throws(() => selectGalleryItem([{ formats: [] }], null), /source index/);
  assert.deepEqual(selectGalleryItem([], null), { position: null, sourceIndex: null, item: null });
});
