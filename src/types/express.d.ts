export interface AuthenticatedUser {
  id: number;
  email: string;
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
