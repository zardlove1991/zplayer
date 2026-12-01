// 手机端选集页自包含 H5（对齐 Electron share-server.js 的 /watch 页职责）。
// 页面只拿 index/name 列表，真实播放地址在每次点播时由 /api/resolve 现取——
// 原始条目可能是播放页形态，桌面渲染层按 shareId 注册的 resolver 才是解析事实源。
// token 由桌面注入，所有 API 同源相对请求（手机从哪个网卡进，媒体流就回哪个 IP）。

pub fn page_html(id: &str, token: &str) -> String {
    PAGE.replace("__ID__", id).replace("__TOKEN__", token)
}

const PAGE: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>ZPlayer 分享</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#0d0d12;color:#f4f1e8;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
header{padding:16px 16px 8px;display:flex;align-items:baseline;gap:8px}
h1{font-size:17px;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.source{font-size:11px;color:#9aa4bb;white-space:nowrap}
video{width:100%;aspect-ratio:16/9;background:#000;display:block}
#ctrl{display:flex;gap:6px;flex-wrap:wrap;padding:10px 12px}
button{border:1px solid #333c52;border-radius:9px;background:#1a2130;color:#e8ecf5;padding:8px 11px;font-size:13px;cursor:pointer}
button:active{transform:scale(.96)}
#eps{display:grid;grid-template-columns:repeat(auto-fill,minmax(64px,1fr));gap:8px;padding:6px 12px 24px}
#eps button{padding:10px 2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#eps button.on{background:#5b8cff;border-color:#5b8cff;color:#fff}
#msg{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);max-width:86vw;background:#2a1720;color:#ffd9de;border:1px solid #7c3344;border-radius:10px;padding:9px 14px;display:none;z-index:9}
#msg.show{display:block}
.hint{padding:0 12px 10px;color:#9aa4bb;font-size:12px}
</style>
</head>
<body>
<header><h1 id="title">ZPlayer 分享</h1><span class="source" id="source"></span></header>
<video id="v" controls playsinline webkit-playsinline></video>
<div id="ctrl">
<button id="prev">上一集</button><button id="next">下一集</button>
<button id="back"> Seek -10s</button><button id="fwd">Seek +10s</button>
<button id="volup">音量+</button><button id="voldn">音量-</button>
</div>
<div class="hint" id="hint"></div>
<div id="eps"></div>
<div id="msg"></div>
<script>
const TOKEN='__TOKEN__', ID='__ID__';
const v=document.getElementById('v');
let eps=[],cur=0,hls=null,msgTimer=null;
const api=p=>p+(p.indexOf('?')<0?'?':'&')+'token='+TOKEN;
function msg(text){
  const box=document.getElementById('msg');box.textContent=text;box.classList.add('show');
  clearTimeout(msgTimer);msgTimer=setTimeout(()=>box.classList.remove('show'),4000);
}
function loadScript(src){return new Promise((ok,bad)=>{const s=document.createElement('script');s.src=src;s.onload=ok;s.onerror=bad;document.head.appendChild(s)})}
async function load(){
  try{
    const cfg=await fetch(api('/api/episodes/'+ID)).then(r=>r.json());
    if(cfg.error) throw new Error(cfg.error);
    document.getElementById('title').textContent=cfg.title||'ZPlayer';
    document.getElementById('source').textContent=cfg.sourceName||'';
    if(cfg.totalItems>cfg.episodes.length) document.getElementById('hint').textContent='仅收录前 '+cfg.episodes.length+' 项（共 '+cfg.totalItems+' 项）';
    eps=cfg.episodes||[];
    const box=document.getElementById('eps');box.innerHTML='';
    eps.forEach((ep,i)=>{
      const b=document.createElement('button');b.textContent=ep.name||('第 '+(i+1)+' 项');
      b.onclick=()=>play(i);box.appendChild(b);
    });
    if(eps.length) play(Math.min(cfg.currentIndex||0,eps.length-1));
  }catch(e){msg('加载失败：'+(e.message||e))}
}
async function play(i){
  if(i<0||i>=eps.length)return;
  cur=i;
  [...document.getElementById('eps').children].forEach((b,n)=>b.classList.toggle('on',n===i));
  msg('正在解析播放地址…');
  try{
    const r=await fetch(api('/api/resolve?share='+ID+'&ep='+i)).then(x=>x.json());
    if(r.error) throw new Error(r.error);
    if(hls){hls.destroy();hls=null}
    if(r.type==='hls'&&!v.canPlayType('application/vnd.apple.mpegurl')){
      if(!window.Hls) await loadScript(api('/hls.min.js'));
      hls=new Hls();hls.loadSource(r.url);hls.attachMedia(v);
    }else{v.src=r.url;v.load()}
    await v.play().catch(()=>{});
    document.getElementById('msg').classList.remove('show');
  }catch(e){msg('播放失败：'+(e.message||e))}
}
function cmd(type,extra){
  const c=Object.assign({type:type},extra||{});
  return fetch(api('/api/remote?share='+ID+'&cmd='+encodeURIComponent(JSON.stringify(c))))
    .then(r=>r.json()).catch(()=>({}));
}
document.getElementById('prev').onclick=()=>play(cur-1);
document.getElementById('next').onclick=()=>play(cur+1);
document.getElementById('back').onclick=()=>{v.currentTime=Math.max(0,v.currentTime-10);cmd('seekBy',{value:-10})};
document.getElementById('fwd').onclick=()=>{v.currentTime=Math.min(v.duration||0,v.currentTime+10);cmd('seekBy',{value:10})};
document.getElementById('volup').onclick=()=>{v.volume=Math.min(1,v.volume+0.1);cmd('volume',{value:v.volume})};
document.getElementById('voldn').onclick=()=>{v.volume=Math.max(0,v.volume-0.1);cmd('volume',{value:v.volume})};
v.addEventListener('play',()=>cmd('toggle',{value:true}));
v.addEventListener('pause',()=>cmd('toggle',{value:false}));
setInterval(()=>{if(!v.paused&&v.duration&&isFinite(v.currentTime))
  cmd('progress',{ep:cur,t:Math.floor(v.currentTime),dur:Math.floor(v.duration)})},30000);
load();
</script>
</body></html>"#;
