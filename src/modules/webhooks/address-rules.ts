import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { getConfig } from '../../config';

// The webhook URL rules (D39, D40). Outbound webhooks are the one place where
// the server makes requests to addresses a caller chooses, so every URL passes
// these checks when it is registered and again before every delivery attempt:
//
//   1. parseWebhookUrl: the WHATWG URL parser (the one browsers use), so the
//      decimal, hex, octal, short and full-width spellings of an IPv4 address
//      are normalised before anything is compared. Only http and https, no
//      user name or password, a host and nothing odd in the raw text.
//   2. isBlockedAddress: loopback, private, link-local, cloud metadata,
//      unspecified, carrier-grade NAT, multicast, reserved and broadcast
//      IPv4 ranges, and the IPv6 equivalents, including the IPv4-mapped,
//      IPv4-compatible, NAT64 and 6to4 forms that embed a blocked IPv4 address.
//   3. resolveHost: every address the host name resolves to must pass (2).
//
// A host listed in WEBHOOK_ALLOWED_HOSTS skips (2) and (3) only.

export const MAX_URL_LENGTH = 2048;

export interface WebhookTarget {
  url: URL;
  /** Lower-cased host name as the URL parser normalised it, without brackets for IPv6. */
  hostname: string;
  port: number;
  /** The host is an IP literal (after normalisation). */
  literal: boolean;
  /** The host is in WEBHOOK_ALLOWED_HOSTS: the address check is skipped. */
  allowed: boolean;
}

export class UrlRejected extends Error {
  constructor(readonly rule: string) {
    super(rule);
    this.name = 'UrlRejected';
  }
}

/** Host names that mean "this machine" or a cloud metadata service, whatever DNS says. */
const BLOCKED_NAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'ip6-localnet',
  'ip6-mcastprefix',
  'ip6-allnodes',
  'ip6-allrouters',
  'ip6-allhosts',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'instance-data.ec2.internal',
]);
const BLOCKED_SUFFIXES = ['.localhost', '.internal'];

/**
 * Parses and checks the shape of a webhook URL. Throws UrlRejected. Does not
 * look at addresses; see checkTarget.
 */
