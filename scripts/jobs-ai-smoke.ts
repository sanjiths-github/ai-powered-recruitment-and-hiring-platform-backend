// 1. Optional live model check uses fictional job text and does not create jobs or AI billing records.
import { database } from '../src/config/database.js';
import { executeAiTask } from '../src/modules/ai/ai.service.js';
const source =
  'Fictional QA company needs a remote Node.js developer to build backend services. Node.js is the required skill. PostgreSQL is preferred. The recruiter will separately confirm salary, location eligibility, experience and benefits.';
let failed = 0;
try {
  for (const kind of [
    'JOB_DESCRIPTION',
    'JOB_IMPROVEMENT',
    'JOB_SKILL_SUGGESTIONS',
    'JOB_SCREENING',
  ]) {
    try {
      const output = await executeAiTask({ kind, input: { source } });
      console.log(`${kind}: passed validated output (${Object.keys(output as object).join(', ')})`);
    } catch (error) {
      failed++;
      console.log(
        `${kind}: failed (${error instanceof Error ? error.message : 'Unknown failure'})`,
      );
    }
  }
} finally {
  await database.$disconnect();
}
process.exitCode = failed ? 1 : 0;
