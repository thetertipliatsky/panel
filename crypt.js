// Контейнер шифру NLPN1: перевірка, розшифрування, розпакування (розділ 2 договору).

const K = new Uint32Array([
 0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
 0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
 0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
 0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);

// Потік SHA-256(key || лічильник) синхронно: crypto.subtle.digest на кожен блок надто повільний.
function xorStream(key32, data) {
  const kv = new DataView(key32.buffer, key32.byteOffset, 32);
  const W = new Uint32Array(64), out = new Uint8Array(data.length);
  const r = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0, block = 0; off < data.length; off += 32, block++) {
    for (let i = 0; i < 8; i++) W[i] = kv.getUint32(i * 4);
    W[8] = block >>> 0; W[9] = 0x80000000; W.fill(0, 10, 15); W[15] = 288;
    for (let i = 16; i < 64; i++) {
      const s0 = r(W[i-15],7) ^ r(W[i-15],18) ^ (W[i-15] >>> 3);
      const s1 = r(W[i-2],17) ^ r(W[i-2],19) ^ (W[i-2] >>> 10);
      W[i] = W[i-16] + s0 + W[i-7] + s1;
    }
    let a=0x6a09e667,b=0xbb67ae85,c=0x3c6ef372,d=0xa54ff53a,e=0x510e527f,f=0x9b05688c,g=0x1f83d9ab,h=0x5be0cd19;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (r(e,6)^r(e,11)^r(e,25)) + ((e&f)^(~e&g)) + K[i] + W[i]) | 0;
      const t2 = ((r(a,2)^r(a,13)^r(a,22)) + ((a&b)^(a&c)^(b&c))) | 0;
      h=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
    }
    const H = [a+0x6a09e667,b+0xbb67ae85,c+0x3c6ef372,d+0xa54ff53a,e+0x510e527f,f+0x9b05688c,g+0x1f83d9ab,h+0x5be0cd19];
    const n = Math.min(32, data.length - off);
    for (let j = 0; j < n; j++) out[off+j] = data[off+j] ^ ((H[j>>2] >>> (24 - 8*(j&3))) & 255);
  }
  return out;
}

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

// Повертає { flags, data }; кидає Error('format') або Error('auth').
async function openContainer(file, password) {
  const te = new TextEncoder();
  if (file.length < 54 || file.length > 1048576 || String.fromCharCode(...file.subarray(0, 5)) !== 'NLPN1' || file[5] > 1)
    throw new Error('format');
  const pw = te.encode(password), nonce = file.subarray(6, 22);
  const label = s => new Uint8Array([...te.encode(s), ...nonce]);
  const body = file.subarray(0, file.length - 32), tag = file.subarray(file.length - 32);
  const mac = await hmac(await hmac(pw, label('nlpn-mac')), body);
  let diff = 0; for (let i = 0; i < 32; i++) diff |= mac[i] ^ tag[i];
  if (diff) throw new Error('auth');
  return { flags: file[5], data: xorStream(await hmac(pw, label('nlpn-enc')), body.subarray(22)) };
}

async function gunzip(data) {
  const s = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// b64url без "="; кидає Error('format').
function b64urlDecode(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1 || text.length > 1398102) throw new Error('format');
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlEncode(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

if (typeof module !== 'undefined') module.exports = { xorStream, hmac, openContainer, gunzip, b64urlDecode, b64urlEncode };
