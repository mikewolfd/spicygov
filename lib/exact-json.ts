// Strict JSON parsing for public receipts and reference payloads.
// Pre-parse validation enforces a fixed nesting ceiling (MAX_DEPTH) and rejects
// duplicate object keys before JSON.parse can silently drop earlier values or
// exhaust the JS call stack. Reference parsing also verifies original integer
// tokens against the maintained SQL reader's 64-bit signed/unsigned range.

export const MAX_DEPTH = 128;

export type JsonBoundErrorCode = 'max_depth' | 'duplicate_key';

export class JsonBoundError extends Error {
  readonly code: JsonBoundErrorCode;
  readonly offset: number;
  readonly key?: string;

  constructor(code: JsonBoundErrorCode, message: string, offset: number, key?: string) {
    super(message);
    this.name = 'JsonBoundError';
    this.code = code;
    this.offset = offset;
    if (key !== undefined) this.key = key;
  }
}

export interface ExactJsonOptions {
  maxDepth?: number;
}

type Frame =
  | { kind: 'array'; expect: 'value_or_end' | 'value' | 'comma_or_end' }
  | {
      kind: 'object';
      expect: 'key_or_end' | 'key' | 'colon' | 'value' | 'comma_or_end';
      keys: Set<string>;
    };

function skipWhitespace(text: string, index: number): number {
  const len = text.length;
  while (index < len) {
    const ch = text.charCodeAt(index);
    if (ch !== 0x20 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) break;
    index++;
  }
  return index;
}

function hexValue(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  return -1;
}

function parseHex4(text: string, start: number): number {
  if (start + 4 > text.length) {
    throw new SyntaxError(`Unterminated Unicode escape in JSON string at position ${start}`);
  }
  const h0 = hexValue(text.charCodeAt(start));
  const h1 = hexValue(text.charCodeAt(start + 1));
  const h2 = hexValue(text.charCodeAt(start + 2));
  const h3 = hexValue(text.charCodeAt(start + 3));
  if (h0 < 0 || h1 < 0 || h2 < 0 || h3 < 0) {
    throw new SyntaxError(`Invalid Unicode escape in JSON string at position ${start}`);
  }
  return (h0 << 12) | (h1 << 8) | (h2 << 4) | h3;
}

function decodeStringToken(text: string, start: number): { value: string; next: number } {
  const len = text.length;
  let i = start + 1;
  let chunkStart = i;
  let out = '';
  let hasEscape = false;

  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 0x22 /* " */) {
      const value = hasEscape ? out + text.slice(chunkStart, i) : text.slice(start + 1, i);
      return { value, next: i + 1 };
    }
    if (ch < 0x20) {
      throw new SyntaxError(`Unescaped control character in JSON string at position ${i}`);
    }
    if (ch === 0x5c /* \ */) {
      out += text.slice(chunkStart, i);
      hasEscape = true;
      i++;
      if (i >= len) {
        throw new SyntaxError('Unterminated escape sequence in JSON string.');
      }
      const esc = text.charCodeAt(i);
      switch (esc) {
        case 0x22: out += '"'; break;
        case 0x5c: out += '\\'; break;
        case 0x2f: out += '/'; break;
        case 0x62: out += '\b'; break;
        case 0x66: out += '\f'; break;
        case 0x6e: out += '\n'; break;
        case 0x72: out += '\r'; break;
        case 0x74: out += '\t'; break;
        case 0x75:
          out += String.fromCharCode(parseHex4(text, i + 1));
          i += 4;
          break;
        default:
          throw new SyntaxError(`Invalid escape character in JSON string at position ${i}`);
      }
      chunkStart = i + 1;
    }
    i++;
  }
  throw new SyntaxError('Unterminated JSON string.');
}

function skipStringToken(text: string, start: number): number {
  const len = text.length;
  let i = start + 1;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 0x22 /* " */) return i + 1;
    if (ch < 0x20) {
      throw new SyntaxError(`Unescaped control character in JSON string at position ${i}`);
    }
    if (ch === 0x5c /* \ */) {
      i++;
      if (i >= len) {
        throw new SyntaxError('Unterminated escape sequence in JSON string.');
      }
      const esc = text.charCodeAt(i);
      if (esc === 0x75) {
        parseHex4(text, i + 1);
        i += 4;
      } else if (
        esc !== 0x22 && esc !== 0x5c && esc !== 0x2f &&
        esc !== 0x62 && esc !== 0x66 && esc !== 0x6e && esc !== 0x72 && esc !== 0x74
      ) {
        throw new SyntaxError(`Invalid escape character in JSON string at position ${i}`);
      }
    }
    i++;
  }
  throw new SyntaxError('Unterminated JSON string.');
}

