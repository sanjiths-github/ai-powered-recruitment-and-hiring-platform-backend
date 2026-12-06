import type { Role } from '@prisma/client';

export interface Actor {
  id: string;
  role: Role;
  sessionId: string;
  emailVerified: boolean;
}

declare global {
  namespace Express {
    interface Request {
      actor?: Actor;
      requestId: string;
    }
  }
}
