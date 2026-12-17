import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
const url = process.env.TARGET_URL || 'http://127.0.0.1:8099/signup-fa.html';
const browser = await puppeteer.launch({args: chromium.args, executablePath: await chromium.executablePath(), headless: true});
const page = await browser.newPage();
const requests = []; const consoleErrors = [];
page.on('request', r => requests.push({url: r.url(), type: r.resourceType()}));
page.on('console', m => { if (m.type()==='error') consoleErrors.push(m.text()); });
await page.setViewport({width:1280, height:900});
await page.goto(url, {waitUntil:'networkidle0'});

const static_ = await page.evaluate(() => {
  const toHsl = (rgb) => { const m = rgb.match(/\d+/g).map(Number).slice(0,3).map(v=>v/255);
    const mxc=Math.max(...m), mnc=Math.min(...m), l=(mxc+mnc)/2, d=mxc-mnc;
    let h=0,s=0; if(d!==0){ s=l>0.5? d/(2-mxc-mnc) : d/(mxc+mnc);
      h = mxc===m[0] ? ((m[1]-m[2])/d + (m[1]<m[2]?6:0)) : mxc===m[1] ? (m[2]-m[0])/d + 2 : (m[0]-m[1])/d + 4; h*=60; }
    return {h:+h.toFixed(1), s:+(s*100).toFixed(1), l:+(l*100).toFixed(1)}; };
  const lum = (c)=>{ const m=c.match(/\d+/g).map(Number).slice(0,3).map(v=>{v/=255; return v<=0.03928? v/12.92 : Math.pow((v+0.055)/1.055,2.4);}); return 0.2126*m[0]+0.7152*m[1]+0.0722*m[2]; };
  const ratio=(a,b)=>{ const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p); return +((x+0.05)/(y+0.05)).toFixed(2); };
  const btn = document.getElementById('submit-btn') || document.querySelector('button[type=submit]');
  const bg = getComputedStyle(btn).backgroundColor, fg = getComputedStyle(btn).color;
  const labels=[...document.querySelectorAll('label')];
  const inputs=[...document.querySelectorAll('input')];
  const labelBg = getComputedStyle(document.querySelector('.card')||document.body).backgroundColor;
  const persian = /[\u0600-\u06FF]/;
  const surfaces=[];
  for (const el of document.querySelectorAll('body, .card, .brand-mark, button, header, .hint, .field, .badge')) {
    const c=getComputedStyle(el).backgroundColor; if(!c||c==='rgba(0, 0, 0, 0)') continue;
    const h=toHsl(c); if(h.h>=15&&h.h<=45&&h.s>50) surfaces.push({tag:el.tagName.toLowerCase(), cls:el.className||null, color:c, ...h});
  }
  return {
    dirAttr: document.documentElement.getAttribute('dir'),
    computedDirection: getComputedStyle(document.documentElement).direction,
    lang: document.documentElement.lang,
    button: { text: btn.innerText.trim(), disabled: btn.disabled, bg, fg, hsl: toHsl(bg), accessibleName: btn.innerText.trim(), textPersian: persian.test(btn.innerText) },
    labelCount: labels.length, inputCount: inputs.length,
    passwordInputs: inputs.filter(i=>i.type==='password').length,
    allLabelsBound: labels.every(l => l.htmlFor && document.getElementById(l.htmlFor)),
    associations: inputs.map(i=>({id:i.id, type:i.type, label: document.querySelector(`label[for="${i.id}"]`)?.innerText.trim() || null})),
    labelsPersian: labels.map(l=>l.innerText.trim()).every(t=>persian.test(t)),
    contrast: {
      label: ratio(getComputedStyle(labels[0]).color, labelBg),
      body: ratio(getComputedStyle(document.body).color, getComputedStyle(document.body).backgroundColor),
      buttonText: ratio(fg, bg)
    },
    orangeSurfaces: surfaces,
    styleTagCount: document.querySelectorAll('style').length,
    inlineScriptCount: [...document.querySelectorAll('script')].filter(s=>!s.src).length,
    externalAssetRefs: [...document.querySelectorAll('link[rel=stylesheet], script[src], img[src]')].map(e=>e.getAttribute('href')||e.getAttribute('src')),
    resourceEntries: performance.getEntriesByType('resource').map(r=>r.name),
    successVisible: (()=>{const s=document.querySelector('#success, .success, [role=status]'); return !!(s && !s.hidden && getComputedStyle(s).display!=='none');})()
  };
});

