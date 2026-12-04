/**
 * serversmx fork: response masking for execution and workflow data.
 *
 * Two layers, both applied by `response-guard.ts` to the tools that return
 * execution or workflow content:
 *
 *  1. ALWAYS ON (`secrets`): tokens, keys, cookies, authentication headers,
 *     webhook signature headers, query-string credentials and well known token
 *     formats are masked in every response, whatever `redact` or
 *     `N8N_MCP_REDACT` say, and in every detail mode.
 *  2. OPT-IN (`redact`): personal data (emails, phones, card numbers, CLABE) and
 *     webhook routes, plus the operator's own patterns from
 *     `N8N_MCP_REDACT_PATTERNS`. Controlled by `N8N_MCP_REDACT=off|on|always`.
 *
 * Masking keeps the structure of the data and replaces values with a readable
 * marker such as `[redacted:email]`. Nothing here talks to n8n.
 */
import { logger } from '../../utils/logger';

export type RedactMode = 'off' | 'on' | 'always';
export type RedactProfile = 'execution' | 'workflow';

/** Matches a marker this module writes; used to refuse writing markers back to n8n. */
export const REDACTION_MARKER_PATTERN = /\[redacted:[a-z0-9-]+\]/;

const MAX_DEPTH = 200;

// ---------------------------------------------------------------------------
// Mode and caller option
// ---------------------------------------------------------------------------

let warnedInvalidMode: string | null = null;

/** `N8N_MCP_REDACT`: off (default), on, always. Anything else counts as off, with a warning. */
export function getRedactMode(): RedactMode {
  const raw = (process.env.N8N_MCP_REDACT || '').trim().toLowerCase();
  if (raw === '' || raw === 'off') return 'off';
  if (raw === 'on' || raw === 'always') return raw;
  if (warnedInvalidMode !== raw) {
    warnedInvalidMode = raw;
    logger.warn(`N8N_MCP_REDACT: unknown value '${raw}' (expected off, on or always); treating it as off`);
  }
  return 'off';
}

/**
 * Whether PII/webhook masking applies to a call.
 *  - off:    only when the caller asks (`redact: true`)
 *  - on:     unless the caller opts out (`redact: false`)
 *  - always: always; the caller cannot turn it off
 */
export function shouldRedact(requested?: unknown): boolean {
  const mode = getRedactMode();
  if (mode === 'always') return true;
  if (mode === 'on') return requested !== false;
  return requested === true;
}

// ---------------------------------------------------------------------------
// Operator patterns (N8N_MCP_REDACT_PATTERNS)
// ---------------------------------------------------------------------------

const MAX_CUSTOM_PATTERNS = 20;
const MAX_PATTERN_LENGTH = 200;
/**
 * Operator patterns run over windows of this many characters, each starting
 * `PATTERN_WINDOW - PATTERN_OVERLAP` after the previous one, so the cost is
 * linear in the size of the text. A match longer than the overlap that crosses
 * a window boundary may not be found.
 */
const PATTERN_WINDOW = 2048;
const PATTERN_OVERLAP = 256;
/** Largest string that is parsed as embedded JSON. */
const MAX_JSON_STRING_LENGTH = 100_000;
const DEPTH_MARK = '[redacted:depth]';

/**
 * Rejects operator patterns that can backtrack badly. A pattern may hold any number
 * of fixed counts (`{32}`) but at most ONE variable-length quantifier (`?`, `*`, `+`,
 * `{n,}`, `{n,m}`), so the work per window is at most quadratic. Also rejected: a
 * repeated group that holds a quantifier or an alternation (`(a+)+`, `(a|aa){30}`),
 * more than four `|` in all, and back-references. Patterns also run over bounded windows of text (see
 * `PATTERN_WINDOW`).
 */
const MAX_ALTERNATIONS = 4;

