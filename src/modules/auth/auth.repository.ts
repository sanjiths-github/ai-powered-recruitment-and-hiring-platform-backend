// 1. Authentication persistence helpers deliberately return no public credential data.
import { database } from '../../config/database.js';

export const publicUserSelection = {
  id: true,
  email: true,
  role: true,
  name: true,
  emailVerifiedAt: true,
  createdAt: true,
} as const;

export const authRepository = {
  byEmail(email: string) {
    return database.user.findUnique({ where: { email } });
  },
  current(id: string) {
    return database.user.findUniqueOrThrow({ where: { id }, select: publicUserSelection });
  },
};
