import fs from 'node:fs'
import path from 'node:path'
import {build} from 'esbuild'
const assets={}
for(const f of fs.readdirSync('web',{recursive:true})){
 const src=path.join('web',f)
 if(!fs.statSync(src).isFile())continue
 const ext=path.extname(f).slice(1)
 const type={png:'image/png',html:'text/html; charset=utf-8',js:'application/javascript',css:'text/css',tsv:'text/tab-separated-values'}[ext]
 if(!type)continue
 assets[f==='index.html'?'/':'/'+f.split(path.sep).join('/')]=[type,fs.readFileSync(src,ext==='png'?'base64':'utf8'),ext==='png']
}
fs.writeFileSync('assets.generated.json',JSON.stringify(assets))
await build({entryPoints:['backend.ts'],bundle:true,format:'esm',platform:'browser',outfile:'worker/index.js',target:'es2022'})
