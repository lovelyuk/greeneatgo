// Photos of a day's buffet menu: up to five, in order. The first one is the cover
// (it is also what app versions that know a single photo show).
export const MAX_MENU_PHOTOS = 5;

const clean = (urls) => {
  const out = [];
  for (const url of urls ?? []) {
    const text = typeof url === 'string' ? url.trim() : '';
    if (text && !out.includes(text)) out.push(text);
  }
  return out.slice(0, MAX_MENU_PHOTOS);
};

// Every photo of a saved menu. A menu saved before several photos existed has only image_url.
export function menuPhotos(menu) {
  const many = clean(Array.isArray(menu?.image_urls) ? menu.image_urls : []);
  return many.length ? many : clean([menu?.image_url]);
}

export const photoSlotsLeft = (urls) => Math.max(0, MAX_MENU_PHOTOS - clean(urls).length);

export const addPhotos = (urls, added) => clean([...(urls ?? []), ...(added ?? [])]);

export const removePhoto = (urls, index) => clean(urls).filter((_, i) => i !== index);

// Moves one photo a step left (-1) or right (+1); the ends stay where they are.
export function movePhoto(urls, index, step) {
  const list = clean(urls);
  const target = index + step;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list;
  [list[index], list[target]] = [list[target], list[index]];
  return list;
}

// What the save request carries: the list, and its first entry where older servers look.
export const photoPayload = (urls) => {
  const list = clean(urls);
  return { image_urls: list, image_url: list[0] ?? null };
};
