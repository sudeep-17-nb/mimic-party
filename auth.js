import jwt from 'jsonwebtoken';
import { config } from './config.js';

export const signToken = (payload, expiresIn) =>
  jwt.sign(payload, config.jwtSecret, { algorithm: 'HS256', expiresIn });

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  try { return jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }); } catch { return null; }
}

export const bearer = (req) => {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
};

/** Backend-enforced RBAC: every /api/admin/* route passes through here. */
export function requireAdmin(req, res, next) {
  const p = verifyToken(bearer(req));
  if (!p || p.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  req.user = p;
  next();
}
