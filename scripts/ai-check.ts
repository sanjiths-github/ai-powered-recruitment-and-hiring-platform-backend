// 1. Optional real-model test reuses llama3.2:3b and validates the requested extraction example.
import { database } from '../src/config/database.js';
import { ollama } from '../src/modules/ai/providers/ollama.provider.js';
import { extractionSchema } from '../src/modules/ai/ai.schema.js';
import { groundedSkills } from '../src/modules/ai/source-validator.js';

try {
  const health = await ollama.health();
  console.log('Ollama health:', health);
  if (!health.available || !health.modelInstalled)
    throw new Error('Configured local model is unavailable.');
  const source = 'Hiring a React developer with Node.js experience.';
  const result = await ollama.generate(
    'Extract only explicitly mentioned skills, with exact evidence.',
    source,
    extractionSchema,
  );
  const skills = await groundedSkills(result.skills, source);
  console.log(
    'Validated extraction:',
    skills.map((skill) => skill.name),
  );
  if (
    skills.length !== 2 ||
    !['React', 'Node.js'].every((name) => skills.some((skill) => skill.name === name))
  ) {
    throw new Error('Extraction did not contain exactly React and Node.js.');
  }
  console.log('Real-model extraction passed: React, Node.js.');
} finally {
  await database.$disconnect();
}
