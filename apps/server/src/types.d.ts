import 'fastify';

/**
 * Module augmentation for Fastify route configuration.
 *
 * Routes opt out of authentication with `config: { auth: false }`. Declaring
 * the key here means TypeScript accepts it and the auth hook can read it
 * without a cast.
 */
declare module 'fastify' {
  interface FastifyContextConfig {
    /** When false, the route is reachable without a bearer token. */
    auth?: boolean;
  }
}
