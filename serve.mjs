import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
// node serve.mjs <checkout with node_modules> <base-dist> <final-dist>
const [checkout,...dists]=process.argv.slice(2).map(p=>resolve(p));
const require=createRequire(resolve(checkout,'package.json'));
const {preview}=await import(pathToFileURL(require.resolve('vite')));
for(const [i,dist] of dists.entries()) {
  const port=5391+i;
  await preview({root:checkout,configFile:false,build:{outDir:dist},preview:{host:'127.0.0.1',port,strictPort:true}});
  console.log('Serving',dist,port);
}
