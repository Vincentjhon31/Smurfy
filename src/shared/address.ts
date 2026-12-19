/**
 * What was typed in the browser's address box, as a web address. "3000" and "localhost:3000/admin" mean this computer,
 * "example.com" means https. Anything that isn't a web address gives null: no files, no scripts, no other programs.
 */
export function toAddress(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  if (/^\d{2,5}(\/.*)?$/.test(text)) return check(`http://localhost:${text}`);
  if (/^https?:\/\//i.test(text)) return check(text);
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|[\w-]+\.(test|local|localhost))(:\d+)?([/?#].*)?$/i.test(text);
  if (local) return check(`http://${text}`);
  // A colon here would be a scheme, such as file: or javascript:, unless it is followed by a port.
  if (/^[^/]*:(?!\d+([/?#]|$))/.test(text)) return null;
  return /^[^/]+\.[a-z¡-￿]{2,}(:\d+)?([/?#].*)?$/i.test(text) ? check(`https://${text}`) : null;
}

function check(url: string): string | null {
  return isWebAddress(url) ? new URL(url).href : null;
}

export function isWebAddress(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1' || hostname.endsWith('.localhost');
}