function skipNumberToken(text: string, start: number): number {
  const len = text.length;
  let i = start;
  if (text.charCodeAt(i) === 0x2d /* - */) i++;
  if (i >= len) {
    throw new SyntaxError(`Invalid JSON number at position ${start}`);
  }
  const first = text.charCodeAt(i);
  if (first === 0x30 /* 0 */) {
    i++;
    if (i < len) {
      const next = text.charCodeAt(i);
      if (next >= 0x30 && next <= 0x39) {
        throw new SyntaxError(`Leading zero in JSON number at position ${start}`);
      }
    }
  } else if (first >= 0x31 && first <= 0x39) {
    i++;
    while (i < len) {
      const d = text.charCodeAt(i);
      if (d < 0x30 || d > 0x39) break;
      i++;
    }
  } else {
    throw new SyntaxError(`Invalid JSON number at position ${start}`);
  }

  if (i < len && text.charCodeAt(i) === 0x2e /* . */) {
    i++;
    if (i >= len || text.charCodeAt(i) < 0x30 || text.charCodeAt(i) > 0x39) {
      throw new SyntaxError(`Invalid fraction in JSON number at position ${start}`);
    }
    while (i < len) {
      const d = text.charCodeAt(i);
      if (d < 0x30 || d > 0x39) break;
      i++;
    }
  }

  if (i < len) {
    const exp = text.charCodeAt(i);
    if (exp === 0x65 /* e */ || exp === 0x45 /* E */) {
      i++;
      if (i < len) {
        const sign = text.charCodeAt(i);
        if (sign === 0x2b /* + */ || sign === 0x2d /* - */) i++;
      }
      if (i >= len || text.charCodeAt(i) < 0x30 || text.charCodeAt(i) > 0x39) {
        throw new SyntaxError(`Invalid exponent in JSON number at position ${start}`);
      }
      while (i < len) {
        const d = text.charCodeAt(i);
        if (d < 0x30 || d > 0x39) break;
        i++;
      }
    }
  }

  return i;
}

/**
 * Validate JSON grammar, nesting depth (default MAX_DEPTH = 128), and unique
 * decoded object keys iteratively before JSON.parse runs.
 */
