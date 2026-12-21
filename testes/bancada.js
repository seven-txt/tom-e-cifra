const {chromium}=require('playwright');
const cfg=JSON.parse(process.argv[2]||'{}');
(async()=>{const b=await chromium.launch();const p=await b.newPage();p.on('pageerror',e=>console.log('ERR',e.message));
await p.goto('file://'+require('path').resolve(__dirname,'../aovivo.html'));await p.addScriptTag({path:require('path').join(__dirname,'musicas-simuladas.js')});
const r=await p.evaluate((cfg)=>{const MAJP=[['I','V','vi','IV'],['vi','IV','I','V'],['I','IV','V','IV'],['ii','V','I','I'],['I','iii','IV','V']],MINP=[['i','VI','III','VII'],['i','iv','V','i'],['i','VII','VI','VII']];
  const out=[];BENCH.setSeed(7);
  for(let k=0;k<12;k++)for(const m of[0,1]){const P=m?MINP:MAJP;const prog=P[k%P.length];
    const o=Object.assign({k,m,prog,len:cfg.len||36},cfg.o||{});const r=BENCH.run(o);out.push({k,m,prog:prog.join('-'),...r})}
  return out},cfg);
const S=a=>a.reduce((x,y)=>x+y,0);
const sf={first:[],pct:[],ch:[],ok:0,bad:0,blank:0,mod:[],never:0};
for(const x of r){if(x.firstOK==null)sf.never++;else sf.first.push(x.firstOK);sf.pct.push(x.keyPct);sf.rel=(sf.rel||0)+x.rel;sf.fa=(sf.fa||0)+x.fa;sf.mods=(sf.mods||0)+x.mods;sf.ch.push(x.chord);sf.ok+=x.note.ok;sf.bad+=x.note.bad;sf.blank+=x.note.blank;if(cfg.o&&cfg.o.modAt)sf.mod.push(x.modOK);
  if(x.keyPct<.9||cfg.v)console.log(x.k,x.m,x.prog,'first',x.firstOK&&x.firstOK.toFixed(1),'pct',x.keyPct.toFixed(2),'ch',x.chord.toFixed(2),'final',x.final,'mod',x.modOK,x.tl.join(' '))}
const med=a=>{a=a.filter(v=>v!=null).sort((x,y)=>x-y);return a.length?a[a.length>>1].toFixed(1):'-'};
const nt=sf.ok+sf.bad+sf.blank;
console.log(`TOM: acerto médio depois de 15s ${(100*S(sf.pct)/r.length).toFixed(0)}% | tempo mediano até acertar ${med(sf.first)}s | relativo maior/menor ${(100*sf.rel/r.length).toFixed(0)}% | nunca acertou ${sf.never}/${r.length}`);
console.log(`avisos de mudança: ${sf.mods} | quadros com nota falsa (sem voz): ${sf.fa}`);console.log(`ACORDES: ${(100*S(sf.ch)/r.length).toFixed(0)}% | NOTA: certa ${(100*sf.ok/nt).toFixed(0)}% errada ${(100*sf.bad/nt).toFixed(0)}% vazia ${(100*sf.blank/nt).toFixed(0)}%`);
if(sf.mod.length)console.log(`MODULAÇÃO: tempo mediano ${med(sf.mod)}s, não achou ${sf.mod.filter(v=>v==null).length}/${sf.mod.length}`);
await b.close()})();
