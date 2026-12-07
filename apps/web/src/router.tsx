import { createRootRoute, createRoute, createRouter, Outlet, Link } from '@tanstack/react-router';
import { AppShell } from './components/AppShell.js';
import { SessionsPage } from './pages/SessionsPage.js';
import { SessionPage } from './pages/SessionPage.js';
import { LabsPage } from './pages/LabsPage.js';
import { NotFoundPage } from './pages/NotFoundPage.js';
import { InstructorOverviewPage } from './pages/InstructorOverviewPage.js';
import { InstructorLabsPage } from './pages/InstructorLabsPage.js';
import { InstructorLabAnalyticsPage } from './pages/InstructorLabAnalyticsPage.js';
import { InstructorMistakesPage } from './pages/InstructorMistakesPage.js';
import { InstructorStudentPage } from './pages/InstructorStudentPage.js';
import { InstructorHelpPage } from './pages/InstructorHelpPage.js';

/**
 * The routes.
 *
 * The dashboard has two areas. The student area has the list of sessions, one
 * session, and the lab catalogue. The instructor area has the class
 * overview, the labs, one lab's analytics, that lab's common mistakes, one
 * student, and the help-request queue. The shell wraps all of them.
 */

/** The root route. */
const rootRoute = createRootRoute({
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
  notFoundComponent: NotFoundPage,
});

/** The sessions list. */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: SessionsPage,
});

/** One session. */
const sessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions/$sessionId',
  component: SessionRouteComponent,
});

/** The lab catalogue. */
const labsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/labs',
  component: LabsPage,
});

// -- The instructor area -----------------------------------------------------

/** The class overview. */
const instructorOverviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/instructor',
  component: InstructorOverviewPage,
});

/** The instructor's lab list. */
const instructorLabsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/instructor/labs',
  component: InstructorLabsPage,
});

/** The analytics for one lab. */
export const instructorLabAnalyticsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/instructor/labs/$labId/analytics',
  component: InstructorLabAnalyticsPage,
});

/** The common mistakes for one lab. */
export const instructorMistakesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/instructor/labs/$labId/mistakes',
  component: InstructorMistakesPage,
});

/** One student in detail. */
export const instructorStudentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/instructor/students/$studentId',
  component: InstructorStudentPage,
});

/** The help-request queue. */
const instructorHelpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/instructor/help',
  component: InstructorHelpPage,
});

/** The router. */
export const router = createRouter({
  routeTree: rootRoute.addChildren([
    indexRoute,
    sessionRoute,
    labsRoute,
    instructorOverviewRoute,
    instructorLabsRoute,
    instructorLabAnalyticsRoute,
    instructorMistakesRoute,
    instructorStudentRoute,
    instructorHelpRoute,
  ]),
  defaultNotFoundComponent: NotFoundPage,
});

/** Declares the module's types to the router. */
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

/** Reads the session id from the route and renders the page. */
function SessionRouteComponent(): JSX.Element {
  const { sessionId } = sessionRoute.useParams();
  return <SessionPage sessionId={sessionId} />;
}

/** A link used by the not-found page. */
export { Link };
