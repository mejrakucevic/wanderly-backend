import { createHash, randomBytes } from 'node:crypto';

/** 32 random bytes as base64url (43 characters), for invite links. Shown once, never stored. */
export const createSecretToken = () => randomBytes(32).toString('base64url');
/** What the database keeps instead of the token: its SHA-256 in hex. */
export const hashSecretToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const SECRET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
