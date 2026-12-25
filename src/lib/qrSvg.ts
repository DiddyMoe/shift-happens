/**
 * Pure TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M,
 * Versions 1 through 14) returning crisp vector SVG paths with a 4-module quiet zone.
 */

interface VersionSpec {
  readonly version: number;
  readonly ecPerBlock: number;
  /** [blockCount, dataCodewordsPerBlock] groups */
  readonly groups: readonly (readonly [number, number])[];
  readonly align: readonly number[];
}

// ISO/IEC 18004 Table 9 (Error Correction Level M) & Annex E alignment coordinates.
const SPECS: readonly VersionSpec[] = [
  { version: 1, ecPerBlock: 10, groups: [[1, 16]], align: [] },
  { version: 2, ecPerBlock: 16, groups: [[1, 28]], align: [6, 18] },
  { version: 3, ecPerBlock: 26, groups: [[1, 44]], align: [6, 22] },
  { version: 4, ecPerBlock: 18, groups: [[2, 32]], align: [6, 26] },
  { version: 5, ecPerBlock: 24, groups: [[2, 43]], align: [6, 30] },
  { version: 6, ecPerBlock: 16, groups: [[4, 27]], align: [6, 34] },
  { version: 7, ecPerBlock: 18, groups: [[4, 31]], align: [6, 22, 38] },
  {
    version: 8,
    ecPerBlock: 22,
    groups: [
      [2, 38],
      [2, 39],
    ],
    align: [6, 24, 42],
  },
  {
    version: 9,
    ecPerBlock: 22,
    groups: [
      [3, 36],
      [2, 37],
    ],
    align: [6, 26, 46],
  },
  {
    version: 10,
    ecPerBlock: 26,
    groups: [
      [4, 43],
      [1, 44],
    ],
    align: [6, 28, 50],
  },
  {
    version: 11,
    ecPerBlock: 30,
    groups: [
      [1, 50],
      [4, 51],
    ],
    align: [6, 30, 54],
  },
  {
    version: 12,
    ecPerBlock: 22,
    groups: [
      [6, 36],
      [2, 37],
    ],
    align: [6, 32, 58],
  },
  {
    version: 13,
    ecPerBlock: 22,
    groups: [
      [8, 37],
      [1, 38],
    ],
    align: [6, 34, 62],
  },
  {
    version: 14,
    ecPerBlock: 24,
    groups: [
      [4, 40],
      [5, 41],
    ],
    align: [6, 26, 46, 66],
  },
];

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
}

function gfMul(a: number, b: number) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ res[0]!;
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    for (let i = 0; i < ecCount; i++) {
      res[i] = res[i]! ^ gfMul(gen[i + 1]!, factor);
    }
  }
  return res;
}

function totalDataCodewords(spec: VersionSpec) {
  return spec.groups.reduce((sum, [count, cw]) => sum + count * cw, 0);
}

function chooseSpec(byteLength: number): VersionSpec | null {
  for (const spec of SPECS) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const capacityBits = totalDataCodewords(spec) * 8;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= capacityBits) return spec;
  }
  return null;
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const capacity = totalDataCodewords(spec);
  const bits: number[] = [];
  const pushBits = (value: number, width: number) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  // Mode 0100 = Byte
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = capacity * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(capacity);
  const writtenBytes = bits.length / 8;
  for (let i = 0; i < writtenBytes; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]!;
    data[i] = byte;
  }
  const pad = [0xec, 0x11];
  for (let i = writtenBytes; i < capacity; i++) {
    data[i] = pad[(i - writtenBytes) % 2]!;
  }

  // Split blocks, compute RS ECC, and interleave.
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  let maxDataLen = 0;
  for (const [count, len] of spec.groups) {
    maxDataLen = Math.max(maxDataLen, len);
    for (let i = 0; i < count; i++) {
      const slice = data.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }
  }
  const out: number[] = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]!);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) out.push(block[i]!);
  }
  return Uint8Array.from(out);
}

