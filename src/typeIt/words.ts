/** Cutting typed text into words, and putting it back together with a change. */

export interface Token {
  /** As it was typed, for messages and for the text a choice leaves behind. */
  readonly raw: string;
  /** Without case, accents, quotes and end punctuation. */
  readonly key: string;
  /** Typed without a space before it, like the parts of "21-22". */
  readonly glued: boolean;
  /** "Hana's" */
  readonly possessive: boolean;
  /** The quoted name it belongs to. Only a choice writes one of these. */
  readonly quote: string | null;
}

// Letters that keep their mark after decomposing.
const PLAIN_LETTERS: Readonly<Record<string, string>> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  đ: "d",
  ð: "d",
  ł: "l",
  þ: "th",
  ı: "i",
};

export function fold(text: string) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[ßæœøđðłþı]/gu, (letter) => PLAIN_LETTERS[letter] ?? letter)
    .replace(/[‘’ʼ`´]/gu, "'")
    .replace(/[‐-―−]/gu, "-");
}

export const MONTH_WORDS: ReadonlyMap<string, number> = new Map(
  [
    ["jan", "january"],
    ["feb", "february"],
    ["mar", "march"],
    ["apr", "april"],
    ["may"],
    ["jun", "june"],
    ["jul", "july"],
    ["aug", "august"],
    ["sep", "sept", "september"],
    ["oct", "october"],
    ["nov", "november"],
    ["dec", "december"],
  ].flatMap((words, i) => words.map((word) => [word, i + 1] as const)),
);

/** "jan21" and "21jan" are two words that lost their space. */
export function monthAndDay(key: string): readonly [string, string] | null {
  const parts =
    /^([a-z]+)(\d{1,2}(?:st|nd|rd|th)?)$/.exec(key) ??
    /^(\d{1,2})([a-z]+)$/.exec(key);
  const [, left = "", right = ""] = parts ?? [];
  return MONTH_WORDS.has(left) || MONTH_WORDS.has(right) ? [left, right] : null;
}

function* pieces(text: string, quote: string | null): Generator<Token> {
  for (const [word] of text.matchAll(/[^\s,;·]+/gu)) {
    // A full date keeps its dashes. Everything else splits at them.
    const parts = /^\d{4}-\d{2}-\d{2}$/.test(word)
      ? [word]
      : word.split(/([-‐-―−])/u);
    let glued = false;
    for (const part of parts) {
      const raw = part
        .replace(/^["“”'‘([]+/u, "")
        .replace(/["“”'‘’)\].!?:]+$/u, "");
      if (!raw) continue;
      const folded = fold(raw);
      const possessive = /.'s$/.test(folded);
      const key = folded.replace(/'s$/, "").replaceAll("'", "");
      const split = monthAndDay(key);
      if (split) {
        const [left, right] = split;
        const common = { possessive: false, quote };
        yield { raw: left, key: left, glued, ...common };
        yield { raw: right, key: right, glued: false, ...common };
      } else if (key) yield { raw, key, glued, possessive, quote };
      glued = true;
    }
  }
}

export function tokenize(text: string): readonly Token[] {
  return text
    .split(/("[^"]+")/u)
    .flatMap((part) =>
      /^"[^"]+"$/u.test(part)
        ? [...pieces(part.slice(1, -1), part.slice(1, -1))]
        : [...pieces(part, null)],
    );
}

/** The words of a name or a shift, compared the same way as typed ones. */
export const keysOf = (text: string) => tokenize(text).map(({ key }) => key);

/**
 * The typed text with some of its words replaced. New words go where the first
 * replaced one stood, or to the end when nothing is replaced.
 */
export function rewrite(
  tokens: readonly Token[],
  replaced: Iterable<number>,
  text: string,
): string {
  const gone = new Set(replaced);
  const at = gone.size > 0 ? Math.min(...gone) : tokens.length;
  let out = "";
  const add = (word: string, glued: boolean) => {
    if (word) out += (out && !glued ? " " : "") + word;
  };
  for (let i = 0; i <= tokens.length; i++) {
    if (i === at) add(text, false);
    const token = tokens[i];
    if (!token || gone.has(i)) continue;
    const { quote } = token;
    if (quote !== null) {
      // A quoted name is several words but one piece of text.
      if (tokens[i - 1]?.quote !== quote) add(`"${quote}"`, false);
    } else add(token.raw, token.glued && !gone.has(i - 1));
  }
  return out;
}

/** Whether one typing slip separates two words, or two in a longer word. */
export function isNear(typed: string, word: string) {
  const limit = Math.min(typed.length, word.length) > 5 ? 2 : 1;
  if (typed.length < 3 || Math.abs(typed.length - word.length) > limit)
    return false;
  let beforeLast: number[] = [];
  let last = Array.from({ length: word.length + 1 }, (_, j) => j);
  for (let i = 1; i <= typed.length; i++) {
    const row = [i];
    for (let j = 1; j <= word.length; j++) {
      const same = typed[i - 1] === word[j - 1];
      let cost = Math.min(
        last[j]! + 1,
        row[j - 1]! + 1,
        last[j - 1]! + (same ? 0 : 1),
      );
      // Two letters the wrong way round are one slip.
      if (
        i > 1 &&
        j > 1 &&
        typed[i - 1] === word[j - 2] &&
        typed[i - 2] === word[j - 1]
      )
        cost = Math.min(cost, beforeLast[j - 2]! + 1);
      row.push(cost);
    }
    beforeLast = last;
    last = row;
  }
  return last[word.length]! <= limit;
}
