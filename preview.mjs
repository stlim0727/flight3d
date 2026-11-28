import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

// node preview.mjs <checkout with npm ci> <baseline dist> <style dist> <gable dist>
const [checkout,...dists]=process.argv.slice(2).map(p=>resolve(p));
if(dists.length!==3)throw Error('Supply a checkout and the three dist directories.');
const require=createRequire(resolve(checkout,'package.json'));
const {preview}=await import(pathToFileURL(require.resolve('vite')));
const regions={songdo:[37.38820,126.65464],seongsan:[33.461,126.932]};
const script=readFileSync(new URL('./replay.js',import.meta.url),'utf8');
for(const [i,dist] of dists.entries()) {
  const port=5281+i;
  await preview({root:checkout,configFile:false,build:{outDir:dist},preview:{host:'127.0.0.1',port,strictPort:true},
    plugins:[{name:'approach-verification',configurePreviewServer(server){
      server.middlewares.use((req,res,next)=>{
        const url=new URL(req.url,'http://localhost');
        if(url.pathname==='/replay.js'){res.setHeader('Content-Type','text/javascript');return res.end(script);}
        if(url.pathname!=='/approach')return next();
        const region=url.searchParams.get('region'), altitude=Number(url.searchParams.get('alt')||220);
        if(!Object.hasOwn(regions,region)||![45,100,110,220].includes(altitude)){res.statusCode=400;return res.end('Invalid region or altitude');}
        const [lat,lon]=regions[region];
        const src='/?aircraft=C172&amp;lat='+lat+'&amp;lon='+lon+'&amp;alt='+altitude+'&amp;heading=0&amp;camera=chase&amp;freeze=1';
        res.setHeader('Content-Type','text/html; charset=utf-8');
        res.end('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>송도 · 성산리 접근 경로</title><style>*{box-sizing:border-box}body{margin:0;background:#18212a;color:white;font:15px system-ui}header{padding:8px 16px;display:flex;align-items:center;gap:1rem}button{font:inherit;padding:4px 12px}iframe{display:block;border:0;width:1280px;height:720px;margin:auto}main{overflow:auto}</style><header><span role="status">지도 로딩 중…</span><button onclick="location.reload()">경로 다시 보기</button></header><main><iframe title="C172 접근 비행" src="'+src+'"></iframe></main><script src="/replay.js" defer></script></html>');
      });
    }}]});
  console.log('Serving',dist,port);
}
