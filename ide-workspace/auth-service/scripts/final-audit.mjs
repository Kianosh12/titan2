import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
const BASE='http://127.0.0.1:8000';
const H=(h)=>{const n=parseInt(h.slice(1),16);return [n>>16&255,n>>8&255,n&255];};
const L=(c)=>{const s=c/255;return s<=.03928?s/12.92:Math.pow((s+.055)/1.055,2.4);};
const lum=(rgb)=>.2126*L(rgb[0])+.7152*L(rgb[1])+.0722*L(rgb[2]);
const cr=(a,b)=>{const l1=lum(a),l2=lum(b);return ((Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05));};
const hex=(h)=>H(h);
const browser=await puppeteer.launch({args:chromium.args,executablePath:await chromium.executablePath(),headless:'shell'});
const out=[];
for (const w of [360,1280]) for (const route of ['/login','/register']) {
  const p=await browser.newPage();
  await p.setViewport({width:w,height:800});
  const errs=[]; p.on('console',m=>{if(m.type()==='error')errs.push(m.text());});
  await p.goto(BASE+route,{waitUntil:'networkidle0'});
  const m=await p.evaluate(()=>{
    const cs=(el)=>getComputedStyle(el);
    const btn=document.querySelector('button[type=submit]');
    const inputs=[...document.querySelectorAll('input')];
    const ringOf=(el)=>{el.focus();const s=cs(el);return {outline:s.outline,shadow:s.boxShadow,offset:s.outlineOffset};};
    const unf=(el)=>{el.blur();const s=cs(el);return {outline:s.outline,shadow:s.boxShadow};};
    const first=inputs[0];
    const r0=unf(first), r1=ringOf(first);
    return {
      dir:document.documentElement.dir, heading:document.querySelector('h1').textContent.trim(),
      scrollWidth:document.documentElement.scrollWidth, innerWidth:innerWidth,
      bodyBg:cs(document.body).backgroundColor, btnBg:cs(btn).backgroundColor,
      btnColor:cs(btn).color, bodyColor:cs(document.body).color,
      mutedColor:cs(document.querySelector('.muted')).color,
      inputBorder:cs(first).borderTopColor,
      cardBg:cs(document.querySelector('.card')).backgroundColor,
      ringVar:getComputedStyle(document.documentElement).getPropertyValue('--color-focus-ring').trim(),
      sheets:[...document.styleSheets].map(s=>s.href.split('/').pop()),
      inputs:inputs.map(i=>({id:i.id,type:i.type,ac:i.autocomplete,label:(document.querySelector('label[for="'+i.id+'"]')||{}).textContent,
        inside:(()=>{const r=i.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;})(),width:Math.round(i.getBoundingClientRect().width)})),
      ringChanged: r0.outline!==r1.outline||r0.shadow!==r1.shadow, ring:r1
    };
  });
  const btnHex=(m.btnBg.match(/\d+/g)).map(Number);
  const [r,g,b]=btnHex; const mx=Math.max(r,g,b),mn=Math.min(r,g,b);
  const hue=mx===r?((g-b)/(mx-mn))*60:mx===g?((b-r)/(mx-mn))*60+120:((r-g)/(mx-mn))*60+240;
  const sat=mx===0?0:(mx-mn)/mx*100;
  const textPairs={
    body_on_card:cr(hex(m.bodyColor.match(/\d+/g||[]).length?'#1B1B18':'#000000'),hex('#FFFFFF')),
    btn_label:cr([255,255,255],btnHex)
  };
  const mixed=await p.evaluate(()=>{
    const parse=(s)=>s.match(/\d+/g).map(Number);
    const L=(c)=>{const s=c/255;return s<=.03928?s/12.92:Math.pow((s+.055)/1.055,2.4);};
    const lum=(a)=>.2126*L(a[0])+.7152*L(a[1])+.0722*L(a[2]);
    const cr=(a,b)=>{const x=lum(a),y=lum(b);return +(((Math.max(x,y)+.05)/(Math.min(x,y)+.05)).toFixed(2));};
    const bgc=parse(getComputedStyle(document.body).backgroundColor);
    const card=parse(getComputedStyle(document.querySelector('.card')).backgroundColor);
    const txt=parse(getComputedStyle(document.querySelector('h1')).color);
    const muted=parse(getComputedStyle(document.querySelector('.muted')).color);
    const inp=document.querySelector('input');
    const border=parse(getComputedStyle(inp).borderTopColor);
    const focusHex=getComputedStyle(document.documentElement).getPropertyValue('--color-focus-ring').trim();
    const fh=(h)=>{const n=parseInt(h.replace('#',''),16);return [n>>16&255,n>>8&255,n&255];};
    const btn=document.querySelector('button[type=submit]');
    const btnBg=parse(getComputedStyle(btn).backgroundColor);
    return {headingVsCard:cr(txt,card),mutedVsCard:cr(muted,card),headingVsPage:cr(txt,bgc),
      borderVsCard:cr(border,card),borderVsPage:cr(border,bgc),
      ringVsCard:cr(fh(focusHex),card),ringVsPage:cr(fh(focusHex),bgc),
      btnLabel:cr([255,255,255],btnBg),btnVsCard:cr(btnBg,card)};
  });
  out.push({w,route,dir:m.dir,heading:m.heading,scrollWidth:m.scrollWidth,innerWidth:m.innerWidth,
    overflowOk:m.scrollWidth<=m.innerWidth,allInside:m.inputs.every(i=>i.inside),
    btnBg:m.btnBg,btnHue:Math.round(hue),btnSat:Math.round(sat),redHighest:mx===r,bodyBg:m.bodyBg,
    ringChanged:m.ringChanged,ring:m.ring,sheets:m.sheets,inputs:m.inputs,contrast:mixed,consoleErrors:errs});
  await p.close();
}
// error + server rejection states on login
const p=await browser.newPage(); await p.setViewport({width:360,height:800});
await p.goto(BASE+'/login',{waitUntil:'networkidle0'});
await p.click('button[type=submit]');
await new Promise(r=>setTimeout(r,300));
const err=await p.evaluate(()=>{
  const vis=[...document.querySelectorAll('.field-error')].filter(e=>!e.hidden&&e.textContent.trim());
  const inp=document.activeElement;
  return {visibleErrors:vis.map(e=>e.textContent.trim()),describedBy:vis.map(e=>document.querySelector('input[aria-describedby~="'+e.id+'"]')?.id||null),
    focus:inp&&inp.id,ariaInvalid:[...document.querySelectorAll('input')].map(i=>i.getAttribute('aria-invalid')),
    errorColor:vis.length?getComputedStyle(vis[0]).color:null};
});
await p.type('#login-email','ghost@example.com'); await p.type('#login-password','wrongpass123');
await p.click('button[type=submit]'); await new Promise(r=>setTimeout(r,900));
const rej=await p.evaluate(()=>{const e=document.querySelector('[data-form-error]');return {formError:e&&!e.hidden?e.textContent.trim():null};});
out.push({errorState:err,serverRejection:rej});
console.log(JSON.stringify(out,null,1));
await browser.close();
