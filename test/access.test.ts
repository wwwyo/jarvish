import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { beforeAll, describe, expect, test } from 'vitest';
import { type AccessConfig, verifyAccess } from '../src/access.ts';

const config: AccessConfig = { ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com', ACCESS_AUD: 'aud-tag' };

let privateKey: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256' }] });
});

function sign(claims: { iss?: string; aud?: string }) {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(claims.iss ?? config.ACCESS_TEAM_DOMAIN)
    .setAudience(claims.aud ?? config.ACCESS_AUD)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
}

function request(token?: string) {
  return new Request('https://jarvish.example/', {
    headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {},
  });
}

describe('verifyAccess', () => {
  test('accepts a token for this team and application', async () => {
    expect(await verifyAccess(request(await sign({})), config, jwks)).toBe(true);
  });

  test('accepts a team domain written with a trailing slash', async () => {
    const withSlash = { ...config, ACCESS_TEAM_DOMAIN: `${config.ACCESS_TEAM_DOMAIN}/` };
    expect(await verifyAccess(request(await sign({})), withSlash, jwks)).toBe(true);
  });

  test('refuses a missing token, another audience or another issuer', async () => {
    expect(await verifyAccess(request(), config, jwks)).toBe(false);
    expect(await verifyAccess(request(await sign({ aud: 'other' })), config, jwks)).toBe(false);
    expect(await verifyAccess(request(await sign({ iss: 'https://evil.example' })), config, jwks)).toBe(false);
  });

  test('refuses everything while ACCESS_AUD is empty (fail closed)', async () => {
    expect(await verifyAccess(request(await sign({})), { ...config, ACCESS_AUD: '' }, jwks)).toBe(false);
  });
});