export function parseWebhookUrl(raw: string, allowedHosts: readonly string[] = getConfig().webhookAllowedHosts): WebhookTarget {
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) throw new UrlRejected('must be an absolute http or https URL');
  // The URL parser silently drops tabs and new lines and trims spaces and
  // control characters; refuse them instead of guessing what was meant.
  if (/[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f\u3000\ufeff]/.test(raw)) {
    throw new UrlRejected('must not contain spaces or control characters');
  }
  // The scheme must be followed by "//" and a host. The parser would read
  // "https:///hook" or "https:\\host" as a URL with a host; refuse those spellings.
  const shape = /^(https?):\/\/([^/\\?#]*)/i.exec(raw);
  if (!shape) throw new UrlRejected('must be an absolute http or https URL');
  const authority = shape[2] as string;
  if (authority === '') throw new UrlRejected('must name a host');
  if (authority.includes('@')) throw new UrlRejected('must not contain a user name or password');

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlRejected('must be an absolute http or https URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UrlRejected('must use http or https');
  if (url.username !== '' || url.password !== '') throw new UrlRejected('must not contain a user name or password');
  if (url.hostname === '') throw new UrlRejected('must name a host');

  let hostname = url.hostname.toLowerCase();
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
  const literal = isIP(hostname) !== 0;
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UrlRejected('must use a port from 1 to 65535');

  // Exact match, ignoring case (the parser has already lower-cased ASCII).
  const allowed = allowedHosts.includes(url.hostname.toLowerCase());
  if (!allowed) {
    if (literal) {
      if (isBlockedAddress(hostname)) throw new UrlRejected('must not point at a private, loopback or reserved address');
    } else {
      const name = hostname.replace(/\.+$/, '');
      if (name === '' || BLOCKED_NAMES.has(name) || BLOCKED_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
        throw new UrlRejected('must not point at a private, loopback or reserved address');
      }
    }
  }
  return { url, hostname, port, literal, allowed };
}

export interface CheckedAddress {
  address: string;
  family: 4 | 6;
}

export type Resolution =
  | { ok: true; addresses: CheckedAddress[] }
  | { ok: false; reason: 'unresolved' | 'blocked' };

/**
 * Resolves the target's host once and checks every address it returns.
 * Returns the addresses to try, in order: the first IPv4 answer, then the
 * first IPv6 answer (D40 W10). An IP literal is returned as is. A lookup that
 * fails or times out is "unresolved": never a pass of the address check.
 */
export async function resolveTarget(target: WebhookTarget, timeoutMs: number): Promise<Resolution> {
  if (target.literal) {
    const family = isIP(target.hostname) as 4 | 6;
    if (!target.allowed && isBlockedAddress(target.hostname)) return { ok: false, reason: 'blocked' };
    return { ok: true, addresses: [{ address: target.hostname, family }] };
  }
  let answers: { address: string; family: number }[];
  try {
    answers = await withTimeout(lookup(target.hostname, { all: true, verbatim: true }), timeoutMs);
  } catch {
    return { ok: false, reason: 'unresolved' };
  }
  if (answers.length === 0) return { ok: false, reason: 'unresolved' };
  if (!target.allowed && answers.some((answer) => isBlockedAddress(answer.address))) return { ok: false, reason: 'blocked' };
  // IPv4 first (containers often have no IPv6 route out), then IPv6 if IPv4 cannot connect.
  const addresses: CheckedAddress[] = [];
  const v4 = answers.find((answer) => answer.family === 4);
  const v6 = answers.find((answer) => answer.family === 6);
  if (v4) addresses.push({ address: v4.address, family: 4 });
  if (v6) addresses.push({ address: v6.address, family: 6 });
  return { ok: true, addresses };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Registration check: shape first, then the addresses the host resolves to.
 * A host that does not resolve is accepted here and blocked at delivery (D40).
 */
export async function checkUrlForRegistration(raw: string): Promise<WebhookTarget> {
  const target = parseWebhookUrl(raw);
  if (target.allowed || target.literal) return target;
  const resolution = await resolveTarget(target, 3000);
  if (!resolution.ok && resolution.reason === 'blocked') {
    throw new UrlRejected('must not point at a private, loopback or reserved address');
  }
  return target;
}

// Address ranges

type Cidr4 = [number, number];

function v4(a: number, b: number, c: number, d: number): number {
  return ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
}

/** Blocked IPv4 ranges: [network, prefix length]. */
const BLOCKED_V4: Cidr4[] = [
  [v4(0, 0, 0, 0), 8], // "this network", including the unspecified address
  [v4(10, 0, 0, 0), 8], // private
  [v4(100, 64, 0, 0), 10], // carrier-grade NAT (also some cloud metadata, e.g. 100.100.100.200)
  [v4(127, 0, 0, 0), 8], // loopback
  [v4(169, 254, 0, 0), 16], // link-local, cloud metadata 169.254.169.254
  [v4(172, 16, 0, 0), 12], // private
  [v4(192, 0, 0, 0), 24], // IETF protocol assignments
  [v4(192, 0, 2, 0), 24], // documentation
  [v4(192, 88, 99, 0), 24], // 6to4 relay anycast
  [v4(192, 168, 0, 0), 16], // private
  [v4(198, 18, 0, 0), 15], // benchmarking
  [v4(198, 51, 100, 0), 24], // documentation
  [v4(203, 0, 113, 0), 24], // documentation
  [v4(224, 0, 0, 0), 4], // multicast
  [v4(240, 0, 0, 0), 4], // reserved, including broadcast 255.255.255.255
];

function parseV4(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

function v4Blocked(value: number): boolean {
  return BLOCKED_V4.some(([network, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return ((value & mask) >>> 0) === network;
  });
}

/** The 8 groups of an IPv6 address, or null. Accepts a dotted IPv4 tail and a zone id. */
function parseV6(text: string): number[] | null {
  let s = text;
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  const lastColon = s.lastIndexOf(':');
  if (s.slice(lastColon + 1).includes('.')) {
    // A dotted IPv4 tail becomes the last two groups.
    const embedded = parseV4(s.slice(lastColon + 1));
    if (embedded === null) return null;
    s = `${s.slice(0, lastColon + 1)}${(embedded >>> 16).toString(16)}:${(embedded & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const read = (part: string): number[] | null => {
    if (part === '') return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = read(halves[0] as string);
  if (!head) return null;
  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const rest = read(halves[1] as string);
  if (!rest) return null;
  const known = head.length + rest.length;
  if (known > 7) return null;
  return [...head, ...new Array<number>(8 - known).fill(0), ...rest];
}

function v6Blocked(groups: number[]): boolean {
  const g = (i: number): number => groups[i] as number;
  const embeddedLast = (): number => ((g(6) << 16) >>> 0) + g(7);
  const zeroUpTo = (n: number): boolean => groups.slice(0, n).every((x) => x === 0);

  // ::ffff:a.b.c.d (IPv4-mapped) and ::ffff:0:a.b.c.d (IPv4-translated)
  if (zeroUpTo(5) && g(5) === 0xffff) return v4Blocked(embeddedLast());
  if (zeroUpTo(4) && g(4) === 0xffff && g(5) === 0) return v4Blocked(embeddedLast());
  // ::a.b.c.d (IPv4-compatible), which also covers :: and ::1
  if (zeroUpTo(6)) return v4Blocked(embeddedLast());
  // 64:ff9b::a.b.c.d (NAT64 well-known prefix)
  if (g(0) === 0x64 && g(1) === 0xff9b && groups.slice(2, 6).every((x) => x === 0)) return v4Blocked(embeddedLast());
  // 64:ff9b:1::/48 (local-use NAT64)
  if (g(0) === 0x64 && g(1) === 0xff9b && g(2) === 1) return true;
  // 2002:aabb:ccdd::/48 (6to4) embeds a.b.c.d in groups 1 and 2
  if (g(0) === 0x2002) return v4Blocked(((g(1) << 16) >>> 0) + g(2));
  // Only global unicast 2000::/3 is reachable; everything else is local,
  // link-local, unique-local, multicast or reserved.
  if ((g(0) & 0xe000) !== 0x2000) return true;
  // Inside 2000::/3: Teredo, documentation, ORCHID and benchmarking ranges.
  if (g(0) === 0x2001 && g(1) === 0x0000) return true; // 2001::/32 Teredo
  if (g(0) === 0x2001 && g(1) === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g(0) === 0x2001 && (g(1) & 0xfff0) === 0x0010) return true; // 2001:10::/28 ORCHID
  if (g(0) === 0x2001 && (g(1) & 0xfff0) === 0x0020) return true; // 2001:20::/28 ORCHIDv2
  if (g(0) === 0x2001 && g(1) === 0x0002 && g(2) === 0) return true; // 2001:2::/48 benchmarking
  if (g(0) === 0x3fff && (g(1) & 0xf000) === 0) return true; // 3fff::/20 documentation
  return false;
}

/**
 * True when an IP address must never be the target of a webhook. Anything
 * that does not parse as an IP address is treated as blocked.
 */
export function isBlockedAddress(address: string): boolean {
  let text = address.trim();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  const family = isIP(text.split('%')[0] as string);
  if (family === 4) {
    const value = parseV4(text);
    return value === null ? true : v4Blocked(value);
  }
  if (family === 6) {
    if (text.includes('%')) return true; // a zone id only makes sense for link-local
    const groups = parseV6(text);
    return groups === null ? true : v6Blocked(groups);
  }
  return true;
}
