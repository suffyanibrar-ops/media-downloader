/** Independent API/UI comparison for metadata-only bounded playlists. */
export function comparePlaylistMetadata(apiPlaylist, uiMedia, normalizeUrl = (value) => value) {
  const apiEntries = Array.isArray(apiPlaylist?.entries) ? apiPlaylist.entries : [];
  const uiItems = Array.isArray(uiMedia?.items) ? uiMedia.items : [];
  const apiIndexes = apiEntries.map((entry) => entry?.index);
  const uiIndexes = uiItems.map((item) => item?.index);
  const indexesMatch = apiEntries.length > 0
    && apiEntries.length === uiItems.length
    && apiIndexes.every((index, position) => index === uiIndexes[position]);
  const entryUrlsMatch = indexesMatch && apiEntries.every((entry, position) => {
    try {
      const expected = normalizeUrl(entry?.entryUrl);
      const actual = normalizeUrl(uiItems[position]?.entryUrl);
      return typeof expected === "string" && expected && expected !== "<invalid-url>" && expected === actual;
    } catch {
      return false;
    }
  });
  const itemCount = uiMedia?.itemCount;
  const unavailableItemCount = uiMedia?.unavailableItemCount;
  const countsMatch = apiPlaylist?.isPlaylist === true
    && uiMedia?.isPlaylist === true
    && Number.isInteger(apiPlaylist.itemCount)
    && Number.isInteger(apiPlaylist.returnedItemCount)
    && Number.isInteger(apiPlaylist.unavailableItemCount)
    && apiPlaylist.returnedItemCount === apiEntries.length
    && apiPlaylist.unavailableItemCount === apiPlaylist.itemCount - apiPlaylist.returnedItemCount
    && apiPlaylist.itemCount === itemCount
    && apiPlaylist.returnedItemCount === uiItems.length
    && apiPlaylist.unavailableItemCount === unavailableItemCount
    && Number.isInteger(itemCount)
    && itemCount >= uiItems.length
    && Number.isInteger(unavailableItemCount)
    && unavailableItemCount === itemCount - uiItems.length;
  const checks = {
    apiPlaylistMetadata: apiPlaylist?.isPlaylist === true && apiEntries.length > 0,
    uiPlaylistMetadata: uiMedia?.isPlaylist === true,
    playlistHasNoTopLevelFormats: Array.isArray(uiMedia?.formats) && uiMedia.formats.length === 0,
    playlistEntriesBounded: uiItems.length > 0 && uiItems.length <= 100 && uiItems.every((item) =>
      Number.isInteger(item?.index) && item.index >= 0 && item.index <= 99
      && typeof item?.entryUrl === "string" && Array.isArray(item?.formats) && item.formats.length === 0),
    playlistCountsMatch: countsMatch,
    playlistEntryIndexesMatch: indexesMatch,
    playlistEntryUrlsMatch: entryUrlsMatch,
  };
  return {
    ok: Object.values(checks).every(Boolean),
    checks,
    comparison: {
      apiItemCount: apiPlaylist?.itemCount ?? null,
      uiItemCount: Number.isInteger(itemCount) ? itemCount : null,
      apiReturnedItemCount: apiPlaylist?.returnedItemCount ?? null,
      uiReturnedItemCount: uiItems.length,
      apiUnavailableItemCount: apiPlaylist?.unavailableItemCount ?? null,
      uiUnavailableItemCount: Number.isInteger(unavailableItemCount) ? unavailableItemCount : null,
      entryIndexesMatch: indexesMatch,
      entryUrlsMatch,
    },
  };
}
