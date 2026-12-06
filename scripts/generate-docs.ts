// 1. Keep the checked-in API reference synchronized with runtime Swagger metadata.
import { mkdir, writeFile } from 'node:fs/promises';
import { openapi } from '../src/config/swagger.js';
import { format, resolveConfig } from 'prettier';

await mkdir('docs', { recursive: true });
const serialized = `${JSON.stringify(openapi, null, 2)}\n`;
const formatting = await resolveConfig('.prettierrc');
await writeFile('docs/openapi.json', await format(serialized, { ...formatting, parser: 'json' }));
// JSON syntax is a valid subset of YAML 1.2 and avoids a second serialization dependency.
await writeFile('docs/openapi.yaml', await format(serialized, { ...formatting, parser: 'yaml' }));
const rows = Object.entries(openapi.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(
    ([method, operation]) =>
      `| ${method.toUpperCase()} | \`${path}\` | ${(operation as { summary: string }).summary} |`,
  ),
);
const inventory = `# Implemented API endpoints\n\nAll paths use \`/api/v1\`. The runtime reference is at \`http://localhost:5000/docs\`.\n\n| Method | Path | Purpose |\n| --- | --- | --- |\n${rows.join('\n')}\n`;
await writeFile(
  'docs/api-endpoints.md',
  await format(inventory, { ...formatting, parser: 'markdown' }),
);
console.log(`Generated documentation for ${rows.length} API operations.`);
