// Sends reminders that are due to people's devices, and tells the app the public half of the key they are signed with.
// Anyone may call it: all it does is send what is already due. Turn "Verify JWT" off, so the database can call it.
type Due = { tag: string; title: string; body: string; endpoint: string; p256dh: string; auth: string }
const env = (globalThis as unknown as { Deno?: { env: { get(k: string): string | undefined }; serve(f: (r: Request) => Promise<Response>): void } }).Deno

const text = new TextEncoder()
const from64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
export const to64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const join = (...p: Uint8Array[]) => { const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { out.set(x, i); i += x.length } return out }
const EC = { name: 'ECDH', namedCurve: 'P-256' }, SIGN = { name: 'ECDSA', namedCurve: 'P-256' }
const raw = (k: JsonWebKey) => join(new Uint8Array([4]), from64(k.x!), from64(k.y!))
async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey('raw', secret as BufferSource, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: info as BufferSource }, key, bytes * 8))
}

/** Encrypts a message so only that browser can read it (RFC 8291). */
export async function seal(message: string, p256dh: string, auth: string, pair?: CryptoKeyPair, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const mine = pair ?? await crypto.subtle.generateKey(EC, true, ['deriveBits']) as CryptoKeyPair, theirs = from64(p256dh)
  const mineRaw = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey))
  const theirKey = await crypto.subtle.importKey('raw', theirs, EC, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirKey }, mine.privateKey, 256))
  const secret = await hkdf(from64(auth), shared, join(text.encode('WebPush: info\0'), theirs, mineRaw), 32)
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, secret, text.encode('Content-Encoding: aes128gcm\0'), 16) as BufferSource, 'AES-GCM', false, ['encrypt'])
  const iv = await hkdf(salt, secret, text.encode('Content-Encoding: nonce\0'), 12)
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, join(text.encode(message), new Uint8Array([2])) as BufferSource)
  return join(salt, new Uint8Array([0, 0, 16, 0, mineRaw.length]), mineRaw, new Uint8Array(sealed))
}

/** Proves who is sending (RFC 8292). */
export async function sign(endpoint: string, jwk: JsonWebKey, about: string, now = Date.now()) {
  const key = await crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'] }, SIGN, false, ['sign'])
  const part = (o: object) => to64(text.encode(JSON.stringify(o)))
  const claim = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 43200, sub: about })}`
  return `vapid t=${claim}.${to64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text.encode(claim)))}, k=${to64(raw(jwk))}`
}

if (env) {
  const url = env.env.get('SUPABASE_URL')!, secret = env.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Object.values(JSON.parse(env.env.get('SUPABASE_SECRET_KEYS') ?? '{}'))[0] as string
  const db = async (path: string, body?: object, more = {}) => {
    const r = await fetch(`${url}/rest/v1/${path}`, { method: body ? 'POST' : 'GET', headers: { apikey: secret, ...secret.startsWith('sb_') ? {} : { authorization: `Bearer ${secret}` }, 'content-type': 'application/json', ...more }, body: body && JSON.stringify(body) })
    if (!r.ok) throw Error(`${path} ${r.status} ${await r.text()}`)
    const t = await r.text(); return t ? JSON.parse(t) : null
  }
  let kept: JsonWebKey | undefined
  const key = async (): Promise<JsonWebKey> => {
    if (kept) return kept
    const read = async () => (await db('planner_push_key?select=jwk'))[0]?.jwk
    kept = await read()
    if (!kept) {
      const pair = await crypto.subtle.generateKey(SIGN, true, ['sign', 'verify']) as CryptoKeyPair
      await db('planner_push_key', { jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) }, { prefer: 'resolution=ignore-duplicates' })
      kept = await read()
    }
    return kept!
  }
  const send = async (d: Due, jwk: JsonWebKey) => {
    const r = await fetch(d.endpoint, { method: 'POST', body: await seal(JSON.stringify({ tag: d.tag, title: d.title, body: d.body }), d.p256dh, d.auth) as BodyInit,
      headers: { authorization: await sign(d.endpoint, jwk, url), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '3600', urgency: 'high' } })
    if (r.status === 404 || r.status === 410) await db('rpc/planner_gone', { endpoint: d.endpoint })
    else if (!r.ok) console.error('Not delivered', new URL(d.endpoint).host, r.status, await r.text())
  }
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' }
  env.serve(async req => {
    if (req.method === 'OPTIONS') return new Response('{}', { headers })
    try {
      const jwk = await key()
      if ((await req.json().catch(() => ({}))).send) for (const r of await Promise.allSettled((await db('rpc/planner_due', {}) as Due[]).map(d => send(d, jwk)))) if (r.status === 'rejected') console.error(r.reason)
      return new Response(JSON.stringify({ key: to64(raw(jwk)) }), { headers })
    } catch (e) { console.error(e); return new Response('{}', { status: 500, headers }) }
  })
}
