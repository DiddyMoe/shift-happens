// Optional WebView storage. The in-memory choice still applies when the
// workstation blocks storage or a write exceeds its quota.
export function readPreference(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePreference(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The default or saved database setting applies on the next launch.
  }
}
