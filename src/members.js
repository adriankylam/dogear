// Sign-in for people other than the owner. Cloudflare Access signs them in (their email must
// be allowed by the Access policy); Collar, the shared sign-in service, says whether they
// were invited to Dogear and to which spaces. Anyone Access lets in but Collar doesn't know
// gets "not invited".
import { verifyAccess } from './lib/access.js';
import { collarUser, CollarUnavailable } from './lib/collar.js';

function tokenEmail(request) {
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    return email && email.length <= 254 ? email : null;
  } catch { return null; }
}

// -> { email, user } (user null = not invited), or null when the Access token isn't valid.
// The email is read from the token first, then the whole token (signature, audience, issuer,
// expiry) is checked by the shared kit with that email as the one allowed.
// Throws CollarUnavailable when Collar can't answer and nothing is cached.
export async function verifyMember(request, env, opts = {}) {
  if (!env.COLLAR || !env.ALLOWED_EMAIL) return null;
  const email = tokenEmail(request);
  if (!email) return null;
  const ok = await verifyAccess(request, { ...env, ALLOWED_EMAIL: email, SERVICE_TOKEN_ID: '' }, opts);
  if (ok !== email) return null;
  const user = await collarUser(env, email);
  return { email, user };
}

export { CollarUnavailable };