export function validateExactJson(text: string, options: ExactJsonOptions = {}): void {
  if (typeof text !== 'string') {
    throw new TypeError('JSON input must be a string.');
  }
  const maxDepth = options.maxDepth ?? MAX_DEPTH;
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) {
    throw new RangeError('maxDepth must be a positive safe integer.');
  }

  const len = text.length;
  let i = skipWhitespace(text, 0);
  if (i >= len) {
    throw new SyntaxError('Unexpected end of JSON input');
  }

  const stack: Frame[] = [];
  let rootDone = false;

  const finishValue = () => {
    if (stack.length === 0) {
      rootDone = true;
    } else {
      stack[stack.length - 1].expect = 'comma_or_end';
    }
  };

  while (i < len) {
    const ch = text.charCodeAt(i);

    if (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.kind === 'object') {
        if (top.expect === 'key_or_end' || top.expect === 'key') {
          if (ch === 0x7d /* } */ && top.expect === 'key_or_end') {
            stack.pop();
            i = skipWhitespace(text, i + 1);
            finishValue();
            continue;
          }
          if (ch !== 0x22 /* " */) {
            throw new SyntaxError(`Expected property name in JSON object at position ${i}`);
          }
          const keyStart = i;
          const { value: key, next } = decodeStringToken(text, i);
          if (top.keys.has(key)) {
            throw new JsonBoundError(
              'duplicate_key',
              `Duplicate JSON object key ${JSON.stringify(key)} at char ${keyStart}`,
              keyStart,
              key,
            );
          }
          top.keys.add(key);
          top.expect = 'colon';
          i = skipWhitespace(text, next);
          continue;
        }
        if (top.expect === 'colon') {
          if (ch !== 0x3a /* : */) {
            throw new SyntaxError(`Expected ':' after property name at position ${i}`);
          }
          top.expect = 'value';
          i = skipWhitespace(text, i + 1);
          continue;
        }
        if (top.expect === 'comma_or_end') {
          if (ch === 0x2c /* , */) {
            top.expect = 'key';
            i = skipWhitespace(text, i + 1);
            continue;
          }
          if (ch === 0x7d /* } */) {
            stack.pop();
            i = skipWhitespace(text, i + 1);
            finishValue();
            continue;
          }
          throw new SyntaxError(`Expected ',' or '}' in JSON object at position ${i}`);
        }
      } else {
        if (top.expect === 'value_or_end' && ch === 0x5d /* ] */) {
          stack.pop();
          i = skipWhitespace(text, i + 1);
          finishValue();
          continue;
        }
        if (top.expect === 'comma_or_end') {
          if (ch === 0x2c /* , */) {
            top.expect = 'value';
            i = skipWhitespace(text, i + 1);
            continue;
          }
          if (ch === 0x5d /* ] */) {
            stack.pop();
            i = skipWhitespace(text, i + 1);
            finishValue();
            continue;
          }
          throw new SyntaxError(`Expected ',' or ']' in JSON array at position ${i}`);
        }
      }
    } else if (rootDone) {
      throw new SyntaxError(`Unexpected non-whitespace character after JSON at position ${i}`);
    }

    if (ch === 0x7b /* { */) {
      if (stack.length >= maxDepth) {
        throw new JsonBoundError(
          'max_depth',
          `JSON nesting exceeds ${maxDepth} levels at char ${i}`,
          i,
        );
      }
      stack.push({ kind: 'object', expect: 'key_or_end', keys: new Set() });
      i = skipWhitespace(text, i + 1);
    } else if (ch === 0x5b /* [ */) {
      if (stack.length >= maxDepth) {
        throw new JsonBoundError(
          'max_depth',
          `JSON nesting exceeds ${maxDepth} levels at char ${i}`,
          i,
        );
      }
      stack.push({ kind: 'array', expect: 'value_or_end' });
      i = skipWhitespace(text, i + 1);
    } else if (ch === 0x22 /* " */) {
      i = skipWhitespace(text, skipStringToken(text, i));
      finishValue();
    } else if (ch === 0x74 /* t */) {
      if (!text.startsWith('true', i)) {
        throw new SyntaxError(`Unexpected token in JSON at position ${i}`);
      }
      i = skipWhitespace(text, i + 4);
      finishValue();
    } else if (ch === 0x66 /* f */) {
      if (!text.startsWith('false', i)) {
        throw new SyntaxError(`Unexpected token in JSON at position ${i}`);
      }
      i = skipWhitespace(text, i + 5);
      finishValue();
    } else if (ch === 0x6e /* n */) {
      if (!text.startsWith('null', i)) {
        throw new SyntaxError(`Unexpected token in JSON at position ${i}`);
      }
      i = skipWhitespace(text, i + 4);
      finishValue();
    } else if (ch === 0x2d /* - */ || (ch >= 0x30 && ch <= 0x39)) {
      i = skipWhitespace(text, skipNumberToken(text, i));
      finishValue();
    } else {
      throw new SyntaxError(`Unexpected token in JSON at position ${i}`);
    }
  }

  if (stack.length > 0 || !rootDone) {
    throw new SyntaxError('Unexpected end of JSON input');
  }
}

export function parseExact(
  text: string,
  integerReferences = false,
  options: ExactJsonOptions = {},
): unknown {
  validateExactJson(text, options);
  return JSON.parse(text, (_key: string, value: unknown, context?: {source: string}) => {
    if (typeof value !== 'number') return value;
    if (integerReferences) {
      const source = context?.source;
      if (!source || !/^-?(0|[1-9][0-9]*)$/.test(source)) return {unsupportedJsonNumber: source ?? 'unverified'};
      if (source.length > 20) return {unsupportedJsonNumber: source};
      const exact = BigInt(source);
      if (exact < -(1n << 63n) || exact > (1n << 64n) - 1n) return {unsupportedJsonNumber: source};
    }
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      if (!context?.source) throw new Error('This browser cannot preserve a large receipt integer.');
      return BigInt(context.source);
    }
    return value;
  });
}