function bchFormatBits(mask: number): number {
  // Error Correction Level M = 00
  const data = mask & 0b111;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if (rem & (1 << i)) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function maskMatches(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

export interface QrMatrix {
  readonly size: number;
  readonly modules: readonly boolean[];
  readonly path: string;
}

function buildMatrix(spec: VersionSpec, codewords: Uint8Array): QrMatrix {
  const n = spec.version * 4 + 17;
  const fixed = new Uint8Array(n * n);
  const dark = new Uint8Array(n * n);
  const setFn = (r: number, c: number, val: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    fixed[r * n + c] = 1;
    dark[r * n + c] = val ? 1 : 0;
  };

  // Finder patterns + 1px white separators
  const placeFinder = (tr: number, tc: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr;
        const c = tc + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const border = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const outer = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, !border && (outer || center));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (fixed[ar * n + ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const val = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(ar + dr, ac + dc, val);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Dark module & reserve format areas
  setFn(4 * spec.version + 9, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (!fixed[8 * n + i]) setFn(8, i, false);
    if (!fixed[i * n + 8]) setFn(i, 8, false);
  }
  for (let i = n - 8; i < n; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }

  // Version info for v7+
  if (spec.version >= 7) {
    const vBits = bchVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  // Place data bits in 2-column upward/downward zigzag
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (fixed[r * n + c]) continue;
        let bit = false;
        if (bitIndex < totalBits) {
          bit =
            ((codewords[bitIndex >>> 3]! >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        dark[r * n + c] = bit ? 1 : 0;
      }
    }
  }

  // Evaluate 8 masks and pick the lowest penalty score
  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = new Uint8Array(n * n);
  for (let mask = 0; mask < 8; mask++) {
    const cand = dark.slice();
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!fixed[r * n + c] && maskMatches(mask, r, c)) {
          cand[r * n + c] = cand[r * n + c]! ^ 1;
        }
      }
    }
    const fmt = bchFormatBits(mask);
    const fmtBit = (i: number) => ((fmt >>> i) & 1) as 0 | 1;
    // Top-left format strip
    for (let i = 0; i <= 5; i++) cand[8 * n + i] = fmtBit(14 - i);
    cand[8 * n + 7] = fmtBit(8);
    cand[8 * n + 8] = fmtBit(7);
    cand[7 * n + 8] = fmtBit(6);
    for (let i = 0; i <= 5; i++) cand[(5 - i) * n + 8] = fmtBit(5 - i);
    // Split bottom-left & top-right format strip
    for (let i = 0; i <= 6; i++) cand[(n - 1 - i) * n + 8] = fmtBit(14 - i);
    for (let i = 0; i <= 7; i++) cand[8 * n + (n - 8 + i)] = fmtBit(7 - i);

    const score = penalty(cand, n);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestGrid = cand;
    }
  }
  void bestMask;

  // Build compact SVG path with 4-module quiet zone
  const quiet = 4;
  const parts: string[] = [];
  const modules: boolean[] = Array.from({ length: n * n }, () => false);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const on = bestGrid[r * n + c] === 1;
      modules[r * n + c] = on;
      if (on) parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
    }
  }
  return { size: n + quiet * 2, modules, path: parts.join("") };
}

function penalty(grid: Uint8Array, n: number): number {
  let score = 0;
  // Rule 1: adjacent runs >= 5
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r * n + c] === grid[r * n + c - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r * n + c] === grid[(r - 1) * n + c]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r * n + c]!;
      if (
        v === grid[r * n + c + 1] &&
        v === grid[(r + 1) * n + c] &&
        v === grid[(r + 1) * n + c + 1]
      ) {
        score += 3;
      }
    }
  }
  // Rule 4: dark ratio balance
  let darkCount = 0;
  for (const v of grid) darkCount += v;
  const k = Math.floor(Math.abs((darkCount * 100) / (n * n) - 50) / 5);
  score += k * 10;
  return score;
}

/** Encodes UTF-8 text into a scannable Level-M QR code matrix and SVG path. */
export function encodeQr(text: string): QrMatrix | null {
  const bytes = new TextEncoder().encode(text);
  const spec = chooseSpec(bytes.length);
  if (!spec) return null;
  const codewords = encodeCodewords(bytes, spec);
  return buildMatrix(spec, codewords);
}
