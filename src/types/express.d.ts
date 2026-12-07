export type UserRole = 'employee' | 'admin';

export interface AuthenticatedUser {
  id: number;
  email: string;
  role: UserRole;
}

//global makes req.user typed everywhere.

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export {};
