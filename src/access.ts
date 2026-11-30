// Cloudflare Access が付ける JWT（Cf-Access-Jwt-Assertion）を検証する。
// edge の Access に加えて Worker でも見ることで、Access の設定漏れや入口の追加があっても素通しにならない（fail closed）。
// https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from 'jose';

export type AccessConfig = {
  /** https://<team>.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN: string;
  /** Access application の Application Audience (AUD) Tag。空なら全部拒否する。 */
  ACCESS_AUD: string;
};

const jwksByTeam = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export async function verifyAccess(req: Request, config: AccessConfig, jwks?: JWTVerifyGetKey): Promise<boolean> {
  if (!config.ACCESS_TEAM_DOMAIN || !config.ACCESS_AUD) return false;
  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return false;
  const issuer = config.ACCESS_TEAM_DOMAIN.replace(/\/$/, '');
  if (!jwks) {
    let set = jwksByTeam.get(issuer);
    if (!set) {
      set = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
      jwksByTeam.set(issuer, set);
    }
    jwks = set;
  }
  try {
    await jwtVerify(token, jwks, { issuer, audience: config.ACCESS_AUD });
    return true;
  } catch {
    return false;
  }
}
