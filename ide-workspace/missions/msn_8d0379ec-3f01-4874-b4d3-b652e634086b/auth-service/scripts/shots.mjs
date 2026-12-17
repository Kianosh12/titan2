import fs from 'node:fs/promises';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
const BASE='http://127.0.0.1:8000';
const DIR='auth-service/evidence/screenshots';
await fs.mkdir(DIR,{recursive:true});
const browser=await puppeteer.launch({args:chromium.args,executablePath:await chromium.executablePath(),headless:'shell'});
const made=[];
for (const w of [360,1280]) for (const [name,route] of [['login','/login'],['register','/register']]) {
  const p=await browser.newPage(); await p.setViewport({width:w,height:800,deviceScaleFactor:1});
  await p.goto(BASE+route,{waitUntil:'networkidle0'});
  const file=`${DIR}/${name}-${w}.png`;
  await p.screenshot({path:file});
  const st=await fs.stat(file); const buf=await fs.readFile(file);
  made.push({file,bytes:st.size,magic:buf.subarray(0,8).toString('hex'),w,h:800});
  await p.close();
}
// error-state capture on login at 360
const p=await browser.newPage(); await p.setViewport({width:360,height:800});
await p.goto(BASE+'/login',{waitUntil:'networkidle0'});
await p.click('button[type=submit]'); await new Promise(r=>setTimeout(r,300));
await p.screenshot({path:`${DIR}/login-error-360.png`});
made.push({file:`${DIR}/login-error-360.png`,bytes:(await fs.stat(`${DIR}/login-error-360.png`)).size});
await p.close();
console.log(JSON.stringify(made,null,1));
await browser.close();
