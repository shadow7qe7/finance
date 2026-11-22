import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const dependencies = ['hyparquet','fzstd'];
const licenses = await Promise.all(dependencies.map(async name =>
  name + '\n' + await readFile(new URL('../node_modules/'+name+'/LICENSE',import.meta.url),'utf8')));
await build({
  entryPoints:['cloudflare/history/worker.js'],outfile:'web/history-worker.js',
  bundle:true,minify:true,target:'es2022',charset:'utf8',
  banner:{js:'/*!\n' + licenses.join('\n') + '\n*/'},
});
