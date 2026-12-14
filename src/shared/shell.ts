/**
 * Quotes a value for safe interpolation into a POSIX shell command.
 * Strips control characters and single-quotes anything outside a strict
 * safe character set so shell metacharacters cannot execute.
 */
export function shellQuote(value: string): string {
  // oxlint-disable-next-line no-control-regex -- strip control chars before quoting
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "");
  if (cleaned.length > 0 && /^[A-Za-z0-9_./:@+-]+$/.test(cleaned)) {
    return cleaned;
  }
  return `'${cleaned.replaceAll("'", "'\\''")}'`;
}
