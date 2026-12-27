// Testing-only utility (PER-599): stands in for GoTrue's OAuth server when
// testing /mcp. Signs ES256 access tokens in the shape GoTrue issues to an
// OAuth client, and holds the public keys a stubbed key fetch should serve.
// mock-session.ts isn't reused because it signs with HS256, which /mcp must
// reject. Never imported from application code.
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type JWTPayload,
} from "jose";

export async function createSigningKey(kid: string) {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const publicJwk: JWK = {
    ...(await exportJWK(publicKey)),
    kid,
    alg: "ES256",
    use: "sig",
  };

  return {
    kid,
    publicJwk,
    // Pass `undefined` for a claim to leave it out.
    signToken(
      claims: JWTPayload,
      header: { kid?: string } = { kid },
    ): Promise<string> {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        aud: "authenticated",
        role: "authenticated",
        client_id: "33333333-3333-3333-3333-333333333333",
        iat: now,
        exp: now + 3600,
        ...claims,
      })
        .setProtectedHeader({ alg: "ES256", typ: "JWT", ...header })
        .sign(privateKey);
    },
  };
}

export type SigningKey = Awaited<ReturnType<typeof createSigningKey>>;
