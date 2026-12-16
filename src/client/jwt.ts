import { AuthError } from './errors.js'

/**
 * Read the user IRI (e.g. `/api/users/abc123`) from the `jwt_hp` cookie value (`header.payload`).
 * The payload is only decoded, never verified: the server verifies it on every request. Nothing
 * from the token is logged or returned except the user IRI.
 */
export function readUserIri(jwtHp: string): string {
  const payload = jwtHp.split('.')[1]
  if (!payload) throw new AuthError('Unexpected JWT format in the header/payload cookie.')
  let user: unknown
  try {
    const json = Buffer.from(payload, 'base64url').toString('utf8')
    user = (JSON.parse(json) as { user?: unknown }).user
  } catch {
    throw new AuthError('Could not decode the JWT payload cookie.')
  }
  if (typeof user !== 'string' || !/^\/.+\/users\/[^/]+$/.test(user)) {
    throw new AuthError('The JWT payload does not contain a user IRI.')
  }
  return user
}
