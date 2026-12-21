/**
 * Masks personal data and secrets before text reaches a model, a pull request, a log line or a message:
 * bearer and API tokens, emails, IP addresses, card numbers and phone numbers.
 * File paths with line:column numbers (stack frames) are left alone.
 */

const luhn = (digits: string) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
};

type ScrubStep = (text: string) => string;

const isEmailLocalChar = (ch: string) => /[\w.+-]/.test(ch);
const isDomainLabelChar = (ch: string) => /[\w-]/.test(ch);

function scrubEmails(text: string): string {
  let out = "";
  let written = 0;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const at = text.indexOf("@", searchFrom);
    if (at === -1) break;
    let localStart = at;
    while (localStart > written && isEmailLocalChar(text[localStart - 1]!)) {
      localStart--;
    }
    if (localStart === at) {
      searchFrom = at + 1;
      continue;
    }
    let pos = at + 1;
    const firstLabelStart = pos;
    while (pos < text.length && isDomainLabelChar(text[pos]!)) pos++;
    if (pos === firstLabelStart) {
      searchFrom = at + 1;
      continue;
    }
    let dotGroups = 0;
    while (pos < text.length && text[pos] === ".") {
      const labelStart = pos + 1;
      let labelEnd = labelStart;
      while (labelEnd < text.length && isDomainLabelChar(text[labelEnd]!)) labelEnd++;
      if (labelEnd === labelStart) break;
      dotGroups++;
      pos = labelEnd;
    }
    if (dotGroups === 0) {
      searchFrom = at + 1;
      continue;
    }
    out += `${text.slice(written, localStart)}[email]`;
    written = pos;
    searchFrom = pos;
  }
  return written === 0 ? text : out + text.slice(written);
}

const isDigitCode = (code: number) => code >= 48 && code <= 57;
const isWordOrDotChar = (ch: string) => /\w/.test(ch) || ch === ".";

function readIpv4At(text: string, start: number): number {
  let pos = start;
  for (let octet = 0; octet < 4; octet++) {
    if (octet > 0) {
      if (pos >= text.length || text[pos] !== ".") return -1;
      pos++;
    }
    const numStart = pos;
    let val = 0;
    while (pos < text.length && pos - numStart < 3 && isDigitCode(text.charCodeAt(pos))) {
      val = val * 10 + (text.charCodeAt(pos) - 48);
      pos++;
    }
    if (pos === numStart || val > 255) return -1;
  }
  if (pos < text.length && isWordOrDotChar(text[pos]!)) return -1;
  return pos;
}

function scrubIpv4(text: string): string {
  let out = "";
  let written = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (isDigitCode(code) && (i === 0 || !isWordOrDotChar(text[i - 1]!))) {
      const end = readIpv4At(text, i);
      if (end !== -1) {
        out += `${text.slice(written, i)}[ip]`;
        written = end;
        i = end;
        continue;
      }
      while (i < text.length && (isDigitCode(text.charCodeAt(i)) || text[i] === ".")) i++;
      continue;
    }
    i++;
  }
  return written === 0 ? text : out + text.slice(written);
}

const replaceString = (pattern: RegExp, replacement: string): ScrubStep => (text) => text.replace(pattern, replacement);
const replaceFn = (pattern: RegExp, replacer: (match: string) => string): ScrubStep => (text) => text.replace(pattern, replacer);

const RULES: readonly ScrubStep[] = [
  // Tokens: "Bearer <x>", well-known API key prefixes, and secret-looking key=value pairs.
  replaceString(/\bBearer\s+[\w\-.~+/]+=*/gi, "Bearer [token]"),
  replaceString(/\b(?:sk|pk|rk)-[\w-]{16,}|\b(?:ghp|gho|ghu|ghs|ghr)_\w{20,}|\bgithub_pat_\w{20,}|\bxox[abprs]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bsq[apu]_\w{20,}|\bAIza[\w-]{30,}/g, "[token]"),
  replaceString(/\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd)["']?\s*[:=]\s*["']?)[^\s"'&,;]{6,}/gi, "$1[token]"),
  scrubEmails,
  scrubIpv4,
  replaceString(/(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])|(?<![\w:])(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4}(?![\w:])|(?<![\w:])::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4}(?![\w:])/gi, "[ip]"),
  replaceFn(/(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/g, (m) => (luhn(m.replace(/\D/g, "")) ? "[card]" : m)),
  replaceString(/(?<![\w+])\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d{2,4}(?:[ .-]?\d{2,4}){1,4}(?!\w)|(?<![\w(])\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?!\w)/g, "[phone]")
];

export function scrub(text: string): string {
  let out = text;
  for (const apply of RULES) {
    out = apply(out);
  }
  return out;
}

/** Scrubs every string inside a JSON-like value. */
export function scrubDeep<T>(value: T): T {
  if (typeof value === "string") return scrub(value) as T;
  if (Array.isArray(value)) return value.map(scrubDeep) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubDeep(v)])) as T;
  }
  return value;
}
