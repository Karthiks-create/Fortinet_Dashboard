import { productionProblems } from './production-checks';
import { productionMode } from './persistent-data';
import { markServerStopping } from './shutdown';

export async function startServer() {
  // Next.js finishes the requests in progress and then exits; this only stops new paid requests from starting.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => markServerStopping());
  if (!productionMode()) return;
  const { blocking, advisory } = await productionProblems();
  for (const item of blocking) console.error(`[startup] ${item}`);
  for (const item of advisory) console.warn(`[startup] ${item}`);
}
