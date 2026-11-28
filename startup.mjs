import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
const root = resolve(process.argv[2]);
const { withBrowserSession } = await import(pathToFileURL(resolve(root,'scripts/lib/browserHarness.mjs')));
const ports = { base: 5391, final: 5392 };
const regions = { seongsan: [33.461,126.932], songdo: [37.38820,126.65464] };
const rows = [];
await withBrowserSession({startVite:false,width:1280,height:720,timeoutMs:60000}, async s => {
  for (const [region,[lat,lon]] of Object.entries(regions)) for (const stage of ['base','final','final','base','base','final','final','base']) {
    const t0 = Date.now();
    await s.send('Page.navigate',{url:`http://127.0.0.1:${ports[stage]}/?aircraft=C172&lat=${lat}&lon=${lon}&alt=220&heading=0&camera=chase&freeze=1`});
    await s.send('Page.bringToFront');
    let n=0; for(;n<240&&!await s.evaluate('Boolean(window.sim?.startupReady)');n++) await s.delay(250);
    const ms = Date.now()-t0; rows.push({region,stage,ms}); console.log(region,stage,(ms/1000).toFixed(1));
  }
});
await writeFile('out/startup-recheck.json', JSON.stringify(rows));
