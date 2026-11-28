import { LoginBody, type JwtClaims } from '@diva/contracts';
import { createApp, HttpError, log } from '@diva/platform';
import { SignJWT } from 'jose';
import type { LoginAttempts } from './attempts';
import { hashPassword, verifyPassword } from './passwords';
import type { User } from './users';

const TOKEN_LIFETIME = '8h';

export function createIdentityApp({
  findUser,
  secret,
  attempts,
}: {
  findUser: (username: string) => Promise<User | undefined>;
  secret: string;
  /** Left out only by tests that are not about the sign-in limit. */
  attempts?: LoginAttempts;
}) {
  const app = createApp('identity');
  const key = new TextEncoder().encode(secret);
  // Checked when the username is unknown, so both failures take the same time.
  const noSuchUser = hashPassword('no such user');

  app.post('/auth/login', async (req, res) => {
    const { username, password } = LoginBody.parse(req.body);
    // Same answer whether the name exists or not.
    const wait = (await attempts?.start(username)) ?? 0;
    if (wait > 0) {
      res.setHeader('retry-after', String(wait));
      throw new HttpError(429, 'RATE_LIMITED', `Too many wrong passwords; try again in ${wait} s`);
    }
    const user = await findUser(username);
    const valid = await verifyPassword(password, user?.passwordHash ?? (await noSuchUser));
    if (!user || !valid) {
      log('identity').warn('login refused');
      throw new HttpError(401, 'UNAUTHENTICATED', 'Wrong username or password');
    }
    await attempts?.succeeded(username);
    const claims: JwtClaims = {
      sub: user.id,
      name: user.name,
      role: user.role,
      ...(user.district ? { district: user.district } : {}),
      ...(user.centreId ? { centreId: user.centreId } : {}),
    };
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime(TOKEN_LIFETIME)
      .sign(key);
    log('identity').info('login', { user: user.id, role: user.role });
    res.json({ token, user: claims });
  });

  return app;
}
