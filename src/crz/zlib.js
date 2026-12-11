// zlib streams through the platform's own CompressionStream ('deflate' is the
// zlib wrapper, which is what .crz entries use). No dependencies: works in
// every current browser and in Node 18+.

async function pump(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

export const inflate = (bytes) => pump(bytes, new DecompressionStream('deflate'));
export const deflate = (bytes) => pump(bytes, new CompressionStream('deflate'));

/** Adler-32, the checksum a .crz directory stores for each unpacked entry. */
export function adler32(bytes) {
  let a = 1, b = 0;
  const n = bytes.length;
  for (let i = 0; i < n;) {
    const end = Math.min(n, i + 3800); // keeps b below 2^32 before the modulo
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}
