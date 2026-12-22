/**
 * Resolve the compact public gallery array without conflating its positions
 * with the original extractor indexes required by the download endpoint.
 */
export function selectGalleryItem(items, requestedSourceIndex = null) {
  if (!Array.isArray(items)) throw new Error("Gallery items must be an array");
  if (items.length === 0) {
    if (requestedSourceIndex !== null && requestedSourceIndex !== undefined) {
      throw new Error(`Source item ${requestedSourceIndex} was supplied for single media with no gallery items`);
    }
    return { position: null, sourceIndex: null, item: null };
  }

  const indexes = items.map((item) => item?.index);
  if (indexes.some((index) => !Number.isInteger(index) || index < 0)) {
    throw new Error("Every gallery item must have a nonnegative integer source index");
  }
  if (new Set(indexes).size !== indexes.length) throw new Error("Gallery source indexes must be unique");

  const hasRequest = requestedSourceIndex !== null && requestedSourceIndex !== undefined;
  if (hasRequest && (!Number.isInteger(requestedSourceIndex) || requestedSourceIndex < 0)) {
    throw new Error(`Invalid gallery source item ${requestedSourceIndex}`);
  }
  const position = hasRequest ? indexes.indexOf(requestedSourceIndex) : 0;
  if (position < 0) throw new Error(`Gallery source item ${requestedSourceIndex} was not returned`);
  const item = items[position];
  return { position, sourceIndex: item.index, item };
}
