import { createHash } from "node:crypto";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ALPHABET_MAP = new Map([...ALPHABET].map((char, index) => [char, index]));
const PDA_MARKER = Buffer.from("ProgramDerivedAddress");

export function bs58Encode(bytes) {
  const input = Buffer.from(bytes);
  if (!input.length) return "";
  let zeros = 0;
  while (zeros < input.length && input[zeros] === 0) zeros++;
  const digits = [0];
  for (let i = zeros; i < input.length; i++) {
    let carry = input[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  return "1".repeat(zeros) + digits.reverse().map((digit) => ALPHABET[digit]).join("");
}

export function bs58Decode(value) {
  if (!value) return Buffer.alloc(0);
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  const bytes = [0];
  for (let i = zeros; i < value.length; i++) {
    const digit = ALPHABET_MAP.get(value[i]);
    if (digit == null) throw new Error("Invalid base58 value");
    let carry = digit;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(bytes.reverse())]);
}

function isOnCurve(bytes) {
  try {
    // Reject compressed Edwards points; PDAs must be off-curve.
    const point = Buffer.from(bytes);
    if (point.length !== 32) return false;
    // Use Node's subtle check via attempting to treat as a valid Edwards point.
    // Fallback implementation of the curve equation is unnecessary if we use tweetnacl-free decompression.
    return decompressEd25519(point);
  } catch {
    return false;
  }
}

function decompressEd25519(bytes) {
  // Minimal on-curve check adapted from public-domain ed25519 decompression.
  const p = (1n << 255n) - 19n;
  const d = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
  const I = 19681161376707505956807079304988542015446066515923890162744021073123829784752n; // sqrt(-1)

  function mod(a) {
    const r = a % p;
    return r >= 0n ? r : r + p;
  }
  function pow(base, exp) {
    let result = 1n;
    let b = mod(base);
    let e = exp;
    while (e > 0n) {
      if (e & 1n) result = mod(result * b);
      b = mod(b * b);
      e >>= 1n;
    }
    return result;
  }
  function inv(a) {
    return pow(a, p - 2n);
  }

  const copy = Buffer.from(bytes);
  const sign = copy[31] >> 7;
  copy[31] &= 0x7f;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) + BigInt(copy[i]);
  if (y >= p) return false;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(d * y2 + 1n);
  const v3 = mod(v * v * v);
  const v7 = mod(v3 * v3 * v);
  let x = mod(u * v3 * pow(u * v7, (p - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 === u) {
    // ok
  } else if (vx2 === mod(-u)) {
    x = mod(x * I);
  } else {
    return false;
  }
  if (x === 0n && sign) return false;
  return true;
}

export function findProgramAddress(seeds, programId) {
  const programBytes = typeof programId === "string" ? bs58Decode(programId) : Buffer.from(programId);
  if (programBytes.length !== 32) throw new Error("Invalid program id");
  for (let bump = 255; bump >= 0; bump--) {
    const hash = createHash("sha256")
      .update(Buffer.concat([...seeds.map((seed) => Buffer.from(seed)), Buffer.from([bump]), programBytes, PDA_MARKER]))
      .digest();
    if (!isOnCurve(hash)) return bs58Encode(hash);
  }
  throw new Error("Unable to find program address");
}

export const DEFAULT_PUBKEY = "11111111111111111111111111111111";
