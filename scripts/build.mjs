import { build } from 'esbuild'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
rmSync('dist', { recursive: true, force: true })
rmSync('build-tests', { recursive: true, force: true })
mkdirSync('dist')
mkdirSync('build-tests')
const common = { bundle: true, logLevel: 'warning', legalComments: 'eof', target: 'es2023' }
await Promise.all([
  build({
    ...common,
    entryPoints: ['src/main.ts', 'src/preload.ts'],
    outdir: 'dist',
    platform: 'node',
    external: ['electron'],
    outExtension: { '.js': '.cjs' },
  }),
  build({ ...common, entryPoints: ['src/ui.ts'], outfile: 'dist/ui.js', platform: 'browser' }),
  ...readdirSync('tests')
    .filter((s) => s.endsWith('.test.ts'))
    .map((name) =>
      build({
        ...common,
        entryPoints: ['tests/' + name],
        outfile: 'build-tests/' + name.slice(0, -3) + '.cjs',
        platform: 'node',
      }),
    ),
])
