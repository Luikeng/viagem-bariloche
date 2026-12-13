/* Ponte entre o site e a planilha Google (Apps Script).
   Imita a interface usada pelo site (db, user, sample), sem conta para ninguém.
   Não é um sistema de segurança: quem tem o link pode ler e escrever. */
(function(){
  'use strict';
  const URL_=String(window.API_URL||'').trim();
  const POLL_MS=5000;
  const LS_ID='bariloche.pid',LS_NAME='bariloche.nome';
  const store={};              // coleção -> {id: dados}
  const listeners=[];          // {kind:'doc'|'col', coll, id, limit, desc, cb}
  let loaded=false,aiOn=false,lastErr=null,firstLoad=null;

  const rid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,10);
  function pid(){let v='';try{v=localStorage.getItem(LS_ID)||'';}catch(e){}
    if(!/^[a-z0-9]{8,40}$/.test(v)){v='p'+rid();try{localStorage.setItem(LS_ID,v);}catch(e){}}return v;}
  function myName(){try{return (localStorage.getItem(LS_NAME)||'').trim();}catch(e){return '';}}
  const ME=pid();

  function err(code,msg){const e=new Error(msg||code);e.code=code;return e;}
  async function get(){
    const r=await fetch(URL_+'?a=all&t='+Date.now(),{method:'GET',redirect:'follow',cache:'no-store'});
    if(!r.ok)throw err('unavailable','HTTP '+r.status);
    return r.json();
  }
  async function post(body){
    // text/plain evita a verificação prévia do navegador (CORS) no Apps Script
    const r=await fetch(URL_,{method:'POST',redirect:'follow',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({...body,pid:ME})});
    if(!r.ok)throw err('unavailable','HTTP '+r.status);
    const j=await r.json();
    if(j&&j.error)throw err(j.error,j.message);
    return j;
  }

  function snapDoc(coll,id){const d=store[coll]&&store[coll][id];
    return {id,exists:!!d,data:()=>d?JSON.parse(JSON.stringify(d)):undefined,metadata:{fromCache:!loaded}};}
  function snapCol(l){let ids=Object.keys(store[l.coll]||{});
    if(l.order){const f=l.order;ids.sort((a,b)=>{const x=+((store[l.coll][a]||{})[f])||0,y=+((store[l.coll][b]||{})[f])||0;return l.desc?y-x:x-y;});}
    if(l.limit)ids=ids.slice(0,l.limit);
    const docs=ids.map(id=>snapDoc(l.coll,id));
    return {docs,empty:!docs.length,size:docs.length,metadata:{fromCache:!loaded}};}
  function notify(coll){for(const l of listeners){if(coll&&l.coll!==coll)continue;
    try{l.cb(l.kind==='doc'?snapDoc(l.coll,l.id):snapCol(l));}catch(e){console.error(e);}}}

  async function refresh(){
    if(!URL_)return;
    try{const j=await get();
      if(j&&j.data&&typeof j.data==='object'){for(const k of Object.keys(store))if(!(k in j.data))store[k]={};
        for(const k of Object.keys(j.data))store[k]=j.data[k]||{};}
      aiOn=!!(j&&j.ai);loaded=true;lastErr=null;notify();
    }catch(e){lastErr=e;for(const l of listeners)if(l.onErr&&!loaded)try{l.onErr(e);}catch(_){}}
  }
  let timer=null;
  function schedule(){clearTimeout(timer);timer=setTimeout(async()=>{if(!document.hidden)await refresh();schedule();},POLL_MS);}
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){refresh();schedule();}});

  /* ---------- nome da pessoa (sem conta) ---------- */
  let askName=null;
  function nameDialog(){
    if(askName)return askName;
    askName=new Promise(res=>{
      const d=document.getElementById('nameDlg'),f=document.getElementById('nameForm'),i=document.getElementById('nameIn'),x=document.getElementById('nameX');
      if(!d){const n=(prompt('Como você se chama? (aparece para o grupo)')||'').trim().slice(0,30);res(n);return;}
      i.value=myName();d.hidden=false;setTimeout(()=>i.focus(),30);
      const done=v=>{d.hidden=true;f.onsubmit=null;x.onclick=null;res(v);};
      f.onsubmit=e=>{e.preventDefault();done(i.value.trim().slice(0,30));};
      x.onclick=()=>done('');
    }).then(async n=>{askName=null;if(n){await setName(n);}return n;});
    return askName;
  }
  async function setName(n){
    try{localStorage.setItem(LS_NAME,n);}catch(e){}
    store.people=store.people||{};store.people[ME]={name:n};notify('people');paintName();
    try{await post({a:'set',c:'people',id:ME,d:{name:n}});}catch(e){console.warn(e);}
  }
  async function needName(){if(myName())return true;const n=await nameDialog();if(!n)throw err('no_name','Sem nome');return true;}
  function paintName(){const b=document.getElementById('meName');if(b)b.textContent=myName()||'escolher nome';}

  /* ---------- db ---------- */
  function write(coll,id,data){
    const prev=store[coll]&&store[coll][id];
    store[coll]=store[coll]||{};
    if(data===null)delete store[coll][id];else store[coll][id]=JSON.parse(JSON.stringify(data));
    notify(coll);
    return {undo(){store[coll]=store[coll]||{};if(prev===undefined)delete store[coll][id];else store[coll][id]=prev;notify(coll);}};
  }
  const db={
    doc(path){const [coll,id]=String(path).split('/');
      return {
        async set(data){await needName();const w=write(coll,id,data);
          try{await post({a:'set',c:coll,id,d:data});}catch(e){w.undo();refresh();throw e;}},
        async delete(){await needName();const w=write(coll,id,null);
          try{await post({a:'del',c:coll,id});}catch(e){w.undo();refresh();throw e;}},
        onSnapshot(cb,onErr){const l={kind:'doc',coll,id,cb,onErr};listeners.push(l);if(loaded)cb(snapDoc(coll,id));
          return ()=>{const i=listeners.indexOf(l);if(i>=0)listeners.splice(i,1);};}
      };},
    collection(coll){const q={order:null,desc:false,limit:0};
      const api={orderBy(f,dir){q.order=f;q.desc=dir==='desc';return api;},limit(n){q.limit=n;return api;},
        onSnapshot(cb,onErr){const l={kind:'col',coll,cb,onErr,...q};listeners.push(l);if(loaded)cb(snapCol(l));
          return ()=>{const i=listeners.indexOf(l);if(i>=0)listeners.splice(i,1);};}};
      return api;}
  };

  /* ---------- user ---------- */
  const user={
    async id(){return ME;},
    async can(){return true;},
    async profiles(ids){const o={};for(const i of ids)o[i]={name:((store.people||{})[i]||{}).name||''};return o;}
  };

  /* ---------- sample (Claude, pelo Apps Script) ---------- */
  async function sample(prompt,opts){
    opts=opts||{};
    if(opts.signal&&opts.signal.aborted){const e=new Error('Abortado');e.name='AbortError';throw e;}
    let j;
    const p=post({a:'ai',prompt:String(prompt).slice(0,24000),q:String(opts.q||'').slice(0,2000),onde:String(opts.onde||'').slice(0,20),nome:myName()});
    if(opts.signal){j=await new Promise((res,rej)=>{opts.signal.addEventListener('abort',()=>{const e=new Error('Abortado');e.name='AbortError';rej(e);},{once:true});p.then(res,rej);});}
    else j=await p;
    if(j.error==='off')throw err('not_granted');
    const text=String(j.text||'');
    if(opts.onText)opts.onText({text});
    return {text};
  }

  window.PUB={
    me:ME,name:myName,changeName:()=>nameDialog(),
    nameOf:id=>((store.people||{})[id]||{}).name||'',
    ready:()=>firstLoad,configured:!!URL_,aiOn:()=>aiOn
  };
  window.claude={use(n){
    if(!URL_)return Promise.resolve(null);
    if(n==='db')return firstLoad.then(()=>db);
    if(n==='user')return Promise.resolve(user);
    if(n==='sample')return firstLoad.then(()=>aiOn?sample:null);
    return Promise.resolve(null);
  }};
  firstLoad=URL_?refresh().then(()=>{schedule();}):Promise.resolve();
  document.addEventListener('DOMContentLoaded',paintName);
  if(document.readyState!=='loading')setTimeout(paintName,0);
})();