export function hasReDoSRisk(source: string): boolean {
  if (/\\[1-9]/.test(source) || source.includes('\\k<')) return true;
  const stack: boolean[] = []; // per open group: does it contain a quantifier or an alternation?
  let inClass = false;
  let variable = 0;
  let alternations = 0;
  const markParent = () => { if (stack.length > 0) stack[stack.length - 1] = true; };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') { i++; continue; }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') { inClass = true; continue; }
    if (ch === '(') {
      stack.push(false);
      if (source[i + 1] === '?') i++; // (?: (?= (?! (?<= (?<name> are not quantifiers
      continue;
    }
    if (ch === '|') {
      markParent();
      if (++alternations > MAX_ALTERNATIONS) return true; // `(a|aa)(a|aa)…` multiplies the choices
      continue;
    }

    let quantEnd = -1;
    let isVariable = false;
    if (ch === '*' || ch === '+' || ch === '?') {
      quantEnd = i;
      isVariable = true;
    } else if (ch === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(i, i + 24));
      if (m) {
        quantEnd = i + m[0].length - 1;
        isVariable = m[2] !== undefined && m[3] !== m[1];
      }
    }
    if (ch === ')') {
      const risky = stack.pop() ?? false;
      const next = source[i + 1];
      if (risky && (next === '+' || next === '*' || next === '{')) return true; // `?` does not repeat it
      if (risky) markParent();
      continue;
    }
    if (quantEnd < 0) continue;
    markParent();
    if (isVariable && ++variable > 1) return true;
    i = quantEnd;
    if (source[i + 1] === '?' || source[i + 1] === '+') i++; // lazy / possessive modifier
  }
  return false;
}

interface CustomPatternCache { env: string; value: RegExp[] }
let customPatternCache: CustomPatternCache | null = null;

/** The operator's patterns from `N8N_MCP_REDACT_PATTERNS` (a JSON array of regex sources). */
export function getCustomRedactPatterns(): RegExp[] {
  const env = process.env.N8N_MCP_REDACT_PATTERNS || '';
  if (customPatternCache?.env === env) return customPatternCache.value;

  const compiled: RegExp[] = [];
  if (env.trim() !== '') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(env);
    } catch {
      logger.warn('N8N_MCP_REDACT_PATTERNS is not valid JSON (expected an array of strings); ignoring it');
      parsed = null;
    }
    if (parsed !== null && !Array.isArray(parsed)) {
      logger.warn('N8N_MCP_REDACT_PATTERNS must be a JSON array of strings; ignoring it');
      parsed = null;
    }
    let sources = (parsed as unknown[] | null) ?? [];
    if (sources.length > MAX_CUSTOM_PATTERNS) {
      logger.warn(`N8N_MCP_REDACT_PATTERNS lists ${sources.length} patterns; using the first ${MAX_CUSTOM_PATTERNS}`);
      sources = sources.slice(0, MAX_CUSTOM_PATTERNS);
    }
    sources.forEach((source, index) => {
      if (typeof source !== 'string' || source === '') {
        logger.warn(`N8N_MCP_REDACT_PATTERNS[${index}] is not a non-empty string; ignored`);
        return;
      }
      if (source.length > MAX_PATTERN_LENGTH) {
        logger.warn(`N8N_MCP_REDACT_PATTERNS[${index}] is longer than ${MAX_PATTERN_LENGTH} characters; ignored`);
        return;
      }
      if (hasReDoSRisk(source)) {
        logger.warn(`N8N_MCP_REDACT_PATTERNS[${index}] nests quantifiers or alternation inside a repeated group, uses back-references or has more than one variable-length quantifier (ReDoS risk); ignored`);
        return;
      }
      let re: RegExp;
      try {
        re = new RegExp(source, 'g');
      } catch {
        logger.warn(`N8N_MCP_REDACT_PATTERNS[${index}] is not a valid regular expression; ignored`);
        return;
      }
      if (new RegExp(source).test('')) {
        logger.warn(`N8N_MCP_REDACT_PATTERNS[${index}] matches the empty string; ignored`);
        return;
      }
      compiled.push(re);
    });
  }

  customPatternCache = { env, value: compiled };
  return compiled;
}

/** Drops the cached patterns. Tests call it after changing the environment. */
export function resetRedactCache(): void {
  customPatternCache = null;
  warnedInvalidMode = null;
}

// ---------------------------------------------------------------------------
// Key classification
// ---------------------------------------------------------------------------

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');

