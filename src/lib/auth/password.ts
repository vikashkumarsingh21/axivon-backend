import bcrypt from "bcryptjs";
import { AUTH_CONFIG } from "../../config/runtime";

export * from "./password-utils";

const SALT_ROUNDS = AUTH_CONFIG.BCRYPT_SALT_ROUNDS;

export async function hashPassword(password: string): Promise<string> {
  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  return bcrypt.hash(password, salt);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}
