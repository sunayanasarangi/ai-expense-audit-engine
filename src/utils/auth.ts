import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';

const scryptAsync = promisify(scrypt);
/*if JWT_SECRET is ever missing from .env, it throws an explicit, descriptive error
 *rather than passing undefined into TextEncoder
 */
const getSecretKey = () => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not defined in environment variables');
  }
  return new TextEncoder().encode(process.env.JWT_SECRET);
};

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  /*promisify(scrypt): scryptAsync returns Promise<unknown> or Promise<Buffer>
   *—cast or type the resolved buffer
   */
  const derivedKey = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derivedKey.toString('hex')}`;
}

export async function verifyPassword(
  password: string,
  hashedPassword: string
): Promise<boolean> {
  const [salt, keyHex] = hashedPassword.split(':');
  //This check narrows both variables to string and prevent runtime errors due to string | undefined
  if (!salt || !keyHex) {
    return false;
  }
  const keyBuffer = Buffer.from(keyHex, 'hex');
  /*promisify(scrypt): scryptAsync returns Promise<unknown> or Promise<Buffer>
   *cast or type the resolved buffer
   */
  const derivedKey = (await scryptAsync(password, salt, 64)) as Buffer;
  return keyBuffer.length !== derivedKey.length
    ? false
    : timingSafeEqual(keyBuffer, derivedKey);
}

export async function signToken(payload: {
  sub: string;
  email: string;
  role: 'employee' | 'admin';
}): Promise<string> {
  const header = {
    alg: 'HS256',
    typ: 'JWT',
  };

  return await new SignJWT(payload)
    .setProtectedHeader(header)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(getSecretKey());
}

export async function verifyToken(token: string): Promise<JWTPayload> {
  const { payload } = await jwtVerify(token, getSecretKey());
  return payload;
}
