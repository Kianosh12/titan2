import puppeteer from '/tmp/freepi-workspace/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';
const exe='/opt/pw-browsers/chromium-1248/chrome-linux64/chrome';
const url='http://127.0.0.1:5173/login.html';
const b=await puppeteer.launch({executablePath:exe,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const out=[];
for(const vp of [{w:375,h:812},{w:1280,h:800}]){
  const page=await b.newPage();
  const errs=[]; page.on('pageerror',e=>errs.push(String(e))); page.on('console',m=>{if(m.type()==='error')errs.push(m.text());});
  await page.setViewport({width:vp.w,height:vp.h,deviceScaleFactor:1});
  await page.goto(url,{waitUntil:'load'});
  const staticA11y=await page.evaluate(()=>{
    const labels=[...document.querySelectorAll('form label')];
    const labelOk=labels.map(l=>({for:l.getAttribute('for'),resolves:!!document.getElementById(l.getAttribute('for')),text:l.textContent.trim()}));
    const alerts=[...document.querySelectorAll('form [role="alert"]')];
    const status=[...document.querySelectorAll('form [role="status"]')];
    const desc={};
    for(const id of ['username','password']){
      const el=document.getElementById(id); const ref=el.getAttribute('aria-describedby');
      desc[id]={ariaDescribedBy:ref,resolves:!!(ref&&document.getElementById(ref)),errorText:ref?document.getElementById(ref).textContent:null};
    }
    const btn=document.querySelector('button.submit').getBoundingClientRect();
    return {labelCount:labels.length,labelOk,alertCount:alerts.length,alertIds:alerts.map(e=>e.id),alertAtomic:alerts.map(e=>e.getAttribute('aria-atomic')),
      statusCount:status.length,statusLive:status.map(e=>e.getAttribute('aria-live')),statusAtomic:status.map(e=>e.getAttribute('aria-atomic')),
      statusHidden:document.getElementById('form-success').hidden, describedBy:desc,
      buttonRect:{top:btn.top,height:btn.height,width:btn.width}, activeAtLoad:document.activeElement?document.activeElement.tagName:null};
  });
  await page.click('button.submit');
  const afterInvalid=await page.evaluate(()=>{
    const btn=document.querySelector('button.submit').getBoundingClientRect();
    return {activeId:document.activeElement?document.activeElement.id:null,
      uInvalid:document.getElementById('username').getAttribute('aria-invalid'),
      pInvalid:document.getElementById('password').getAttribute('aria-invalid'),
      uErr:document.getElementById('username-error').textContent,
      pErr:document.getElementById('password-error').textContent,
      buttonRect:{top:btn.top,height:btn.height}, successHidden:document.getElementById('form-success').hidden};
  });
  if(vp.w===375) await page.screenshot({path:'screenshots/a11y-mobile-375-error.png'});
  await page.evaluate(()=>{document.getElementById('username').value='ali';document.getElementById('password').value='12345678';});
  await page.click('button.submit');
  const afterValid=await page.evaluate(()=>({successHidden:document.getElementById('form-success').hidden,
     successText:document.getElementById('form-success').textContent,
     activeId:document.activeElement?document.activeElement.id:document.activeElement.tagName,
     uErr:document.getElementById('username-error').textContent,pErr:document.getElementById('password-error').textContent}));
  out.push({viewport:vp, staticA11y, afterInvalid, buttonShiftPx:Math.abs(afterInvalid.buttonRect.top-staticA11y.buttonRect.top), afterValid, consoleErrors:errs});
  await page.close();
}
await b.close();
console.log(JSON.stringify(out,null,2));
