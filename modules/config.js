Object.entries(settings).forEach(([id, storageKey]) => {
  const saved = safeGetItem(storageKey);
  if (saved !== null) {
    // No need to initialize DOM elements - settings are stored in localStorage
    // The change listener will update localStorage when elements change
  }
});