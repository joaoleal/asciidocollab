import 'fastify';

declare module 'fastify' {
  interface Session {
    userId?: string;
    /**
     * True once the email address is known to be verified, which nothing takes back. Anything else means
     * ask the stored user. Administrator rights can be taken away, so they are never kept here.
     */
    emailVerified?: boolean;
  }
}