const SECRET_KEYS_EXACT = new Set([
  'authorization', 'proxyauthorization', 'cookie', 'cookies', 'setcookie',
  'xapikey', 'xn8napikey', 'n8napikey', 'apiaccesstoken', 'xauthtoken', 'xaccesstoken',
  'xcsrftoken', 'xxsrftoken', 'xwebhooksecret', 'xsecret', 'xwebhooktoken', 'xapitoken',
  'xtelegrambotapisecrettoken', 'xchatwootsignature', 'xslacksignature', 'xsignature',
  'xamzsecuritytoken', 'pwd', 'bearer', 'passphrase',
]);
const SECRET_KEY_PREFIXES = ['xhubsignature'];
const SECRET_KEY_SUFFIXES = ['token', 'secret', 'password', 'passwd', 'apikey', 'privatekey', 'secretkey', 'accesskey'];

/**
 * Header and field names whose values are credentials, in any structure.
 * Keys are not only field names: node names are keys of `runData` and
 * `connections`, and "Get Access Token" is a common node name. The callers
 * therefore replace scalar values (and scalars inside arrays) under such a key
 * and walk into objects instead of replacing them whole.
 */
export function isSecretKey(key: string): boolean {
  const n = normalizeKey(key);
  if (!n) return false;
  if (SECRET_KEYS_EXACT.has(n)) return true;
  if (SECRET_KEY_PREFIXES.some(p => n.startsWith(p))) return true;
  return SECRET_KEY_SUFFIXES.some(s => n.endsWith(s));
}

const PII_WORDS: Array<[string, string[]]> = [
  ['phone', ['phone', 'phonenumber', 'telefono', 'celular', 'mobile', 'msisdn', 'telephone', 'cellphone', 'whatsappnumber']],
  ['email', ['email', 'emails', 'emailaddress', 'correo', 'mail']],
  ['card', ['card', 'tarjeta', 'cvv', 'cvc', 'iban', 'pan']],
  ['clabe', ['clabe']],
  ['pii', ['curp', 'rfc', 'ssn', 'passport', 'pasaporte']],
];

