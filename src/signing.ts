import { createHash, createHmac, randomBytes } from 'node:crypto';

export function hmacHex(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function b64u(buf: Buffer | string): string {
  const b = typeof buf === 'string' ? Buffer.from(buf) : buf;
  return b.toString('base64').replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export function jwtHs256(secret: string, payload: Record<string, unknown>): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const signingInput = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const sig = b64u(createHmac('sha256', secret).update(signingInput).digest());
  return `${signingInput}.${sig}`;
}

export function createScrubberAttestation(args: {
  secret: string;
  rawBody: string;
  engineVersion: string;
  mode: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  return jwtHs256(args.secret, {
    jti: randomBytes(16).toString('hex'),
    iat: now,
    exp: now + 300,
    input_hash: 'x',
    output_hash: sha256Hex(args.rawBody),
    mode: args.mode,
    engine_version: args.engineVersion,
  });
}

export function canonicalScoreString(args: { ref: string; id: string; siteKey: string }): string {
  return `GET\n/api/units/score\nref=${args.ref}\nid=${args.id}\nsite=${args.siteKey}`;
}
