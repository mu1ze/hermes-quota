import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
const path = new URL('../desktop/plugin.js',import.meta.url);

test('Nous subscription gauges show remaining fractions and plan name',async()=>{
 const h=await setup({providers:[{slug:'nous',name:'Nous',authenticated:true,plan_usage:{kind:'usage_window',plan:'Pro',gauges:[{label:'week',left_fraction:0.42,resets_at_ms:4070908800000}]}}]});
 try {document.querySelector('[data-quota-nav]').click();await h.tick();const text=document.querySelector('[data-quota-surface]').textContent;assert.match(text,/42% left/);assert.match(text,/Pro/);assert.match(text,/week/i);}finally{h.cleanup();}
});
test('pooled accounts stay separate; unknown and expired windows never look full',async()=>{
 const h=await setup({providers:[{slug:'test',name:'Subscription',authenticated:true,usage:{accounts:[{id:'one',label:'Work',state:'ready',windows:[{label:'Weekly',used_percent:90}]},{id:'two',label:'Personal',state:'unknown',windows:[{label:'Weekly',used_percent:0}]},{id:'three',label:'Expired',state:'ready',windows:[{label:'Daily',used_percent:10,resets_at:'2000-01-01T00:00:00Z'}]}]}}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/Work/);assert.match(p.textContent,/10% left/);assert.match(p.textContent,/Usage not available/);assert.match(p.textContent,/Update needed/);assert.equal(p.querySelectorAll('[role="meter"]').length,1);}finally{h.cleanup();}
});
test('errors expose retry without leaking backend messages',async()=>{
 const h=await setup(new Error('secret-token-example'));
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/Could not load quota/);assert.match(p.textContent,/Retry/);assert.doesNotMatch(p.textContent,/secret-token/);}finally{h.cleanup();}
});
test('navigating away unmounts the view and disposal removes owned styles',async()=>{
 const h=await setup({providers:[]});
 h.navigate('/quota');await h.tick();
 assert.ok(document.querySelector('[data-quota-page]')?.classList.contains('h-full'));
 assert.ok(document.querySelector('[data-quota-surface]'));
 h.navigate('/');assert.equal(document.querySelector('[data-quota-surface]'),null);
 const doc=document;h.cleanup();assert.equal(doc.querySelector('style'),null);
});
test('non-finite numbers and disconnected providers are not displayed as gauges',async()=>{
 const h=await setup({providers:[{slug:'off',name:'Signed out',authenticated:false},{slug:'on',name:'Connected',authenticated:true,usage:{windows:[{label:'Bad',used_percent:NaN},{label:'Valid',used_percent:120}]}}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.doesNotMatch(p.textContent,/Signed out|NaN|Bad/);assert.match(p.textContent,/0% left/);assert.equal(p.querySelectorAll('[role="meter"]').length,1);}finally{h.cleanup();}
});
test('Antigravity uses gateway REST, preserves pools and remaining percentages, and flags any zero window',async()=>{
 const h=await setup({providers:[]},{status:'ok',fetchedAt:'2099-01-01T00:00:00Z',windows:[
  {pool:'Gemini Models',window:'Weekly Limit Remaining',remainingPercent:98,resetAt:'2099-01-07T00:00:00Z'},
  {pool:'Gemini Models',window:'Five Hour Limit Remaining',remainingPercent:92,resetAt:'2099-01-01T05:00:00Z'},
  {pool:'Claude and GPT models',window:'Weekly Limit Remaining',remainingPercent:47,resetAt:'2099-01-07T00:00:00Z'},
  {pool:'Claude and GPT models',window:'Five Hour Limit Remaining',remainingPercent:0,resetAt:'2099-01-01T05:00:00Z'},
  {pool:'Gemini 4 Argon',window:'Gemini 4 Argon Weekly Limit',remainingPercent:88,resetAt:'2099-01-07T00:00:00Z'}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/98% left/);assert.match(p.textContent,/92% left/);assert.match(p.textContent,/47% left/);assert.match(p.textContent,/0% left/);assert.equal(p.querySelector('[data-quota-state="exhausted"]')?.getAttribute('aria-label'),'Exhausted');assert.equal(p.querySelectorAll('[data-quota-pool]').length,3);assert.equal(p.querySelectorAll('[role="meter"]').length,5);assert.equal([...p.querySelectorAll('[data-quota-pool]')].find(x=>x.textContent.includes('Gemini 4 Argon')).querySelectorAll('[role="meter"]').length,1);assert.ok(h.calls.some(c=>c.method==='REST'&&c.params==='/antigravity'));assert.ok(h.calls.every(c=>c.method!=='cli.exec'));}finally{h.cleanup();}
});
test('Antigravity backend failure leaves other quotas available',async()=>{
 const h=await setup({providers:[{slug:'antigravity-agy',name:'Antigravity',authenticated:true},{slug:'openai-codex',name:'Codex',usage:{windows:[{label:'Weekly',used_percent:20}]}}]},new Error('private stderr'));
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const text=document.querySelector('[data-quota-surface]').textContent;assert.match(text,/80% left/);assert.match(text,/Antigravity/);assert.match(text,/gateway/i);assert.doesNotMatch(text,/private stderr/);}finally{h.cleanup();}
});
test('Antigravity still displays when the provider inventory fails',async()=>{
 const h=await setup(new Error('inventory offline'),{status:'ok',windows:[{pool:'Pool',window:'Weekly',remainingPercent:0.4,resetAt:'2099-01-07T00:00:00Z'}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/0.4% left/);assert.doesNotMatch(p.textContent,/Exhausted/);assert.match(p.textContent,/Other provider quota unavailable/);}finally{h.cleanup();}
});
test('Antigravity epoch-zero and null resets render remaining percentage instead of Update needed, while real past resets stay expired',async()=>{
 const h=await setup({providers:[]},{status:'ok',fetchedAt:'2099-01-01T00:00:00Z',windows:[
  {pool:'Claude and GPT models',window:'Weekly Limit Remaining',remainingPercent:100,resetAt:'1970-01-01T00:00:00Z'},
  {pool:'Claude and GPT models',window:'Five Hour Limit Remaining',remainingPercent:100,resetAt:null},
  {pool:'Expired Pool',window:'Weekly Limit Remaining',remainingPercent:50,resetAt:'2000-01-01T00:00:00Z'}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/100% left/);assert.match(p.textContent,/Update needed/);assert.equal(p.querySelectorAll('[role="meter"]').length,2);assert.equal(p.querySelectorAll('[data-quota-reset]').length,0);}finally{h.cleanup();}
});
test('API-key balances distinguish account credit, key budgets, currencies and zero without percentage bars',async()=>{
 const h=await setup({providers:[{slug:'openrouter',name:'OpenRouter',authenticated:true,auth_type:'api_key'}]},null,{fetchedAt:'2099-01-01T00:00:00Z',providers:[
  {slug:'openrouter',name:'OpenRouter',status:'ok',balances:[{label:'Account balance',remaining:12.34,currency:'USD',scope:'account'},{label:'API key budget',remaining:0,currency:'USD',scope:'key',accountLabel:'Work'}]},
  {slug:'venice',name:'Venice',status:'ok',balances:[{label:'DIEM balance',remaining:42.125,currency:'DIEM',scope:'account'},{label:'Account balance',remaining:-0.5,currency:'USD',scope:'account'}]}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/12.34/);assert.match(p.textContent,/USD/);assert.match(p.textContent,/API key budget/);assert.match(p.textContent,/Work/);assert.match(p.textContent,/0.00/);assert.match(p.textContent,/42.125 DIEM/);assert.match(p.textContent,/-0.50/);assert.equal(p.querySelectorAll('[data-quota-balance]').length,4);assert.equal(p.querySelectorAll('[role="meter"]').length,0);assert.equal([...p.querySelectorAll('.quota-provider-name')].filter(e=>e.textContent==='OpenRouter').length,1);assert.doesNotMatch(p.textContent,/Usage not available/);assert.ok(h.calls.some(c=>c.method==='REST'&&c.params==='/credits'));}finally{h.cleanup();}
});
test('Unsupported balances and billing permissions are explicit and raw messages stay hidden',async()=>{
 const h=await setup({providers:[]},null,{providers:[{slug:'openai',name:'OpenAI',status:'unsupported',message:'private-message',balances:[]},{slug:'openrouter',name:'OpenRouter',status:'unavailable',messageCode:'permission_required',balances:[{label:'API key budget',scope:'key',remaining:3,currency:'USD'}]}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/No balance API/);assert.match(p.textContent,/billing permission/);assert.match(p.textContent,/API key budget/);assert.doesNotMatch(p.textContent,/private-message|No connected providers/);}finally{h.cleanup();}
});
test('Providers with nothing to show collapse into one Unavailable list with reasons',async()=>{
 const h=await setup({providers:[{slug:'codex',name:'Codex',authenticated:true,usage:{windows:[{label:'Weekly',used_percent:20}]}},{slug:'openrouter',name:'OpenRouter',authenticated:false,configured:true,reasonCode:'credential_missing',profiles:['bot-a']}]},new Error('private stderr'),{providers:[{slug:'openai',name:'OpenAI',status:'unsupported',balances:[]}]});
 try{
  document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');
  const names=[...p.querySelectorAll(':scope > .quota-provider > .quota-provider-name')].map(e=>e.textContent);
  assert.deepEqual(names,['Codex']);
  const list=p.querySelector('[data-quota-unavailable]');assert.ok(list);assert.equal(list.open,false);assert.equal(p.querySelectorAll('[data-quota-unavailable]').length,1);
  const items=[...list.querySelectorAll('[data-quota-unavailable-item]')].map(e=>e.dataset.quotaUnavailableItem);
  assert.deepEqual(items.sort(),['OpenAI','OpenRouter']);
  assert.match(list.querySelector('summary').getAttribute('aria-label'),/2 providers unavailable/);
  const router=list.querySelector('[data-quota-unavailable-item="OpenRouter"]').textContent;assert.match(router,/sign-in or API key unavailable/);assert.match(router,/bot-a/);
  assert.match(list.querySelector('[data-quota-unavailable-item="OpenAI"]').textContent,/No balance API/);
  list.open=true;p.querySelector('[data-quota-refresh]').click();await h.tick();
  assert.equal(p.ownerDocument.querySelector('[data-quota-unavailable]').open,true);
 }finally{h.cleanup();}
});
test('Invalid credit numbers never appear as real balances',async()=>{
 const h=await setup({providers:[]},null,{providers:[{slug:'bad',name:'Bad',status:'ok',balances:[{label:'NaN',remaining:NaN,currency:'USD'},{label:'Infinity',remaining:Infinity,currency:'USD'},{label:'String',remaining:'5',currency:'USD'},{label:'Broken currency',remaining:5,currency:'<script>'}]}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.equal(p.querySelectorAll('[data-quota-balance]').length,0);assert.match(p.textContent,/Balance not reported/);assert.doesNotMatch(p.textContent,/NaN|Infinity|<script>/);}finally{h.cleanup();}
});
test('Credit balances remain visible if provider inventory and Antigravity fail',async()=>{
 const h=await setup(new Error('private inventory'),new Error('private cli'),{providers:[{slug:'venice',name:'Venice',status:'ok',balances:[{label:'Account balance',scope:'account',remaining:5,currency:'USD'}]}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/5.00/);assert.doesNotMatch(p.textContent,/Could not load quota|private/);}finally{h.cleanup();}
});
test('A gateway without Antigravity does not gain an unavailable Antigravity section',async()=>{
 const h=await setup({providers:[{slug:'openrouter',name:'OpenRouter',authenticated:true}]},{status:'unavailable',windows:[]},{providers:[]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();assert.doesNotMatch(document.querySelector('[data-quota-surface]').textContent,/Antigravity/);}finally{h.cleanup();}
});
test('Multiple API keys for the same provider retain successful and failed accounts separately',async()=>{
 const h=await setup({providers:[{slug:'venice',name:'Venice',authenticated:true}]},null,{providers:[{slug:'venice',name:'Venice (Account 1)',status:'ok',balances:[{label:'USD credits',remaining:8.25,currency:'USD',scope:'account',accountLabel:'Account 1'}]},{slug:'venice',name:'Venice (Account 2)',status:'unavailable',balances:[],messageCode:'permission_required'}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/8.25 USD/);assert.match(p.textContent,/Account 2/);assert.match(p.textContent,/billing permission/);assert.equal(p.querySelectorAll('[data-quota-balance]').length,1);}finally{h.cleanup();}
});
test('Multiple-account credit fixture renders every account without dropping balances',async()=>{
 const body={providers:[{slug:'venice',status:'ok',balances:[{remaining:7.54,currency:'USD',scope:'account'},{remaining:0,currency:'DIEM',scope:'account'}]},{slug:'venice',name:'Account 2',status:'unavailable',messageCode:'permission_required',balances:[]},{slug:'gemini',status:'ok',balances:[{remaining:12,currency:'USD',scope:'account'}]}]};
 const h=await setup({providers:[{slug:'venice',name:'Venice',authenticated:true},{slug:'gemini',name:'Google AI Studio',authenticated:true}]},null,body);
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');const amounts=body.providers.flatMap(r=>r.balances);assert.equal(p.querySelectorAll('[data-quota-balance]').length,amounts.length);for(const b of amounts)assert.ok(p.textContent.includes(`${new Intl.NumberFormat(undefined,{minimumFractionDigits:2,maximumFractionDigits:6}).format(b.remaining)} ${b.currency}`));assert.match(p.textContent,/Account 2/);assert.match(p.textContent,/billing permission/);}finally{h.cleanup();}
});
test('Machine-wide balances identify all owning bots without repeating a shared balance',async()=>{
 const h=await setup({providers:[]},null,{providers:[{slug:'openrouter',name:'OpenRouter',profiles:['fixture-bot-a','fixture-bot-b'],status:'ok',balances:[{label:'API key budget',scope:'key',remaining:4.75,currency:'USD'}]}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/fixture-bot-a/);assert.match(p.textContent,/fixture-bot-b/);assert.match(p.textContent,/all bots/i);assert.equal(p.querySelectorAll('[data-quota-balance]').length,1);}finally{h.cleanup();}
});
test('A key connected on another bot is not hidden by the current profile being signed out',async()=>{
 const h=await setup({providers:[{slug:'openrouter',name:'OpenRouter',authenticated:false}]},null,{providers:[{slug:'openrouter',name:'OpenRouter',profiles:['fixture-bot-b'],status:'ok',balances:[{label:'API key budget',scope:'key',remaining:3.5,currency:'USD'}]}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const text=document.querySelector('[data-quota-surface]').textContent;assert.match(text,/fixture-bot-b/);assert.match(text,/3.50 USD/);}finally{h.cleanup();}
});
test('The popup includes all configured roster providers even without a billing API, and uses Nous portal gauges',async()=>{
 const h=await setup({providers:[{slug:'nous',name:'Nous Portal',authenticated:true},{slug:'venice-ai',name:'Venice',authenticated:true}]},null,{providers:[{slug:'venice',name:'Venice',status:'ok',balances:[{label:'USD credits',remaining:4,currency:'USD',scope:'account'}]}],inventory:[{slug:'gemini',name:'Google AI Studio',authenticated:false,profiles:['fixture-bot-a'],reasonCode:'credentials_unavailable'},{slug:'nous',name:'Nous Portal',authenticated:true,profiles:['default','seo-specialist'],plan_usage:{plan:'Pro',gauges:[{label:'Weekly',left_fraction:0.42}]}}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/Google AI Studio/);assert.match(p.textContent,/fixture-bot-a/);assert.match(p.textContent,/42% left/);assert.match(p.textContent,/Pro/);assert.match(p.textContent,/4.00 USD/);assert.equal([...p.querySelectorAll('.quota-provider-name')].filter(n=>n.textContent==='Venice').length,1);}finally{h.cleanup();}
});
test('A complete gateway roster still renders when current-profile model options fail',async()=>{
 const h=await setup(new Error('offline inventory'),null,{providers:[],inventory:[{slug:'gemini',name:'Google AI Studio',authenticated:true,profiles:['default']},{slug:'nous',name:'Nous Portal',authenticated:true,profiles:['seo-specialist']}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/Google AI Studio/);assert.match(p.textContent,/Nous Portal/);assert.doesNotMatch(p.textContent,/Could not load quota/);}finally{h.cleanup();}
});
test('Nous shows the same available, included and purchased credits as Settings Billing',async()=>{
 const h=await setup({providers:[{slug:'nous',name:'Nous Portal',authenticated:true}]},null,null,{ok:true,logged_in:true,balance_usd:'0',balance_display:'$0',usage:{available:true,plan_name:'Plus',renews_at:'2099-01-01T00:00:00Z',total_spendable_display:'$20.75',subscription_remaining_display:'$20.75',topup_remaining_display:'$0.00',plan_bar:{pct_used:6}}});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/Available credits/);assert.match(p.textContent,/\$20.75/);assert.match(p.textContent,/Included credits/);assert.match(p.textContent,/Purchased credits/);assert.match(p.textContent,/\$0.00/);assert.match(p.textContent,/94% left/);assert.match(p.textContent,/Plus/);assert.doesNotMatch(p.textContent,/Usage not available/);assert.ok(h.calls.some(c=>c.method==='billing.state'));}finally{h.cleanup();}
});
test('An authoritative Nous billing account appears even when inventory omits it',async()=>{
 const h=await setup({providers:[]},null,{providers:[]},{ok:true,logged_in:true,balance_usd:'12.50',balance_display:'$12.50'});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/Nous Portal/);assert.match(p.textContent,/12.50 USD/);assert.doesNotMatch(p.textContent,/No connected providers/);}finally{h.cleanup();}
});
test('Provider-reported monthly dollar spend replaces unavailable balance without becoming remaining credit',async()=>{
 const h=await setup({providers:[{slug:'anthropic',name:'Anthropic',authenticated:true}]},null,{providers:[{slug:'anthropic',name:'Anthropic',status:'unsupported',balances:[]}],spend:[{slug:'anthropic',name:'Anthropic',status:'ok',amount:12.34,currency:'USD',source:'provider',coverage:'account',periodStart:'2099-01-01T00:00:00Z',periodEnd:'2099-01-15T00:00:00Z',asOf:'2099-01-15T00:00:00Z'}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/12.34 USD/);assert.match(p.textContent,/Spent/);assert.match(p.textContent,/Provider-reported/);assert.doesNotMatch(p.textContent,/12.34.*left|No balance API/);assert.equal(p.querySelectorAll('[data-quota-spend]').length,1);assert.equal(p.querySelectorAll('[role="meter"]').length,0);}finally{h.cleanup();}
});
test('Hermes estimates from another bot stay visible with scope and partial-coverage warnings',async()=>{
 const h=await setup({providers:[{slug:'gemini',name:'Google AI Studio',authenticated:false}]},null,{providers:[],spend:[{slug:'gemini',name:'Google AI Studio',profiles:['fixture-bot-a','fixture-bot-b'],status:'ok',amount:0,currency:'USD',source:'hermes_estimate',coverage:'hermes_only',missingCostCount:2,setupRequired:['google_billing_export_required'],periodStart:'2099-01-01T00:00:00Z',periodEnd:'2099-01-15T00:00:00Z'}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/0.00 USD/);assert.match(p.textContent,/Hermes-recorded estimate/);assert.match(p.textContent,/excludes other apps/);assert.match(p.textContent,/2 records have no cost/);assert.match(p.textContent,/Google billing export/);assert.match(p.textContent,/fixture-bot-a/);assert.equal(p.querySelectorAll('[data-quota-spend="hermes_estimate"]').length,1);}finally{h.cleanup();}
});
test('A real account balance wins; otherwise provider spend wins over a Hermes estimate',async()=>{
 const rows=[{slug:'anthropic',name:'Anthropic',status:'ok',amount:7.25,currency:'USD',source:'provider',periodStart:'2099-01-01T00:00:00Z',periodEnd:'2099-01-15T00:00:00Z'},{slug:'anthropic',name:'Anthropic',status:'ok',amount:1.5,currency:'USD',source:'hermes_estimate',periodStart:'2099-01-01T00:00:00Z',periodEnd:'2099-01-15T00:00:00Z'}];
 let h=await setup({providers:[]},null,{providers:[],spend:rows});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/7.25 USD/);assert.doesNotMatch(p.textContent,/1.50 USD|Hermes-recorded estimate/);assert.equal(p.querySelectorAll('[data-quota-spend]').length,1);}finally{h.cleanup();}
 h=await setup({providers:[]},null,{providers:[{slug:'anthropic',name:'Anthropic',status:'ok',balances:[{label:'Account balance',remaining:0,currency:'USD',scope:'account'}]}],spend:rows});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/0.00 USD/);assert.equal(p.querySelectorAll('[data-quota-spend]').length,0);}finally{h.cleanup();}
});
test('A per-key budget does not mask dollar spend, while invalid money never becomes zero',async()=>{
 const h=await setup({providers:[]},null,{providers:[{slug:'anthropic',name:'Anthropic',status:'ok',balances:[{label:'Budget',remaining:3,currency:'USD',scope:'key'}]}],spend:[{slug:'anthropic',name:'Anthropic',status:'ok',amount:7.25,currency:'USD',source:'provider',periodStart:'2099-01-01T00:00:00Z',periodEnd:'2099-01-15T00:00:00Z'},{slug:'gemini',name:'Google AI Studio',status:'unavailable',amount:null,currency:'USD',source:'hermes_estimate',setupRequired:['google_billing_export_required']}]});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/3.00 USD/);assert.match(p.textContent,/7.25 USD/);assert.match(p.textContent,/Dollar spend unavailable/);assert.doesNotMatch(p.textContent,/0.00 USD|NaN|Infinity/);}finally{h.cleanup();}
});
test('Gateway spend fixtures render as partial Hermes observations',async()=>{
 const evidence={spend:[{slug:'anthropic',status:'ok',source:'hermes_estimate',amount:0.125,currency:'USD',missingCostCount:2,setupRequired:['anthropic_cost_permission'],coverageNote:'Excludes multi-call cumulative routes',periodStart:'2099-01-01T00:00:00Z',periodEnd:'2099-01-12T00:00:00Z'}]};
 const h=await setup({providers:[{slug:'anthropic',name:'Anthropic',authenticated:true}]},null,{providers:[],spend:evidence.spend});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');const known=evidence.spend.filter(s=>s.status==='ok'&&typeof s.amount==='number');assert.equal(p.querySelectorAll('[data-quota-spend]').length,known.length);for(const s of known)assert.ok(p.textContent.includes(`${new Intl.NumberFormat(undefined,{minimumFractionDigits:2,maximumFractionDigits:6}).format(s.amount)} ${s.currency}`));assert.match(p.textContent,/multi-call cumulative routes/);assert.match(p.textContent,/Anthropic billing access/);assert.doesNotMatch(p.textContent,/Provider-reported/);}finally{h.cleanup();}
});
test('Fast quota appears without waiting for a stalled provider',async()=>{
 const stalled=new Promise(()=>{});
 const h=await setup({providers:[{slug:'openai-codex',name:'OpenAI Codex',authenticated:true,usage:{windows:[{label:'Session',used_percent:23,resets_at:'2099-01-01T00:00:00Z'}]}}]},stalled,stalled,stalled);
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/77% left/);assert.match(p.textContent,/Checking/);assert.doesNotMatch(p.textContent,/API-key balances unavailable/);}finally{h.cleanup();}
});
test('Reopening shows cached results synchronously while every refresh is stalled',async()=>{
 const h=await setup({providers:[{slug:'openai-codex',name:'OpenAI Codex',authenticated:true,usage:{windows:[{label:'Session',used_percent:23,resets_at:'2099-01-01T00:00:00Z'}]}}]},null,{providers:[{slug:'venice',name:'Venice',status:'ok',balances:[{label:'Credits',remaining:12.34,currency:'USD',scope:'account'}]}]});
 try{const button=document.querySelector('[data-quota-nav]');button.click();await h.tick();button.click();globalThis.__quotaSDK.queryClient.fetchQuery=()=>new Promise(()=>{});button.click();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/77% left/);assert.match(p.textContent,/12.34 USD/);assert.match(p.textContent,/cached/i);}finally{h.cleanup();}
});
test('Late balances merge without removing already-visible quota',async()=>{
 let release;const credits=new Promise(resolve=>{release=resolve});
 const h=await setup({providers:[{slug:'openai-codex',name:'Codex',authenticated:true,usage:{windows:[{label:'Session',used_percent:23,resets_at:'2099-01-01T00:00:00Z'}]}}]},null,credits);
 try{document.querySelector('[data-quota-nav]').click();await h.tick();assert.match(document.querySelector('[data-quota-surface]').textContent,/77% left/);release({providers:[{slug:'venice',name:'Venice',status:'ok',balances:[{label:'Credits',remaining:12.34,currency:'USD',scope:'account'}]}]});await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/77% left/);assert.match(p.textContent,/12.34 USD/);}finally{h.cleanup();}
});
test('Cached values never cross gateway boundaries',async()=>{
 const h=await setup({providers:[{slug:'private-provider',name:'Previous gateway provider',authenticated:true}]});
 try{const button=document.querySelector('[data-quota-nav]');button.click();await h.tick();button.click();globalThis.__quotaSDK.host.activeConnectionId=()=> 'different-gateway';globalThis.__quotaSDK.queryClient.fetchQuery=()=>new Promise(()=>{});button.click();assert.doesNotMatch(document.querySelector('[data-quota-surface]').textContent,/Previous gateway provider/);}finally{h.cleanup();}
});
test('Stock installs use shipped RPCs and plugin routes without probing quota-fast',async()=>{
 const h=await setup({providers:[{slug:'openai-codex',name:'Codex',authenticated:true,usage:{windows:[{label:'Session',used_percent:23,resets_at:'2099-01-01T00:00:00Z'}]}}]},null,{providers:[{slug:'venice',name:'Venice',status:'ok',balances:[{label:'Credits',remaining:12.34,currency:'USD',scope:'account'}]}]});
 const apiCalls=[];h.dom.window.hermesDesktop={api:async args=>{apiCalls.push(args);return new Promise(()=>{});}};
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/77% left/);assert.match(p.textContent,/12.34 USD/);assert.equal(apiCalls.length,0);assert.ok(h.calls.some(c=>c.method==='model.options'));assert.ok(h.calls.some(c=>c.method==='REST'&&c.params==='/credits'));assert.ok(h.calls.some(c=>c.method==='REST'&&c.params==='/antigravity'));assert.equal(p.dataset.quotaSource,'gateway');}finally{h.cleanup();}
});
test('Missing or disabled gateway backend keeps UI visible and explains what is unavailable',async()=>{
 const h=await setup({providers:[{slug:'openai-codex',name:'Codex',authenticated:true,usage:{windows:[{label:'Session',used_percent:23,resets_at:'2099-01-01T00:00:00Z'}]}}]},new Error('404 Not Found'),new Error('404 Not Found'),{ok:true,logged_in:true,balance_usd:'9.50'});
 try{document.querySelector('[data-quota-nav]').click();await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/77% left/);assert.match(p.textContent,/9.50 USD/);assert.match(p.textContent,/API-key balances unavailable/);assert.doesNotMatch(p.textContent,/404 Not Found|Could not load quota/);}finally{h.cleanup();}
});
test('Delayed gateway response cannot overwrite a different gateway',async()=>{
 let release;const pending=new Promise(resolve=>{release=resolve});
 let connection='first';
 const h=await setup({providers:[]});
 globalThis.__quotaSDK.host.activeConnectionId=()=>connection;
 globalThis.__quotaSDK.host.request=async method=>{if(method==='billing.state')return null;return connection==='first'?pending:{providers:[{slug:'second',name:'Second gateway',authenticated:true}]};};
 try{const b=document.querySelector('[data-quota-nav]');b.click();await h.tick();b.click();connection='second';b.click();await h.tick();release({providers:[{slug:'first',name:'First gateway',authenticated:true}]});await h.tick();const p=document.querySelector('[data-quota-surface]');assert.match(p.textContent,/Second gateway/);assert.doesNotMatch(p.textContent,/First gateway/);}finally{h.cleanup();}
});
test('A provider hidden in the model picker keeps no quota section', async () => {
  const h=await setup({providers:[{slug:'openai-codex',name:'OpenAI Codex',authenticated:true,usage:{windows:[{label:'Session',used_percent:23}]}},{slug:'venice',name:'Venice',authenticated:true}]},null,{providers:[{slug:'venice',name:'Venice',status:'ok',balances:[{label:'Credits',remaining:12.34,currency:'USD',scope:'account'}]}]});
  h.dom.window.localStorage.setItem('hermes.desktop.visible-models',JSON.stringify(['openai-codex::gpt-5.5','venice::']));
  try {
    document.querySelector('[data-quota-nav]').click();await h.tick();
    const text=document.querySelector('[data-quota-surface]').textContent;
    assert.match(text,/77% left/);assert.match(text,/OpenAI Codex/);
    assert.doesNotMatch(text,/Venice|12.34/);
  } finally {h.cleanup();}
});
test('An emptied model picker hides every provider from quota', async () => {
  const h=await setup({providers:[{slug:'openai-codex',name:'OpenAI Codex',authenticated:true,usage:{windows:[{label:'Session',used_percent:23}]}}]});
  h.dom.window.localStorage.setItem('hermes.desktop.visible-models',JSON.stringify([]));
  try {
    document.querySelector('[data-quota-nav]').click();await h.tick();
    const p=document.querySelector('[data-quota-surface]');
    assert.doesNotMatch(p.textContent,/OpenAI Codex|77% left/);
    assert.equal(p.querySelectorAll('.quota-provider').length,0);
  } finally {h.cleanup();}
});
test('Hidden-provider filtering also covers credit-only sections', async () => {
  const h=await setup({providers:[]},null,{providers:[{slug:'openrouter',name:'OpenRouter',status:'ok',balances:[{label:'Account balance',remaining:5,currency:'USD',scope:'account'}]}]});
  h.dom.window.localStorage.setItem('hermes.desktop.visible-models',JSON.stringify(['openrouter::']));
  try {
    document.querySelector('[data-quota-nav]').click();await h.tick();
    const p=document.querySelector('[data-quota-surface]');
    assert.doesNotMatch(p.textContent,/OpenRouter|5.00/);
    assert.equal(p.querySelectorAll('[data-quota-balance]').length,0);
  } finally {h.cleanup();}
});
test('Hiding one Token Plan region also hides its credit alias, but not the other region', async () => {
  const h=await setup({providers:[]},null,{providers:[{slug:'dashscope-token-plan',name:'Alibaba Token Plan International'},{slug:'dashscope-token-plan-cn',name:'Alibaba Token Plan China'}]});
  h.dom.window.localStorage.setItem('hermes.desktop.visible-models',JSON.stringify(['alibaba-token-plan::']));
  try {
    document.querySelector('[data-quota-nav]').click();await h.tick();
    const text=document.querySelector('[data-quota-surface]').textContent;
    assert.doesNotMatch(text,/Alibaba Token Plan International/);
    assert.match(text,/Alibaba Token Plan China/);
  } finally {h.cleanup();}
});
async function setup(payload, antigravity = null, credits = null, billing = null) {
  const dom = new JSDOM('<body><nav data-test-rail></nav><header><div data-slot="portal-sidebar-head-actions"></div></header><main data-test-workspace></main></body>', {url:'https://hermes.local'});
  for (const key of ['window','document','MutationObserver','HTMLElement']) globalThis[key] = dom.window[key];
  globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  const disposers=[], timers=new Set(), calls=[], contributions=[], navHistory=[];
  const workspace = document.querySelector('[data-test-workspace]');
  const rail = document.querySelector('[data-test-rail]');
  let activeEffects = [], currentRoute = '/', unmountRoute = null;
  function navigate(routePath) {
    navHistory.push(routePath);
    unmountRoute?.(); unmountRoute = null;
    currentRoute = routePath;
    const route = contributions.find(c => c.area === 'routes' && c.data?.path === routePath);
    if (!route) return;
    activeEffects = [];
    let vnode = route.render();
    while (typeof vnode?.type === 'function') vnode = vnode.type(vnode.props || {});
    const node = document.createElement(vnode.type);
    for (const [k, v] of Object.entries(vnode.props || {})) {
      if (k === 'ref' && v && typeof v === 'object') v.current = node;
      else if (k === 'className') node.className = v;
      else if (k !== 'children' && v !== undefined) node.setAttribute(k, String(v));
    }
    workspace.replaceChildren(node);
    const cleanups = activeEffects.map(fn => fn()).filter(fn => typeof fn === 'function');
    unmountRoute = () => { for (const fn of cleanups.reverse()) fn(); node.remove(); };
  }
  const atom={get:()=> 'default',subscribe:()=>()=>{}};
  globalThis.__quotaReact={useRef:initial=>({current:initial}),useEffect:fn=>{activeEffects.push(fn);}};
  globalThis.__quotaJsx={jsx:(type,props={})=>({type,props})};
  globalThis.__quotaSDK={host:{state:{profile:atom,gateway:atom},activeConnectionId:()=>null,navigate,request:async(method,params)=>{calls.push({method,params});const response=method==='billing.state'?billing:payload;if(response instanceof Error)throw response;return response;}},queryClient:{fetchQuery:async o=>o.queryFn()},PALETTE_AREA:'palette',ROUTES_AREA:'routes',SIDEBAR_NAV_AREA:'sidebar.nav'};
  const ctx={rest:async path=>{calls.push({method:'REST',params:path});const result=path==='/credits'?credits:antigravity;if(result instanceof Error)throw result;return result;},register:c=>{contributions.push(c);return ()=>{const i=contributions.indexOf(c);if(i>=0)contributions.splice(i,1);};},onDispose:fn=>disposers.push(fn),addEventListener:(target,type,fn,opts)=>{target.addEventListener(type,fn,opts);disposers.push(()=>target.removeEventListener(type,fn,opts));},setTimeout:(fn,ms)=>{const t=setTimeout(fn,ms);timers.add(t);return ()=>clearTimeout(t);}};
  let source; try {source=await readFile(path,'utf8')} catch {assert.fail('Quota plugin has not been implemented');}
  source=source
    .replace(/import\s*\{[^}]+\}\s*from\s*['"]react['"];?/, 'const {useEffect,useRef}=globalThis.__quotaReact;')
    .replace(/import\s*\{[^}]+\}\s*from\s*['"]react\/jsx-runtime['"];?/, 'const {jsx}=globalThis.__quotaJsx;')
    .replace(/import\s*\{[^}]+\}\s*from\s*['"]@hermes\/plugin-sdk['"];?/, 'const {host,queryClient,PALETTE_AREA,ROUTES_AREA,SIDEBAR_NAV_AREA}=globalThis.__quotaSDK;');
  const {default:plugin}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64')+'#'+Math.random());
  plugin.register(ctx);
  const nav = contributions.find(c => c.area === 'sidebar.nav');
  if (nav?.data?.path) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.quotaNav = '';
    btn.textContent = nav.data.label || '';
    btn.addEventListener('click', () => navigate(currentRoute === nav.data.path ? '/' : nav.data.path));
    rail.append(btn);
  }
  const tick=()=>new Promise(r=>setTimeout(r,20)); await tick();
  return {dom,calls,contributions,navHistory,navigate,tick,cleanup(){unmountRoute?.();unmountRoute=null;for(const t of timers)clearTimeout(t);for(const fn of disposers.reverse())fn();dom.window.close();}};
}
test('SuperGrok weekly remaining and prepaid dollars appear together', async () => {
  const h = await setup(
    {providers: [{slug: 'xai-oauth', name: 'xAI', authenticated: true}]},
    null,
    {providers: [{slug: 'xai-oauth', name: 'xAI', status: 'ok', balances: [{label: 'Prepaid balance', remaining: 12.5, currency: 'USD', scope: 'account'}]}],
     inventory: [{slug: 'xai-oauth', name: 'xAI', authenticated: true, plan_usage: {plan: 'SuperGrok Heavy'}, usage: {available: true, windows: [{label: 'Weekly', used_percent: 28.4, resets_at: '2099-01-07T00:00:00Z', scope: 'account'}]}}]},
  );
  try {
    document.querySelector('[data-quota-nav]').click();
    await h.tick();
    const p = document.querySelector('[data-quota-surface]');
    assert.match(p.textContent, /Weekly/);
    assert.match(p.textContent, /72% left/);
    assert.match(p.textContent, /12.50 USD/);
    assert.match(p.textContent, /SuperGrok Heavy/);
    assert.doesNotMatch(p.textContent, /28% left|Usage not available/);
    const meter = p.querySelector('[role="meter"]');
    assert.ok(meter);
    assert.equal(Number(meter.getAttribute('aria-valuenow')), 72);
  } finally { h.cleanup(); }
});
test('Omitted included usage is labeled and never drawn as a full gauge', async () => {
  const h = await setup(
    {providers: [{slug: 'xai-oauth', name: 'xAI', authenticated: true}]},
    null,
    {providers: [{slug: 'xai-oauth', name: 'xAI', status: 'ok', balances: [{label: 'Prepaid balance', remaining: 12.5, currency: 'USD', scope: 'account'}]}],
     inventory: [{slug: 'xai-oauth', name: 'xAI', authenticated: true, reasonCode: 'usage_omitted', plan_usage: {plan: 'SuperGrok'}}]},
  );
  try {
    document.querySelector('[data-quota-nav]').click();
    await h.tick();
    const p = document.querySelector('[data-quota-surface]');
    assert.match(p.textContent, /12.50 USD/);
    assert.match(p.textContent, /SuperGrok/);
    assert.match(p.textContent, /Included usage not reported/);
    assert.equal(p.querySelectorAll('[role="meter"]').length, 0);
    assert.doesNotMatch(p.textContent, /100% left|0% left/);
  } finally { h.cleanup(); }
});
test('chats-header button sits left of mark-all-read and opens the panel on its left side', async () => {
  const h=await setup({providers:[{slug:'openai-codex',name:'OpenAI Codex',authenticated:true,usage:{windows:[{label:'5 hour',used_percent:23,resets_at:'2099-01-01T00:00:00Z'}]}}]});
  try {
    const head=document.querySelector('[data-slot="portal-sidebar-head-actions"]');
    const markAll=document.createElement('button');markAll.type='button';markAll.setAttribute('aria-label','Mark all read');head.append(markAll);
    const quota=head.querySelector('[data-quota-header]');
    assert.ok(quota,'header button injected');
    assert.equal(head.firstElementChild,quota,'button is left of mark-all-read');
    assert.equal(quota.getAttribute('aria-haspopup'),'dialog');
    quota.click();await h.tick();
    const panel=document.querySelector('[data-quota-popover]');
    assert.ok(panel,'popover opens from the header button');
    assert.match(panel.textContent,/77% left/);
    assert.equal(panel.style.left,'auto','panel opens leftward from the button');
    assert.ok(panel.style.right && Number.parseInt(panel.style.right,10)>=0,'panel anchored by its right edge');
    assert.equal(quota.getAttribute('aria-expanded'),'true');
    document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(document.querySelector('[data-quota-popover]'),null,'Escape closes it');
    assert.equal(quota.getAttribute('aria-expanded'),'false');
  } finally {h.cleanup();}
});

test('SDK nav and palette command open quota page with remaining usage, not spent usage', async () => {
  const h=await setup({providers:[{slug:'openai-codex',name:'OpenAI Codex',authenticated:true,auth_type:'oauth',usage:{windows:[{label:'5 hour',used_percent:23,resets_at:'2099-01-01T00:00:00Z'}]}}]});
  try {
    const nav=h.contributions.find(c=>c.area==='sidebar.nav');
    assert.deepEqual(nav?.data,{path:'/quota',label:'Quota',codicon:'dashboard'});
    const palette=h.contributions.find(c=>c.area==='palette');
    assert.equal(palette?.data?.id,'quota-show');
    assert.equal(palette?.data?.label,'Show quota and balances');
    palette.data.run();
    await h.tick();
    assert.deepEqual(h.navHistory,['/quota']);
    const panel=document.querySelector('[data-quota-surface]');assert.ok(panel);assert.match(panel.textContent,/77% left/);assert.match(panel.textContent,/5 hour/);assert.match(panel.textContent,/Resets/);
    assert.equal(h.calls[0].method,'model.options');assert.equal(h.calls[0].params.refresh,false);
  } finally {h.cleanup();}
});
test('Token Plan quota windows render remaining percent without an empty-balance note', async () => {
  const h=await setup({providers:[{slug:'alibaba-token-plan',name:'Alibaba Cloud (Token Plan)',authenticated:true,usage:{windows:[{label:'Monthly quota',used_percent:37.5,resets_at:'2099-01-01T00:00:00Z'}]}}]},null,{providers:[{slug:'alibaba-token-plan',name:'Alibaba Cloud (Token Plan)',status:'ok',balances:[]}]});
  try {
    document.querySelector('[data-quota-nav]').click();await h.tick();
    const p=document.querySelector('[data-quota-surface]');
    assert.match(p.textContent,/63% left/);assert.match(p.textContent,/Monthly quota/);
    assert.doesNotMatch(p.textContent,/Balance not reported|No balance API/);
  } finally {h.cleanup();}
});
test('Token Plan without a console session explains the sign-in instead of a generic unsupported note', async () => {
  const h=await setup({providers:[{slug:'alibaba-token-plan',name:'Alibaba Cloud (Token Plan)',authenticated:true}]},null,{providers:[{slug:'alibaba-token-plan',name:'Alibaba Cloud (Token Plan)',status:'unsupported',messageCode:'console_signin_required',balances:[]}]});
  try {
    document.querySelector('[data-quota-nav]').click();await h.tick();
    const p=document.querySelector('[data-quota-surface]');
    assert.match(p.textContent,/console sign-in/i);assert.match(p.textContent,/bl auth login --console/);
    assert.doesNotMatch(p.textContent,/No balance API available/);
  } finally {h.cleanup();}
});