/** The kind of personal data a key name points at, or undefined. */
export function piiKeyKind(key: string): string | undefined {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const n = normalizeKey(key);
  for (const [kind, list] of PII_WORDS) {
    if (words.some(w => list.includes(w)) || list.includes(n)) return kind;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// String rules
// ---------------------------------------------------------------------------

const SECRET_MARK = '[redacted:secret]';

// A secret written as `"token":"x"`, `'token': 'x'`, `token=x`, `password: x`, escaped
// (`\\"token\\":\\"x\\"`) or percent-encoded (`token%3Dx`, `%22token%22%3A%22x%22`).
// The key name has to be followed at once by the separator, so `max_tokens: 5` is left alone.
const KV_QUOTE = String.raw`(?:\\{0,2}["']|%22|%27)`;
const KV_NAME = String.raw`(?:token|secret|passw(?:or)?d|pwd|api[_-]?key|authorization|private[_-]?key|access[_-]?key|cookie|credentials?|signature)`;
const KV_SEP = String.raw`(?:[ \t]{0,8}[:=][ \t]{0,8}|%3[AD])`;
const KV_HEAD_RE = new RegExp(`${KV_QUOTE}?${KV_NAME}${KV_QUOTE}?${KV_SEP}`, 'gi');
const KV_OPEN_QUOTE_RE = /\\{0,2}["']|%2[27]/iy;
const KV_PLAIN_RE = /(?:(?:Bearer|Basic)\s+)?(?![{\[])(?:(?!%22|%27|%26|%2C|%0A)[^\s"'\\,;&}\]<>])+/iy;

/**
 * Where a quoted value that starts at `from` ends. `quote` is the opening quote as
 * written: `"`, `\"` or `\\"` (one more layer of escaping each), `'`, or `%22`/`%27`.
 * A quote preceded by more backslashes than the opening one is part of the value.
 * An unclosed value runs to the end of the text.
 */
function findQuoteEnd(text: string, from: number, quote: string): number {
  if (quote[0] === '%') {
    const i = text.toLowerCase().indexOf(quote.toLowerCase(), from);
    return i < 0 ? text.length : i;
  }
  const ch = quote[quote.length - 1];
  const slashes = quote.length - 1;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') {
      let j = i;
      while (j < text.length && text[j] === '\\') j++;
      const run = j - i;
      if (j < text.length && text[j] === ch && (slashes === 0 ? run % 2 === 0 : run <= slashes)) return i;
      i = j; // the backslashes and the character they escape
      continue;
    }
    if (text[i] === ch) return i; // a bare quote also ends an escaped value
  }
  return text.length;
}

/** `"token":"x"`, `password: x`, `token%3Dx` and the like, with the value masked. */
function maskKeyValues(text: string, count: () => void): string {
  let out = '';
  let last = 0;
  KV_HEAD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = KV_HEAD_RE.exec(text)) !== null) {
    if (m.index < last) continue;
    const valueStart = m.index + m[0].length;
    let end = -1;
    let replacement = '';
    KV_OPEN_QUOTE_RE.lastIndex = valueStart;
    const q = KV_OPEN_QUOTE_RE.exec(text);
    if (q) {
      const close = findQuoteEnd(text, valueStart + q[0].length, q[0]);
      const value = text.slice(valueStart + q[0].length, close);
      if (value && !isMarker(value)) { end = close; replacement = `${m[0]}${q[0]}${SECRET_MARK}`; }
    } else {
      KV_PLAIN_RE.lastIndex = valueStart;
      const p = KV_PLAIN_RE.exec(text);
      if (p && !isMarker(p[0])) { end = valueStart + p[0].length; replacement = `${m[0]}${SECRET_MARK}`; }
    }
    if (end >= 0) {
      out += text.slice(last, m.index) + replacement;
      last = end;
      count();
      KV_HEAD_RE.lastIndex = Math.max(end, KV_HEAD_RE.lastIndex);
    }
  }
  return last === 0 ? text : out + text.slice(last);
}

/** A value that is exactly one redaction marker (a prefix is not enough: `[redacted:x]secret`). */
const isMarker = (v: string): boolean => /^\[redacted:[a-z0-9-]+\]$/.test(v);

/** Credential-looking text, masked in every response. */
const SECRET_STRING_RULES: Array<{ re: RegExp; replace: (...m: string[]) => string }> = [
  {
    re: /\b(Bearer)\s+([A-Za-z0-9\-._~+/]{8,}=*)/gi,
    replace: (m, scheme, value) => (/\d/.test(value) || value.length >= 20 ? `${scheme} ${SECRET_MARK}` : m),
  },
  {
    re: /\b(Basic)\s+([A-Za-z0-9+/]{16,}={0,2})/g,
    replace: (m, scheme, value) => (/[\d+/=]/.test(value) ? `${scheme} ${SECRET_MARK}` : m),
  },
  {
    re: /([?&;])([\w.-]*(?:token|secret|passw(?:or)?d|api[_-]?key|signature)|key|auth|pwd|sig)=([^&\s"'<>#]+)/gi,
    replace: (_m, sep, name) => `${sep}${name}=${SECRET_MARK}`,
  },
  // Credentials written in a URL: scheme://user:password@host, scheme://token@host.
  { re: /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"'<>]+@/gi, replace: (_m, scheme) => `${scheme}${SECRET_MARK}@` },
  // Text glued to a marker (`[redacted:secret]rest`) is never part of a real marker.
  { re: /(\[redacted:[a-z0-9-]+\])[A-Za-z0-9_\-+/=.~]+/g, replace: (_m, marker) => marker },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replace: () => '[redacted:jwt]' },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g, replace: () => SECRET_MARK },
  { re: /\bgithub_pat_[A-Za-z0-9_]{30,}/g, replace: () => SECRET_MARK },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, replace: () => SECRET_MARK },
  { re: /\bsk-[A-Za-z0-9_-]{20,}/g, replace: () => SECRET_MARK },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replace: () => SECRET_MARK },
  { re: /(?<!\d)\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g, replace: () => SECRET_MARK },
];

const JID_RE = /\b\d{8,16}(?::\d+)?@(?:s\.whatsapp\.net|c\.us|lid)\b/g;
// Bounded on both sides of the '@': an unbounded local part makes a long run of
// word characters (base64 blobs in execution data) quadratic to scan.
const EMAIL_RE = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g;
const CLABE_RE = /(?<![\w\-./])\d{18}(?!\w)/g;
const NUMBER_RE = /(?<![\w\-./])(?:\d{13,19}|\d{4}([ -])\d{4}\1\d{4}\1\d{1,7}|\d{4}([ -])\d{6}\2\d{4,5})(?![\w])/g;
const PHONE_RE = /(?<![\w\-./])\+?\(?\d[\d ()-]{7,26}\d(?![\w:]|\.\d)/g;
const WEBHOOK_URL_RE = /(\/webhook(?:-test|-waiting)?\/)([^\s/?#"'<>]+)/g;

/** Unix time in seconds, ms, µs or ns for 2017 to 2033; never personal data. */
const EPOCH_RE = /^1[5-9]\d{8}(?:\d{3}|\d{6}|\d{9})?$/;

function luhnValid(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function maskNumber(match: string): string {
  const digits = match.replace(/\D/g, '');
  if (digits === match && EPOCH_RE.test(digits)) return match;
  return luhnValid(digits) && digits.length >= 13 ? '[redacted:card]' : '[redacted:number]';
}

function maskPhone(match: string): string {
  const digits = match.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return match;
  if (digits === match && EPOCH_RE.test(digits)) return match;
  if (/^\d{4}-\d{2}-\d{2}/.test(match)) return match;
  return '[redacted:phone]';
}

/** Personal data inside a string. Order matters: more specific shapes first. */
export function redactPiiString(value: string, count: () => void): string {
  const hit = <T extends (...a: any[]) => string>(fn: T) => (...a: any[]) => {
    const out = fn(...a);
    if (out !== a[0]) count();
    return out;
  };
  return value
    .replace(JID_RE, hit(() => '[redacted:phone]'))
    .replace(EMAIL_RE, hit(() => '[redacted:email]'))
    .replace(CLABE_RE, hit(() => '[redacted:clabe]'))
    .replace(NUMBER_RE, hit(maskNumber))
    .replace(PHONE_RE, hit(maskPhone));
}

/** Spans (start, end) where `re` matches in `value`, found window by window. */
function patternSpans(value: string, re: RegExp): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const step = PATTERN_WINDOW - PATTERN_OVERLAP;
  for (let start = 0; start < value.length; start += step) {
    const end = Math.min(value.length, start + PATTERN_WINDOW);
    const slice = value.slice(start, end);
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(slice)) !== null) {
      if (m[0] === '') { re.lastIndex++; continue; }
      spans.push([start + m.index, start + m.index + m[0].length]);
    }
    re.lastIndex = 0;
    if (end >= value.length) break;
  }
  return spans;
}

function applyCustomPatterns(value: string, patterns: RegExp[], count: () => void): string {
  let out = value;
  for (const re of patterns) {
    const spans = patternSpans(out, re).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (spans.length === 0) continue;
    // Overlapping windows can report the same or touching matches: merge them.
    const merged: Array<[number, number]> = [];
    for (const span of spans) {
      const last = merged[merged.length - 1];
      if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
      else merged.push([span[0], span[1]]);
    }
    let rebuilt = '';
    let from = 0;
    for (const [start, end] of merged) {
      rebuilt += out.slice(from, start) + '[redacted:custom]';
      from = end;
      count();
    }
    out = rebuilt + out.slice(from);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Walk
// ---------------------------------------------------------------------------

export interface MaskOptions {
  profile: RedactProfile;
  /** Apply the opt-in layer (personal data, webhook routes, operator patterns). */
  redact: boolean;
  /** Mask by key name too (default true). Documentation tools turn it off and keep the string rules. */
  keys?: boolean;
  /**
   * Mask `"token":"x"` / `token=x` shaped text inside strings (default: same as `keys`).
   * Documentation tools turn it off, because their text shows such fields as examples.
   */
  textKeys?: boolean;
}

export interface MaskResult<T> {
  value: T;
  /** How many values were replaced, by both layers. */
  masked: number;
}

interface Ctx {
  profile: RedactProfile;
  redact: boolean;
  custom: RegExp[];
  masked: number;
  /** Walking `pinData` / `staticData` of a workflow: personal data rules apply there. */
  personal: boolean;
  /** Mask by key name too. Off for documentation tools, whose schemas name fields `token` or `password`. */
  keys: boolean;
  /** Mask key-value shaped secrets inside strings. */
  textKeys: boolean;
}

/** Personal data rules apply to execution data, and to the data embedded in a workflow. */
const piiActive = (ctx: Ctx): boolean => ctx.redact && (ctx.profile === 'execution' || ctx.personal);

const isScalar = (v: unknown): v is string | number => typeof v === 'number' || (typeof v === 'string' && v !== '');

/** A string that holds a JSON object or array is masked as data and serialized again. */
function maskJsonString(value: string, ctx: Ctx, depth: number): string | undefined {
  if (value.length > MAX_JSON_STRING_LENGTH) return undefined;
  const trimmed = value.trim();
  if (trimmed[0] !== '{' && trimmed[0] !== '[') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object') return undefined;
  const before = ctx.masked;
  const masked = walk(parsed, ctx, depth + 1);
  if (ctx.masked === before) return undefined;
  return JSON.stringify(masked, null, trimmed.includes('\n') ? 2 : undefined);
}

const ENCODED_HINT = /%[0-9a-f]{2}|\\u[0-9a-f]{4}|\\x[0-9a-f]{2}/i;

/** Percent-encoding and `\\uXXXX` / `\\xXX` escapes decoded in turn until nothing changes (three rounds at most), for a second scan. */
function decodeForScan(value: string): string {
  let out = value;
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(/%([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-f]{4})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
    if (next === out) break;
    out = next;
  }
  return out;
}

function applySecretRules(value: string, ctx: Ctx, count: () => void): string {
  let out = ctx.textKeys ? maskKeyValues(value, count) : value;
  for (const rule of SECRET_STRING_RULES) {
    out = out.replace(rule.re, (...args: any[]) => {
      const replaced = rule.replace(...(args as string[]));
      if (replaced !== args[0]) count();
      return replaced;
    });
  }
  return out;
}

function maskString(value: string, ctx: Ctx, depth: number): string {
  const asJson = maskJsonString(value, ctx, depth);
  if (asJson !== undefined) return asJson;
  const count = () => { ctx.masked++; };
  let out = applySecretRules(value, ctx, count);
  // An encoded secret (`%74oken=x`, `%22token%22%3A%20%22x%22`, `\u0074oken: x`) is only
  // seen once decoded. If the decoded text holds one, the decoded, masked text is returned.
  if (ENCODED_HINT.test(value)) {
    const decoded = decodeForScan(value);
    if (decoded !== value) {
      let found = 0;
      const maskedDecoded = applySecretRules(decoded, ctx, () => { found++; });
      if (found > 0) {
        ctx.masked += found;
        out = maskedDecoded;
      }
    }
  }
  if (!ctx.redact) return out;
  if (ctx.custom.length > 0) out = applyCustomPatterns(out, ctx.custom, count);
  out = out.replace(WEBHOOK_URL_RE, (_m, prefix) => { count(); return `${prefix}[redacted:webhook-path]`; });
  if (piiActive(ctx)) out = redactPiiString(out, count);
  return out;
}

/**
 * An n8n expression that only reads data, such as `={{ $json.accessToken }}` or
 * `=Bearer {{ $('Get token').item.json.token }}`, holds no secret of its own and is
 * what an agent needs to see to diagnose a header. Any literal inside the braces
 * (other than a node name in `$('...')` or `$node['...']`) or outside them, besides
 * an auth scheme, keeps the value masked: only `$root`, an optional `$('Node')`, and then
 * field names, `[n]` and `item()`-style calls are allowed. The string rules still run over it.
 */
const EXPRESSION_REFERENCE_RE =
  /^\s*\$[A-Za-z_]*(?:\(\s*\))?(?:\.[A-Za-z_][A-Za-z0-9_]*|\[\s*\d+\s*\]|\(\s*\d*\s*\))*\s*$/;

function isDataReferenceExpression(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 1000 || value[0] !== '=' || !value.includes('{{')) return false;
  let ok = true;
  const literal = value.slice(1).replace(/\{\{([^{}]*)\}\}/g, (_m, inner: string) => {
    const code = inner
      .replace(/^\s*\$\(\s*(['"`])[^'"`\\]{0,200}\1\s*\)/, '$()')
      .replace(/^\s*\$node\[\s*(['"`])[^'"`\\]{0,200}\1\s*\]/, '$node');
    if (!EXPRESSION_REFERENCE_RE.test(code)) ok = false;
    return '';
  });
  return ok && /^\s*(?:(?:Bearer|Basic|Token)\s*)?$/i.test(literal);
}

function isWebhookNode(obj: Record<string, unknown>): boolean {
  if (typeof obj.type !== 'string' || obj.parameters === null || typeof obj.parameters !== 'object') return false;
  return obj.type.toLowerCase().includes('webhook') || typeof obj.webhookId === 'string';
}

/**
 * Replaces a scalar, or the scalars of an array, with `marker`. Objects are
 * left to the caller, which walks into them: a key name says nothing about the
 * structure under it when it is a node name.
 */
function maskKeyed(child: unknown, marker: string, ctx: Ctx, depth: number): { done: boolean; value?: unknown } {
  if (isScalar(child)) {
    ctx.masked++;
    return { done: true, value: marker };
  }
  if (Array.isArray(child) && child.some(isScalar)) {
    return {
      done: true,
      value: child.map(el => {
        if (isScalar(el)) { ctx.masked++; return marker; }
        return walk(el, ctx, depth + 1);
      }),
    };
  }
  return { done: false };
}

function walk(value: unknown, ctx: Ctx, depth: number): unknown {
  if (depth > MAX_DEPTH) {
    if (value === null || value === undefined) return value;
    ctx.masked++;
    return DEPTH_MARK;
  }
  if (typeof value === 'string') return maskString(value, ctx, depth);
  if (Array.isArray(value)) return value.map(item => walk(item, ctx, depth + 1));
  if (value === null || typeof value !== 'object') return value;

  const obj = value as Record<string, unknown>;
  const webhookNode = ctx.redact && isWebhookNode(obj);
  const out: Record<string, unknown> = {};

  // `{ name: 'Authorization', value: '...' }` pairs (HTTP Request headers, query
  // parameters, Set-node assignments) carry the secret in `value`.
  const hasValue = Object.prototype.hasOwnProperty.call(obj, 'value');
  const pairName = typeof obj.name === 'string' && hasValue ? obj.name : undefined;
  const pairSecret = ctx.keys && pairName !== undefined && isSecretKey(pairName);
  const pairPii = pairName !== undefined && piiActive(ctx) ? piiKeyKind(pairName) : undefined;

  for (const [key, child] of Object.entries(obj)) {
    if (key === '__proto__') continue;

    // Data a workflow carries from executions: pinned items and staticData hold personal data.
    if (ctx.redact && ctx.profile === 'workflow' && !ctx.personal && (key === 'pinData' || key === 'staticData')) {
      ctx.personal = true;
      try {
        out[key] = walk(child, ctx, depth + 1);
      } finally {
        ctx.personal = false;
      }
      continue;
    }

    let marker: string | undefined;
    if (ctx.keys && (isSecretKey(key) || (key === 'value' && pairSecret)) && !isDataReferenceExpression(child)) {
      marker = SECRET_MARK;
    } else if (ctx.redact && (key === 'webhookId' || (ctx.profile === 'workflow' && key === 'webhookPath'))) {
      marker = '[redacted:webhook-id]';
    } else if (piiActive(ctx)) {
      const kind = key === 'value' && pairPii ? pairPii : piiKeyKind(key);
      if (kind) marker = `[redacted:${kind}]`;
    }
    if (marker) {
      const keyed = maskKeyed(child, marker, ctx, depth);
      if (keyed.done) {
        out[key] = keyed.value;
        continue;
      }
    }

    if (webhookNode && key === 'parameters' && child !== null && typeof child === 'object' && !Array.isArray(child)) {
      const params = walk(child, ctx, depth + 1) as Record<string, unknown>;
      if (typeof (child as Record<string, unknown>).path === 'string' && (child as Record<string, unknown>).path !== '') {
        params.path = '[redacted:webhook-path]';
        ctx.masked++;
      }
      out[key] = params;
      continue;
    }
    out[key] = walk(child, ctx, depth + 1);
  }
  return out;
}

/**
 * Returns a masked copy of `data`; the input is never modified. The secret layer
 * always runs; `options.redact` adds personal data, webhook routes and the
 * operator's patterns.
 */
export function maskData<T>(data: T, options: MaskOptions): MaskResult<T> {
  const ctx: Ctx = {
    profile: options.profile,
    redact: options.redact,
    custom: options.redact ? getCustomRedactPatterns() : [],
    masked: 0,
    personal: false,
    keys: options.keys !== false,
    textKeys: options.textKeys ?? options.keys !== false,
  };
  const value = walk(data, ctx, 0) as T;
  return { value, masked: ctx.masked };
}

/** Whether a value (a workflow payload about to be written) still holds a redaction marker. */
export function containsRedactionMarker(value: unknown): boolean {
  try {
    return REDACTION_MARKER_PATTERN.test(JSON.stringify(value) ?? '');
  } catch {
    return false;
  }
}
