/**
 * Saving a game: helpers for the versioned snapshots `World.save()` makes and `World.load()`
 * reads back (see world.ts for what's in one).
 *
 * In memory a save is plain data with typed arrays, which structured clone (postMessage,
 * IndexedDB) copies exactly. As a file it's JSON, written by `encodeSave`: typed arrays become
 * base64 of their bytes and -0 is kept, so a loaded game carries on bit for bit.
 */

/** The save format's version. Bump it when the format changes, and teach `World.load` the old one or refuse it. */
export const SAVE_VERSION = 1;

type Typed = Float64Array | Int32Array | Uint8Array | Int8Array;

const TYPED: Record<string, new (buffer: ArrayBuffer) => Typed> = {
  f64: Float64Array,
  i32: Int32Array,
  u8: Uint8Array,
  i8: Int8Array,
};

function tagOf(v: Typed): string {
  if (v instanceof Float64Array) return "f64";
  if (v instanceof Int32Array) return "i32";
  if (v instanceof Uint8Array) return "u8";
  return "i8";
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63]! : "=";
    out += i + 2 < bytes.length ? B64[n & 63]! : "=";
  }
  return out;
}

function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    let n = 0;
    for (let k = 0; k < 4; k++) {
      const ch = clean[i + k];
      const v = ch === undefined ? 0 : B64.indexOf(ch);
      if (v < 0) throw new Error("bad base64 in save");
      n = (n << 6) | v;
    }
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** A save as JSON text, exact (see the file comment). */
export function encodeSave(save: unknown): string {
  return JSON.stringify(save, function (this: unknown, _key, value: unknown) {
    if (ArrayBuffer.isView(value)) {
      const v = value as Typed;
      return { $typed: tagOf(v), data: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    }
    if (typeof value === "number" && Object.is(value, -0)) return { $num: "-0" };
    if (typeof value === "number" && !Number.isFinite(value)) return { $num: String(value) };
    return value;
  });
}

/** Reads back what `encodeSave` wrote. Throws on text that isn't one. */
export function decodeSave(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const o = value as Record<string, unknown>;
      if (typeof o.$typed === "string" && typeof o.data === "string") {
        const ctor = TYPED[o.$typed];
        if (!ctor) throw new Error(`bad array type ${o.$typed} in save`);
        const bytes = fromBase64(o.data);
        return new ctor(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      }
      if (typeof o.$num === "string") return Number(o.$num);
    }
    return value;
  });
}

/** A deep copy of plain data (objects, arrays, numbers, strings, typed arrays), keeping -0. */
export function clonePlain<T>(v: T): T {
  if (Array.isArray(v)) return v.map(clonePlain) as T;
  if (ArrayBuffer.isView(v)) return (v as unknown as Typed).slice() as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = clonePlain(x);
    return out as T;
  }
  return v;
}
