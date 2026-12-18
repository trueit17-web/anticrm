import jwt from "jsonwebtoken";
import { prisma } from "../../lib/prisma";
import { verifyPassword } from "../../utils/password";
import { env } from "../../config/env";
import { AuthUser } from "../../types/express";

export class InvalidCredentialsError extends Error {}
export class AccountDisabledError extends Error {}

export async function login(
  username: string,
  password: string,
  meta: { ip: string | null; userAgent: string | null }
) {
  const user = await prisma.user.findUnique({ where: { username } });
  if (!user) {
    throw new InvalidCredentialsError();
  }
  if (!user.active) {
    throw new AccountDisabledError();
  }

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    throw new InvalidCredentialsError();
  }

  // Logging in does not end other sessions: one account may work from several
  // browsers. sessionVersion still changes with the password, role or active
  // flag (users.service.ts), which signs out every one of them.
  const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { branch: true } });

  await prisma.loginEvent.create({
    data: { userId: user.id, ip: meta.ip, userAgent: meta.userAgent },
  });

  const authUser: AuthUser = {
    id: updated.id,
    username: updated.username,
    fullName: updated.fullName,
    role: updated.role,
    branchId: updated.branchId,
    branchName: updated.branch?.name ?? null,
    uiVersion: updated.uiVersion,
  };

  const token = jwt.sign({ id: updated.id, sessionVersion: updated.sessionVersion }, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as jwt.SignOptions["expiresIn"],
  });
  return { token, user: authUser };
}
