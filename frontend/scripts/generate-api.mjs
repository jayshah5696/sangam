import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@hey-api/openapi-ts'
import * as prettier from 'prettier'

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const contractPath = path.resolve(frontendRoot, '..', 'docs', 'api', 'openapi-baseline.json')
const generatedName = 'zod.gen.ts'
const generatedPath = path.join(frontendRoot, 'src', 'generated', generatedName)
const regenerateHint = 'Run `just generate-api-schemas` and commit the result.'

async function renderSchemas() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sangam-api-schemas-'))
  try {
    await createClient({
      input: contractPath,
      logs: { level: 'silent' },
      output: { path: workDir, header: null },
      plugins: [
        {
          name: 'zod',
          comments: false,
          requests: false,
          responses: false,
          definitions: {
            case: 'camelCase',
            name: '{{name}}Schema',
            types: { infer: { enabled: true, case: 'PascalCase', name: '{{name}}' } },
          },
        },
      ],
    })
    const source = fs.readFileSync(path.join(workDir, generatedName), 'utf8')
    const options = await prettier.resolveConfig(generatedPath)
    return await prettier.format(source, { ...options, filepath: generatedPath })
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}

const rendered = await renderSchemas()

if (process.argv.includes('--check')) {
  const committed = fs.existsSync(generatedPath) ? fs.readFileSync(generatedPath, 'utf8') : ''
  if (committed !== rendered) {
    console.error(`${path.relative(frontendRoot, generatedPath)} is stale relative to the OpenAPI contract.`)
    console.error(regenerateHint)
    process.exit(1)
  }
  console.log('Generated API schemas match the OpenAPI contract.')
} else {
  fs.writeFileSync(generatedPath, rendered)
  console.log(`Wrote ${path.relative(frontendRoot, generatedPath)} from the OpenAPI contract.`)
}
