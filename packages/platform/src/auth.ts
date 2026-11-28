import './env';
import { ROLES, type JwtClaims, type Role } from '@diva/contracts';
import type { RequestHandler } from 'express';
import { jwtVerify } from 'jose';
import { z } from 'zod';
import { HttpError } from './errors';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireAuth. */
      user?: JwtClaims;
    }
  }
}

const Claims = z.object({
  sub: z.string().min(1),
  name: z.string(),
  role: z.enum(ROLES),
  district: z.string().optional(),
  centreId: z.string().optional(),
});

function secret(): Uint8Array {
  const value = process.env.JWT_SECRET;
  // No built-in fallback: a secret that lives in a public repo would let anyone forge a login.
  if (!value || value.length < 32) {
    throw new HttpError(503, 'UNAVAILABLE', 'JWT_SECRET is not set (at least 32 characters)');
  }
  return new TextEncoder().encode(value);
}

/** requireAuth() accepts any signed-in user; requireAuth('STATE_OFFICER') only those roles. */
export function requireAuth(...roles: Role[]): RequestHandler {
  return async (req, _res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    if (!token) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in first');
    const key = secret();
    let claims: JwtClaims;
    try {
      const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'], requiredClaims: ['exp'] });
      claims = Claims.parse(payload);
    } catch {
      throw new HttpError(401, 'UNAUTHENTICATED', 'The sign-in has expired or is not valid');
    }
    if (roles.length > 0 && !roles.includes(claims.role)) {
      throw new HttpError(403, 'FORBIDDEN', 'Your role cannot do this');
    }
    req.user = claims;
    next();
  };
}
