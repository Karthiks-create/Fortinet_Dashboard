/** Scheduled updates: shows the plan, or runs the jobs that are due once the schedule is switched on. Paid jobs need their own approval (lib/refresh-schedule.ts). */
import dotenv from 'dotenv';

async function main() {
  dotenv.config({ path: ['.env.shared.local', '.env.local'], quiet: true } as dotenv.DotenvConfigOptions);
  const { readPlan, runDueJobs } = await import('../lib/refresh-schedule'); const command = process.argv[2];
  if (command === 'plan') { for (const job of await readPlan()) console.log(`${job.state.padEnd(15)} next ${job.next.slice(0, 16).replace('T', ' ')} UTC  last success ${job.lastSuccess?.slice(0, 16).replace('T', ' ') ?? 'never'.padEnd(16)}  ${job.title}${job.paid ? `, ${job.reports.length} reports chosen, up to ${job.maximumUnits} units each time` : ''}`); return; }
  if (command === 'run') { const { busy, results } = await runDueJobs(); if (busy) { console.log('Another run is in progress.'); return; } for (const item of results) console.log(`${item.ok ? 'done  ' : 'FAILED'} ${item.id}: ${item.result}`); if (!results.length) console.log('Nothing is due.'); if (results.some(item => !item.ok)) process.exitCode = 1; return; }
  console.log('npm run refresh -- <command>\n  plan    show every job, its next time and its highest cost; makes no request to a provider\n  run     run the jobs that are due (needs DATA_REFRESH_SCHEDULE_ENABLED=true and the shared storage)');
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Failed.'); process.exitCode = 1; });
