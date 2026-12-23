window.BENCH=(()=>{
const SR=44100,md=x=>((x%12)+12)%12;
let seed=1;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
const MAJ={I:[0,''],ii:[2,'m'],iii:[4,'m'],IV:[5,''],V:[7,''],vi:[9,'m']},MIN={i:[0,'m'],iv:[5,'m'],v:[7,'m'],V:[7,''],VI:[8,''],III:[3,''],VII:[10,'']};
const IV={'':[0,4,7],'m':[0,3,7],'7':[0,4,7,10],'7M':[0,4,7,11],'m7':[0,3,7,10]};
const f=m=>440*2**((m-69)/12);
function song({k,m,prog,len=40,chordDur=2,voice=1,drums=1,sev=0,modAt=0,modBy=2,inst=1,guitar=0}){
  const n=Math.floor(len*SR),x=new Float32Array(n),truth=[],mel=[];const beat=chordDur/4;
  let t=0,i=0,lastPc=null;
  while(t<len){const kk=modAt&&t>=modAt?md(k+modBy):k;const [d,q0]=(m?MIN:MAJ)[prog[i%prog.length]];const r=md(kk+d);
    let q=q0;if(sev&&rnd()<.5)q=q0==='m'?'m7':(d===7?'7':'7M');
    truth.push({t0:t,t1:t+chordDur,k:kk,m,r,q:q0});
    const ivs=IV[q];const s0=Math.floor(t*SR);
    // teclado/violão: acorde em 4 batidas
    if(inst)for(let b=0;b<4;b++){const st=s0+Math.floor(b*beat*SR);for(const iv of ivs){let mm=r+iv+48;while(mm<52)mm+=12;while(mm>71)mm-=12;const fr=f(mm);
      for(let j=0;j<Math.floor(beat*SR)&&st+j<n;j++){const tt=j/SR;let v=0;for(let h=1;h<=6;h++)v+=Math.sin(2*Math.PI*fr*h*tt)/(h*h*.6+.4);x[st+j]+=.12*v*Math.exp(-tt*3)}}}
    // baixo
    if(inst&&!guitar)for(let b=0;b<4;b+=2){const st=s0+Math.floor(b*beat*SR),fr=f(36+md(r-0));for(let j=0;j<Math.floor(2*beat*SR)&&st+j<n;j++){const tt=j/SR;x[st+j]+=.35*(Math.sin(2*Math.PI*fr*tt)+.4*Math.sin(4*Math.PI*fr*tt))*Math.exp(-tt*1.5)}}
    // voz: frases que andam por grau conjunto e terminam na tônica quando o acorde da tônica chega
    if(voice){const scale=(m?[0,2,3,5,7,8,10]:[0,2,4,5,7,9,11]).map(v=>md(kk+v));const isTon=d===0;
      for(let b=0;b<4;b++){let pc;
        if(isTon&&i>0&&b<2)pc=md(kk);                         // fim de frase: tônica longa
        else{const cur=lastPc==null?md(r+ivs[0]):lastPc;let si=scale.indexOf(cur);if(si<0)si=0;
          const cand=[scale[(si+6)%7],scale[(si+1)%7],md(r+ivs[Math.floor(rnd()*3)])];pc=cand[Math.floor(rnd()*3)]}
        lastPc=pc;let mm=60+pc;if(mm<62)mm+=12;
        if(!(isTon&&i>0&&b===1))mel.push({t0:t+b*beat,t1:t+(b+(isTon&&i>0&&b===0?2:1))*beat,pc:md(mm)});
        if(isTon&&i>0&&b===1)continue;
        const L=(isTon&&i>0&&b===0?2:1)*beat,st=s0+Math.floor(b*beat*SR),fr=f(mm);let ph=0;
        for(let j=0;j<Math.floor(L*SR)&&st+j<n;j++){const tt=j/SR,vib=1+.006*Math.sin(2*Math.PI*5.5*tt);ph+=2*Math.PI*fr*vib/SR;let v=0;for(let h=1;h<=8;h++)v+=Math.sin(h*ph)*(h===1?1:h<4?.6:.25)/h;
          const env=Math.min(1,tt*30)*Math.min(1,(L-tt)*30)*(L-tt>.15||true?1:1);x[st+j]+=voice*.28*v*env}}}
    // bateria
    if(drums){for(let b=0;b<4;b++){const st=s0+Math.floor(b*beat*SR);
      if(b%2===0)for(let j=0;j<SR*.25&&st+j<n;j++){const tt=j/SR;x[st+j]+=drums*.6*Math.sin(2*Math.PI*(50+80*Math.exp(-tt*30))*tt)*Math.exp(-tt*12)}
      if(b%2===1)for(let j=0;j<SR*.15&&st+j<n;j++){const tt=j/SR;x[st+j]+=drums*.35*(rnd()*2-1)*Math.exp(-tt*25)}
      for(let hh=0;hh<2;hh++){const s2=st+Math.floor(hh*beat/2*SR);let p=0;for(let j=0;j<SR*.04&&s2+j<n;j++){const w=rnd()*2-1;x[s2+j]+=drums*.12*(w-p)*Math.exp(-j/SR*80);p=w}}}}
    t+=chordDur;i++}
  let mx=0;for(const v of x)mx=Math.max(mx,Math.abs(v));for(let j=0;j<n;j++)x[j]*=.7/mx;
  return{x,truth,mel}}
function run(opts){if(opts.w)__tv.setW(...opts.w);if(opts.v)__tv.setV(...opts.v);if(opts.h)__tv.setH(...opts.h);const {x,truth,mel}=song(opts);const E=__tv.Engine();const hop=Math.floor(SR/30),N=8192;let fa=0,mods=0,rel=0,firstOK=null,okAfter=0,cntAfter=0,chOK=0,chN=0,nOK=0,nBad=0,nBlank=0,lastBad=0;
  let modOK=null;const tl=[];let lk='';
  for(let s=N;s<x.length;s+=hop){const t=s/SR;const ev=E.step(x.subarray(s-N,s),SR,t);if(ev.mod&&E.mod)mods++;if(!opts.voice&&opts.voice!==undefined&&E.curNote!=null)fa++;
    {const kk=E.key?E.key.k+(E.key.m?'m':''):'-';if(kk!==lk){tl.push(t.toFixed(1)+':'+kk+(E.mod?'*':''));lk=kk}}
    const tr=truth.find(z=>t>=z.t0&&t<z.t1);if(!tr)continue;const ok=E.key&&E.key.k===tr.k&&E.key.m===tr.m;
    if(ok&&firstOK===null)firstOK=t;
    if(opts.modAt&&t>opts.modAt&&ok&&modOK===null)modOK=t-opts.modAt;
    if(t>15&&(!opts.modAt||t<opts.modAt)){cntAfter++;if(ok)okAfter++;else if(E.key&&E.key.m!==tr.m&&md(E.key.k-tr.k)===(tr.m?3:9))rel++}
    if(t-tr.t0>.7){chN++;const c=E.curChord;if(c&&c.r===tr.r&&__tv.triad(c.q)===tr.q)chOK++}
    const me=mel.find(z=>t-z.t0>.25&&t<z.t1);if(me){if(E.curNote==null)nBlank++;else if(md(E.curNote)===me.pc)nOK++;else nBad++}}
  return{fa,mods,rel:cntAfter?rel/cntAfter:0,firstOK,keyPct:cntAfter?okAfter/cntAfter:0,chord:chN?chOK/chN:0,note:{ok:nOK,bad:nBad,blank:nBlank},modOK,tl,final:E.key&&(E.key.k+(E.key.m?'m':''))}}
return{song,run,setSeed:s=>seed=s}})();
