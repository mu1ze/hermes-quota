import {chromium} from 'playwright';
import {mkdir,readFile} from 'node:fs/promises';
const browser=await chromium.launch({headless:true});
const page=await browser.newPage({viewport:{width:1000,height:700}});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.setContent(`<style>:root{--ui-bg-elevated:#302d29;--ui-bg-secondary:#45413a;--ui-stroke-primary:#57524b;--ui-text-primary:#dedbd4;--foreground:#dedbd4;--ui-text-secondary:#b8b4ac;--ui-text-tertiary:#8b8880;--ui-stroke-secondary:#44413c;--ui-stroke-tertiary:#35322f;--ui-sidebar-surface-background:#24221f;--ui-control-hover-background:#302d28;--ui-accent:#d0ac78}html,body{height:100%;margin:0;background:#1e1c1a;color:var(--foreground);font:13px system-ui}body{display:flex}nav{box-sizing:border-box;width:230px;height:100%;background:var(--ui-sidebar-surface-background);padding:55px 10px}nav button{border:0;background:transparent;color:inherit;font:inherit;padding:8px;cursor:pointer}main{flex:1;height:100%;min-width:0}.h-full{height:100%}.overflow-auto{overflow:auto}</style><nav data-test-rail></nav><main data-test-workspace>Quota plugin — isolated UI test fixture</main>`);
let source=await readFile(new URL('../desktop/plugin.js',import.meta.url),'utf8');
source=source
  .replace(/import\s*\{[^}]+\}\s*from\s*['"]react['"];?/, 'const {useEffect,useRef}=window.__quotaReact;')
  .replace(/import\s*\{[^}]+\}\s*from\s*['"]react\/jsx-runtime['"];?/, 'const {jsx}=window.__quotaJsx;')
  .replace(/import\s*\{[^}]+\}\s*from\s*['"]@hermes\/plugin-sdk['"];?/, 'const {host,queryClient,PALETTE_AREA,ROUTES_AREA,SIDEBAR_NAV_AREA}=window.__quotaSDK;');
const fixture={providers:[{slug:'openai-codex',name:'OpenAI Codex (test fixture)',authenticated:true,usage:{windows:[{label:'5 hour',used_percent:23,resets_at:'2099-01-01T13:00:00Z'},{label:'Weekly',used_percent:61,resets_at:'2099-01-06T13:00:00Z'}]}},{slug:'nous',name:'Nous (test fixture)',authenticated:true,plan_usage:{plan:'Pro',gauges:[{label:'week',left_fraction:0.58}]}},{slug:'custom',name:'API provider (test fixture)',authenticated:true}]};
await page.evaluate(async ({source,fixture})=>{
 const atom={get:()=> 'default',subscribe:()=>()=>{}};
 const contributions=[];
 const workspace=document.querySelector('[data-test-workspace]');
 const rail=document.querySelector('[data-test-rail]');
 let activeEffects=[], currentRoute='/', unmountRoute=null;
 function navigate(routePath){
  unmountRoute?.();unmountRoute=null;currentRoute=routePath;
  const route=contributions.find(c=>c.area==='routes'&&c.data?.path===routePath);
  if(!route){workspace.textContent='Home';return;}
  activeEffects=[];
  let vnode=route.render();
  while(typeof vnode?.type==='function')vnode=vnode.type(vnode.props||{});
  const node=document.createElement(vnode.type);
  for(const [k,v] of Object.entries(vnode.props||{})){
   if(k==='ref'&&v&&typeof v==='object')v.current=node;
   else if(k==='className')node.className=v;
   else if(k!=='children'&&v!==undefined)node.setAttribute(k,String(v));
  }
  workspace.replaceChildren(node);
  const cleanups=activeEffects.map(fn=>fn()).filter(fn=>typeof fn==='function');
  unmountRoute=()=>{for(const fn of cleanups.reverse())fn();node.remove();};
 }
 window.__quotaReact={useRef:initial=>({current:initial}),useEffect:fn=>{activeEffects.push(fn);}};
 window.__quotaJsx={jsx:(type,props={})=>({type,props})};
 window.__quotaSDK={host:{state:{profile:atom,gateway:atom},activeConnectionId:()=>null,navigate,request:async()=>fixture},queryClient:{fetchQuery:o=>o.queryFn()},PALETTE_AREA:'palette',ROUTES_AREA:'routes',SIDEBAR_NAV_AREA:'sidebar.nav'};
 window.__quotaCleanup=[()=>{unmountRoute?.();unmountRoute=null;}];
 const ctx={rest:async path=>path==='/credits'?{fetchedAt:new Date().toISOString(),spend:[{slug:'anthropic',name:'Anthropic (test fixture)',status:'ok',amount:7.25,currency:'USD',source:'provider',coverage:'account',periodStart:'2099-01-01T00:00:00Z',periodEnd:'2099-01-15T00:00:00Z',asOf:'2099-01-15T00:00:00Z'},{slug:'gemini',name:'Google AI Studio (test fixture)',status:'ok',amount:1.5,currency:'USD',source:'hermes_estimate',coverage:'hermes_only',profiles:['Bot A (fixture)'],missingCostCount:2,setupRequired:['google_billing_export_required'],periodStart:'2099-01-01T00:00:00Z',periodEnd:'2099-01-15T00:00:00Z'}],providers:[{slug:'custom',name:'API provider (test fixture)',status:'ok',balances:[{label:'Account balance',remaining:12.34,currency:'USD',scope:'account'},{label:'API key budget',remaining:2.5,currency:'USD',scope:'key'}]},{slug:'venice',name:'Venice (test fixture)',status:'ok',balances:[{label:'DIEM balance',remaining:42.125,currency:'DIEM',scope:'account'}]}]}:({status:'ok',fetchedAt:new Date().toISOString(),windows:[{pool:'Gemini Models (test fixture)',window:'Weekly Limit Remaining',remainingPercent:98,resetAt:'2099-01-07T00:00:00Z'},{pool:'Gemini Models (test fixture)',window:'Five Hour Limit Remaining',remainingPercent:92,resetAt:'2099-01-01T05:00:00Z'},{pool:'Claude and GPT models (test fixture)',window:'Weekly Limit Remaining',remainingPercent:47,resetAt:'2099-01-07T00:00:00Z'},{pool:'Claude and GPT models (test fixture)',window:'Five Hour Limit Remaining',remainingPercent:0,resetAt:'2099-01-01T05:00:00Z'},{pool:'Gemini 4 Argon (test fixture)',window:'Gemini 4 Argon Weekly Limit',remainingPercent:88,resetAt:'2099-01-07T00:00:00Z'}]}),register:c=>{contributions.push(c);return ()=>{};},onDispose:fn=>window.__quotaCleanup.push(fn),setTimeout:(fn,ms)=>{const t=setTimeout(fn,ms);window.__quotaCleanup.push(()=>clearTimeout(t));return()=>clearTimeout(t)},addEventListener:(target,type,fn,opt)=>{target.addEventListener(type,fn,opt);window.__quotaCleanup.push(()=>target.removeEventListener(type,fn,opt));}};
 const {default:plugin}=await import(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));plugin.register(ctx);
 const nav=contributions.find(c=>c.area==='sidebar.nav');
 const btn=document.createElement('button');btn.type='button';btn.textContent=nav.data.label;
 btn.addEventListener('click',()=>navigate(currentRoute===nav.data.path?'/':nav.data.path));
 rail.append(btn);
}, {source,fixture});
await page.getByRole('button',{name:'Quota',exact:true}).click();
await page.getByText('77% left',{exact:true}).waitFor();
await page.locator('[data-quota-state="exhausted"]').waitFor();
await page.getByRole('button',{name:'Refresh quota',exact:true}).waitFor();
const google=page.locator('.quota-provider').filter({has:page.getByText('Google AI Studio (test fixture)',{exact:true})});
const explanation=google.getByText(/Hermes activity only/);
if(await explanation.isVisible())throw Error('Estimate details should not clutter the default view');
await google.locator('summary').focus();await page.keyboard.press('Enter');
await explanation.waitFor({state:'visible'});
await google.getByText(/2 records have no cost/).waitFor({state:'visible'});
await page.keyboard.press('Enter');await explanation.waitFor({state:'hidden'});
if((await page.getByRole('region',{name:'Quota & balances'}).innerText()).includes('listed providers'))throw Error('Redundant roster count still visible');
if(await page.locator('[data-quota-reset] svg').count()!==7)throw Error('Missing reset clock cues');
await page.getByText('12.34 USD',{exact:true}).waitFor();
await page.getByText('42.125 DIEM',{exact:true}).waitFor();
await page.getByText('7.25 USD',{exact:true}).waitFor();
await page.getByText('1.50 USD',{exact:true}).waitFor();
if(await page.locator('[data-quota-spend="provider"]').count()!==1)throw Error('Provider spend missing');
if(await page.locator('[data-quota-spend="hermes_estimate"]').count()!==1)throw Error('Estimate label missing');
if(await page.locator('[data-quota-spend] [role="meter"]').count())throw Error('Spend rendered as remaining percent');
if(await page.locator('[data-quota-balance]').count()!==3)throw Error('Credit balances missing');
if(await page.locator('[data-quota-balance] [role="meter"]').count())throw Error('Money rendered as percent');
if(await page.locator('[data-quota-pool]').count()!==3)throw Error('Pool grouping failed');
if(await page.locator('[data-quota-pool="Gemini 4 Argon (test fixture)"] [role="meter"]').count()!==1)throw Error('Argon invented windows');
const contrast=await page.evaluate(()=>{
 const root=document.documentElement, original=root.style.cssText, results=[];
 const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const c=canvas.getContext('2d');
 const pixel=(color,base)=>{c.clearRect(0,0,1,1);if(base){c.fillStyle=base;c.fillRect(0,0,1,1);}c.fillStyle=color;c.fillRect(0,0,1,1);return [...c.getImageData(0,0,1,1).data];};
 const luminance=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;}).reduce((s,v,i)=>s+v*[0.2126,0.7152,0.0722][i],0);
 try{for(const [theme,surface,base] of [['dark','#302d29','255,255,255'],['light','#fbfaf8','20,20,20']]){
 root.style.setProperty('--ui-bg-elevated',surface);root.style.setProperty('--ui-text-primary',`rgba(${base},0.94)`);root.style.setProperty('--ui-text-secondary',`rgba(${base},0.74)`);
 const panel=document.querySelector('[data-quota-surface]'),bg=getComputedStyle(panel).backgroundColor;
 if(pixel(bg)[3]!==255)throw Error(`${theme}: transparent quota surface`);
 if(pixel(bg).join()!==pixel(surface).join())throw Error(`${theme}: elevated surface ignored`);
 const ratios=[...panel.querySelectorAll('.quota-muted,.quota-reset,.quota-note,.quota-number,.quota-title')].map(n=>{const a=luminance(pixel(getComputedStyle(n).color,bg)),b=luminance(pixel(bg));return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);});
 const minimum=Math.min(...ratios);if(minimum<4.5)throw Error(`${theme}: insufficient text contrast ${minimum}`);results.push({theme,minimumTextContrast:Math.round(minimum*100)/100,opaque:true});
 }}finally{root.style.cssText=original;}return results;
});
console.log(JSON.stringify({contrast}));
const artifacts=new URL('../.test-artifacts/',import.meta.url);
await mkdir(artifacts,{recursive:true});
await page.screenshot({path:new URL('quota-ui-test.png',artifacts).pathname});
console.log(JSON.stringify({errors,text:await page.getByRole('region',{name:'Quota & balances'}).innerText(),box:await page.locator('[data-quota-surface]').boundingBox()}));
await page.evaluate(()=>window.__quotaCleanup.reverse().forEach(fn=>fn()));
if(await page.locator('[data-quota-surface]').count())throw Error('Cleanup failed');
if(errors.length)throw Error(errors.join('\n'));
console.log('PASS: Chromium SDK route, quota display, contrast, plugin cleanup; no browser errors.');
await browser.close();
