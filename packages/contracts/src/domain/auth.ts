import { z } from 'zod';

/**
 * Page-level authentication state at collection time.
 *
 * This is an environment fact used for provenance: it lets analytics separate
 * listings visible anonymously from listings visible to a signed-in user. It
 * is never a credential and must not be derived from cookies or tokens.
 */
export const AuthStateSchema = z.enum(['authenticated', 'anonymous', 'unknown']);

export type AuthState = z.infer<typeof AuthStateSchema>;
