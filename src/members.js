// Sign-in for people other than the owner. Cloudflare Access signs them in (their email must
// be allowed by the Access policy); Collar, the shared sign-in service, says whether they
// were invited to Dogear and to which spaces. Anyone Access lets in but Collar doesn't know
// gets "not invited".
import { verifyAccessUser } from './lib/access.js';
import { collarUser, CollarUnavailable } from './lib/collar.js';

// -> { email, user } (user null = not invited), or null when the Access token isn't valid.
// Throws CollarUnavailable when Collar can't answer and nothing is cached.
export async function verifyMember(request, env, opts = {}) {
  if (!env.COLLAR || !env.ALLOWED_EMAIL) return null;
  const email = await verifyAccessUser(request, env, opts);
  if (!email || email.length > 254) return null;
  const user = await collarUser(env, email);
  return { email, user };
}

export { CollarUnavailable };
