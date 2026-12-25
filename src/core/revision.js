function versionParts(revision) {
  const match = /^([A-Za-z]*)(\d*)$/.exec(revision ?? '');
  return match && revision ? { letters: match[1].toUpperCase(), number: Number(match[2] || 0) } : null;
}

export function isNewer(revision, current) {
  const [a, b] = [versionParts(revision), versionParts(current)];
  if (!a || !b) return false;
  if (a.letters.length !== b.letters.length) return a.letters.length > b.letters.length;
  return a.letters === b.letters ? a.number > b.number : a.letters > b.letters;
}

export function suggestRevision(current, cited) {
  if (cited && isNewer(cited, current)) return cited;
  const digits = /\d{1,9}$/.exec(current ?? '')?.[0];
  if (digits) return `${current.slice(0, -digits.length)}${String(Number(digits) + 1).padStart(digits.length, '0')}`;
  if (/^[A-Ya-y]$/.test(current ?? '')) return String.fromCharCode(current.charCodeAt(0) + 1);
  return current ? `${current}2` : 'A';
}
