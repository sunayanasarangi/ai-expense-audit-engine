//requireAuth Middleware to lock down /expenses routes so every expense belongs to the authenticated user:

import { type RequestHandler } from 'express';
import { verifyToken } from '../utils/auth.js';
import type { UserRole } from '../types/express.js';

export const requireAuth: RequestHandler = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  //this check narrows authHeader for typescript strict mode
  if (!authHeader || !authHeader.startsWith('Bearer '))
    return res.status(401).json({ error: 'Authorization token required' });

  // Separation of concerns: verifyToken() in utils stays a pure crypto helper that
  // throws (in other words raises an exception / rejects when something goes wrong) on
  // invalid/expired JWTs, while this HTTP middleware translates those errors into a 401 response.

  //Bearer eyJhbGciOiJIUzI1NiJ9... slice(7) strips off the first 7 character and returns the token
  const token = authHeader.slice(7);

  //Guard narrows token string|undefined to string
  if (!token)
    return res.status(401).json({ error: 'Authorization token required' });

  try {
    //because of the !token guard above, typescript knows token is strictly string
    const payload = await verifyToken(token);
    if (
      !payload.sub ||
      typeof payload.email !== 'string' ||
      (payload.role != 'employee' && payload.role != 'admin')
    )
      return res.status(401).json({ error: 'Invalid token payload' });
    req.user = {
      //converts payload.sub back into a numeric id (Number(payload.sub))
      id: Number(payload.sub),
      email: payload.email,
      role: payload.role as 'employee' | 'admin',
    };
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

export function requireRole(...allowedRoles: UserRole[]): RequestHandler {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(403).json({ error: 'Authentication required' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Forbidden: insufficient role' });
    }
    next();
  };
}