const phases = {};
async function snap() {
  return page.evaluate(() => {
    const errs = [...document.querySelectorAll('[id^=err-], .error, [aria-live] [role=alert]')]
      .filter(e => !e.hidden && getComputedStyle(e).display !== 'none' && e.innerText.trim())
      .map(e => ({id: e.id, text: e.innerText.trim()}));
    const s = document.querySelector('#success, .success, [role=status]');
    const successVisible = !!(s && !s.hidden && getComputedStyle(s).display !== 'none');
    return { errors: errs, success: successVisible, successText: successVisible ? s.innerText.replace(/\s+/g,' ').trim() : null, path: location.pathname };
  });
}
const before = requests.length;

// phase 1: empty submit
await page.click('#submit-btn'); await new Promise(r=>setTimeout(r,250));
phases.emptySubmit = {...(await snap()), urlUnchanged: (await snap()).path === '/signup-fa.html', requests: requests.length - before};

// phase 2: invalid contact only
const mid = requests.length;
await page.evaluate(()=>{ document.getElementById('full-name').value='سارا محمدی'; document.getElementById('password').value='رمزعبور۱۲۳'; });
await page.evaluate(()=>{ const c=document.getElementById('contact'); c.value='not-an-email'; });
await page.click('#submit-btn'); await new Promise(r=>setTimeout(r,250));
phases.invalidContact = {...(await snap()), requests: requests.length - mid};

// phase 3: all valid (email)
const mid2 = requests.length;
await page.evaluate(()=>{ document.getElementById('contact').value='sara@example.com'; });
await page.click('#submit-btn'); await new Promise(r=>setTimeout(r,250));
phases.validSubmit = {...(await snap()), urlUnchanged: (await snap()).path === '/signup-fa.html', requests: requests.length - mid2};

// geometry
const geometry = {};
for (const w of [375, 1280]) {
  await page.setViewport({width:w, height:900});
  await page.reload({waitUntil:'networkidle0'});
  geometry[w] = await page.evaluate(() => {
    const ctrls=[...document.querySelectorAll('input, #submit-btn')];
    const boxes=ctrls.map(e=>{const r=e.getBoundingClientRect(); return {tag:e.tagName.toLowerCase(), id:e.id, x:+r.x.toFixed(1), y:+r.y.toFixed(1), w:+r.width.toFixed(1), h:+r.height.toFixed(1), bottom:+r.bottom.toFixed(1), insideViewport: r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight};});
    const overlaps=[]; for(let i=0;i<boxes.length;i++) for(let j=i+1;j<boxes.length;j++){const a=boxes[i],b=boxes[j]; if(a.y<b.bottom&&b.y<a.bottom&&a.x<b.x+b.w&&b.x<a.x+a.w) overlaps.push([a.id,b.id]);}
    const stacked = boxes.every((b,i)=> i===0 || b.y >= boxes[i-1].bottom - 0.5);
    return {viewportWidth: innerWidth, scrollWidth: document.documentElement.scrollWidth, noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth, controls: boxes, stacked, overlaps};
  });
}

const external = requests.filter(r => !r.url.startsWith('http://127.0.0.1:8099/'));
console.log(JSON.stringify({url, static: static_, phases, geometry, network: {total: requests.length, requests, external, consoleErrors}}, null, 1));
await browser.close();
