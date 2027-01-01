let N=240,frames=[];

const $=id=>document.getElementById(id),col=['#000000','#ffffff','#ff0000','#ffff00','#0000ff','#00ff00'],init=['#282637','#dbded8','#b4413a','#e3bc42','#354d92','#44805c'],rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)),raw=col.map(rgb),cl=(x,a=0,b=255)=>Math.max(a,Math.min(b,x)),Y=p=>.213*p[0]+.715*p[1]+.072*p[2];
function chart(){
let a=new Uint8ClampedArray(4*N*N);
for(let y=0;y<N;y++)for(let x=0;x<N;x++){
let n=Math.floor(x*6/N),k=Math.floor(x*16/N),t=(x*5+y*7)%16;
let c=y<N/4?n:y<N/2?+(t<Math.round(k*16/15)):y<3*N/4?((x+y)%2?n:+(y<5*N/8)): [x+y,(x>>1)+(y>>1),x,y,x>>1,y>>1][n]%2;
a.set([...raw[c],255],4*(N*y+x))}return a}
function tone(src,v){
let [zoom,x,y,black,lift,edge,sat,guard]=v,L=new Float32Array(N*N),buf=new Uint8ClampedArray(4*N*N);
for(let i=0;i<L.length;i++)L[i]=Y(src.subarray(i*4,i*4+3));
for(let i=0;i<L.length;i++){
let l=L[i],sum=0,n=0;
for(let dy=-4;dy<=4;dy+=2)for(let dx=-4;dx<=4;dx+=2){
let j=i+N*dy+dx;if(j<0||j>=N*N||i%N+dx<0||i%N+dx>=N)continue;sum+=L[j];n++}
let t=cl((l-black)/(255-black),0,1),q=255*t**(1-lift*.006)+cl((l-sum/n)*edge*.013,-28,28)*Math.min(1,t*12,(1-t)*6);
for(let k=0;k<3;k++)buf[4*i+k]=q+(src[4*i+k]-l)*sat/100*Math.min(1,t*18);
buf[4*i+3]=255}return buf}
const stucki=[[0,8,4],[2,4,8,4,2],[1,2,4,2,1]];
const modes=[
 {name:'補正のみ / Einky用'},
 {name:'Stucki',lines:stucki,divisor:42},
 {name:'Floyd–Steinberg',lines:[[0,7],[3,5,1]],divisor:16,jitter:40},
 {name:'白黒 / Stucki',lines:stucki,divisor:42,mono:true},
 // Atkinson distributes only 6/8 of the error.
 {name:'Atkinson',lines:[[0,1,1],[1,1,1],[1]],divisor:8},
 {name:'ディザなし',lines:[]}
];
// Average reflected light in linear RGB, scaled to the existing 0–255 error units.
const linearRGB=Float32Array.from({length:256},(_,i)=>{
 let v=i/255;
 return 255*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
});
// Repeatable threshold variation affects ink selection only, never the error balance.
function thresholdOffset(i,amplitude){
 let h=Math.imul(i+1,0x9e3779b1);
 h=Math.imul(h^(h>>>16),0x85ebca6b);
 return (h/2147483648)*amplitude
}
function dither(src,ink,guard,mode,linear=false,adaptive=false){
adaptive=adaptive&&mode.lines.length>0;
linear=linear&&!mode.mono&&mode.lines.length>0;
if(linear)ink=ink.map(p=>p.map(v=>linearRGB[v]));
let err=new Float32Array(3*N*N),out=new Uint8ClampedArray(4*N*N),lines=mode.lines,cnt=0;
let targets=raw.map((p,n)=>p.map((_,k)=>255*(ink[n][k]-ink[0][k])/Math.max(10,ink[1][k]-ink[0][k])));
for(let y=0;y<N;y++)for(let j=0;j<N;j++){
let dir=y%2?-1:1,x=dir<0?(N-1)-j:j,i=y*N+x,z=i*3,p=src.subarray(i*4,i*4+3),l=Y(p),c=Math.max(...p)-Math.min(...p),mono=mode.mono||c<=guard*.38;
let color=linear?[linearRGB[p[0]],linearRGB[p[1]],linearRGB[p[2]]]:p;
let gray=mono?Y(color)+Y(err.subarray(z,z+3)):0;
let u=[0,1,2].map(k=>mono?gray:color[k]+err[z+k]),best=Infinity,id=0;
let offset=adaptive?thresholdOffset(i,mode.jitter??22):0;
for(let n=0;n<(mono?2:6);n++){
let q=targets[n],r=u[0]+offset-q[0],g=u[1]+offset-q[1],b=u[2]+offset-q[2],score=r*r+g*g+b*b+1.5*(.213*r+.715*g+.072*b)**2;
if(score<best){best=score;id=n}}
if(l<2)id=0;if(l>254)id=1;
out.set(raw[id],i*4);out[i*4+3]=255;if(id>1)cnt++;
if(l<2||l>254)continue;
for(let dy=0;dy<lines.length&&y+dy<N;dy++){
let row=lines[dy];for(let a=0;a<row.length;a++){
let xx=x+dir*(a-(dy?row.length>>1:0));if(xx<0||xx>(N-1)||!row[a])continue;
let h=(y+dy)*N+xx,f=row[a]/mode.divisor;
if(adaptive){
 // Stop propagation across strong color edges, even at equal luminance.
 let t=h*4,d=Math.max(Math.abs(p[0]-src[t]),Math.abs(p[1]-src[t+1]),Math.abs(p[2]-src[t+2]));
 if(d>=96)continue;
 if(d>24)f*=(96-d)/72
}else if(Math.abs(l-Y(src.subarray(h*4,h*4+3)))>75)f*=.45;
for(let k=0;k<3;k++)err[3*h+k]+=cl(u[k]-targets[id][k],-170,170)*f
}}}return [out,cnt]}
function pack(frame,map,low){
if(!frame||frame.length!==N*N*4)throw Error('元画像を選択してください');
if(new Set(map).size!==6||map.some(x=>!Number.isInteger(x)||x<0||x>15))throw Error('コードには重複しない0〜15の整数を指定してください');
let buf=new Uint8Array(N*N/2);
for(let i=0;i<N*N;i++){let id=raw.findIndex(p=>p.every((v,k)=>v===frame[4*i+k]));if(id<0)throw Error('パレット外');buf[i>>1]|=map[id]<<(((i&1)===low)?4:0)}return buf}
// Analyze the uncorrected crop so repeated previews never compound adjustments.
function autoSettings(src){
 let hist=new Uint32Array(256),count=0,chroma=0;
 for(let i=0;i<src.length;i+=4){
  let r=src[i],g=src[i+1],b=src[i+2],lo=Math.min(r,g,b);
  if(lo===255)continue; // Includes white padding around non-square images.
  hist[Math.round(.213*r+.715*g+.072*b)]++;
  chroma+=Math.max(r,g,b)-lo;count++
 }
 function percentile(f){
  let rank=Math.ceil(count*f);
  for(let i=0;i<256;i++)if((rank-=hist[i])<=0)return i;
  return 255
 }
 let low=percentile(.02),mid=percentile(.5),span=percentile(.98)-low;
 if(!count||span<12)return [0,0,0,100,0];
 // Limit black clipping and gamma lift on deliberately dark images.
 let black=Math.round(Math.min(24,low*.4,span*.18));
 let lift=Math.round(cl((140-mid+black)*.48,0,55));
 let edge=Math.round(cl(32-span*.1,8,28)),c=chroma/count;
 let sat=c<4?100:Math.round(100+cl((95-c)*.24,0,18));
 let guard=Math.round(cl(52-c*.4,16,52));
 return [black,lift,edge,sat,guard]
}
const presets=[[100,50,0,13,50,38,125,52],[100,50,50,3,30,25,110,38],[100,50,50,0,8,8,105,25],[100,50,50,0,0,0,100,0]];
let photo,timer,colors=init.slice();
try{let a=JSON.parse(localStorage.xyza3);if(Array.isArray(a)&&a.length===6&&a.every(h=>/^#[a-f0-9]{6}$/i.test(h)))colors=a}catch{}
function paint(canvas,buf){canvas.getContext('2d').putImageData(new ImageData(buf,N,N),0,0)}

let panels=modes.map(({name,mono},i)=>{
let letter=String.fromCharCode(65+i),s=document.createElement('section');
if(i)$('target').add(new Option(letter+'　'+name,i));
s.innerHTML='<h2>'+letter+'　'+(i&&!mono?'6色 / ':'')+name+'</h2><canvas width="240" height="240"></canvas><p>画像を選択してください</p><a download="XYZA-'+N+'-'+letter+'.png">PNG を保存</a>';
$('grid').append(s);return s});
$('target').add(new Option('テストパターン',0));
function schedule(){clearTimeout(timer);timer=setTimeout(render,90)}
let autoActive=false;
let inputs=['倍率 %','左右位置','上下位置','黒レベル','暗部補正','輪郭補正','彩度 %','色ノイズ抑制'].map((name,i)=>{
let lab=document.createElement('label');if(i<3)return {value:0,oninput(){}};lab.innerHTML=name+'<output></output><input type="range" min="'+(i?0:100)+'" max="'+[300,100,100,45,100,100,200,100][i]+'">';$('controls').append(lab);let t=lab.lastChild;t.oninput=()=>{if(autoActive){autoActive=false;$('autoNote').textContent='手動調整中です。「戻す」で自動補正を再開します。'}lab.querySelector('output').textContent=t.value;schedule()};return t});
function setAdjustments(values){
 values.forEach((v,i)=>{
  let t=inputs[i+3];t.value=v;t.parentElement.querySelector('output').textContent=t.value
 })
}
function reset(){
 autoActive=$('preset').value==='auto';
 $('autoNote').textContent=autoActive?'切り抜きに合わせて自動補正します。スライダーを動かすと手動調整に切り替わります。':'';
 if(!autoActive)setAdjustments(presets[$('preset').selectedIndex].slice(3));
 else if(!photo)setAdjustments([0,0,0,100,0]);
 schedule()
}
$('preset').onchange=$('reset').onclick=reset;reset();
let wells=['黒','白','赤','黄','青','緑'].map((name,i)=>{let a=document.createElement('label');a.innerHTML=name+'<input type="color" value="'+colors[i]+'">';$('inks').append(a);a.lastChild.onchange=()=>{colors[i]=a.lastChild.value;schedule()};return a.lastChild});
$('save').onclick=()=>{try{localStorage.xyza3=JSON.stringify(colors);$('note').textContent='記録しました'}catch{$('note').textContent='保存できません。この画面内のみ有効です'}};
$('clear').onclick=()=>{colors=init.slice();wells.forEach((w,i)=>w.value=colors[i]);$('note').textContent='初期色を適用。記録するには左のボタンを押してください。';schedule()};
$('adaptive').onchange=$('linear').onchange=$('sim').onchange=schedule;$('size').onchange=()=>$('grid').className=$('size').value;
const stage=$('stage');
let box,drag,view;
function setBox(x,y,d){
 let w=photo.naturalWidth,h=photo.naturalHeight,max=Math.max(N,w,h);
 d=cl(Math.round(d),1,max);
 let x0=Math.min(0,w-d),x1=Math.max(0,w-d),y0=Math.min(0,h-d),y1=Math.max(0,h-d);
 box={x:cl(Math.round(x),x0,x1),y:cl(Math.round(y),y0,y1),d};
 drawStage();schedule()
}
function fit(){if(!photo)return;let w=photo.naturalWidth,h=photo.naturalHeight,d=Math.max(N,w,h);setBox((w-d)/2,(h-d)/2,d)}
function drawStage(){
 let W=stage.clientWidth,H=stage.clientHeight,r=window.devicePixelRatio||1;
 stage.width=Math.round(W*r);stage.height=Math.round(H*r);
 let g=stage.getContext('2d');g.scale(r,r);
 if(!photo){g.fillStyle='#bbd6cd';g.textAlign='center';g.fillText('画像をここにドロップ',W/2,H/2);return}
 let w=photo.naturalWidth,h=photo.naturalHeight,k=Math.min((W-30)/w,(H-30)/h),u=(W-w*k)/2,v=(H-h*k)/2;
 let x=u+box.x*k,y=v+box.y*k,d=box.d*k;
 view={k,u,v,x,y,d};
 g.fillStyle='white';g.fillRect(u,v,w*k,h*k);g.drawImage(photo,u,v,w*k,h*k);
 g.fillStyle='rgba(3,15,20,.64)';g.beginPath();g.rect(0,0,W,H);g.rect(x,y,d,d);g.fill('evenodd');
 g.strokeStyle='#ffffff80';g.beginPath();
 for(let a of [d/3,2*d/3]){g.moveTo(x+a,y);g.lineTo(x+a,y+d);g.moveTo(x,y+a);g.lineTo(x+d,y+a)}g.stroke();
 g.strokeStyle='#072526';g.lineWidth=4;g.strokeRect(x,y,d,d);g.strokeStyle='#7bffda';g.lineWidth=2;g.strokeRect(x,y,d,d);
 for(let X of [x,x+d])for(let Y of [y,y+d]){g.fillStyle='#123b36';g.fillRect(X-7,Y-7,14,14);g.fillStyle='white';g.fillRect(X-5,Y-5,10,10)}
 $('coord').textContent='X '+box.x+'　Y '+box.y+'　｜　'+box.d+' × '+box.d+' px → 240 × 240';
}
function point(e){let r=stage.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top]}
function corner(X,Y){
 let {x,y,d}=view,t=Math.min(17,d*.3);
 return Math.min(Math.abs(X-x),Math.abs(X-x-d))<=t&&Math.min(Math.abs(Y-y),Math.abs(Y-y-d))<=t
}
stage.onpointerdown=e=>{
 if(!photo||drag||e.button!==0)return;
 stage.focus({preventScroll:true});stage.setPointerCapture(e.pointerId);
 let [X,Y]=point(e),{x,y,d,u,v,k}=view,resize=corner(X,Y);
 if(!resize&&(X<x||X>x+d||Y<y||Y>y+d))setBox((X-u)/k-box.d/2,(Y-v)/k-box.d/2,box.d);
 drag={id:e.pointerId,X,Y,k,...box,resize,sx:X<x+d/2?-1:1,sy:Y<y+d/2?-1:1}
};
stage.onpointermove=e=>{
 if(!photo)return;
 let [X,Y]=point(e),a=drag;
 if(!a){let {x,y,d}=view;stage.style.cursor=corner(X,Y)?((X<x+d/2)===(Y<y+d/2)?'nwse-resize':'nesw-resize'):'move';return}
 if(e.pointerId!==a.id)return;
 let dx=(X-a.X)/a.k,dy=(Y-a.Y)/a.k;
 if(!a.resize)return setBox(a.x+dx,a.y+dy,a.d);
 let fx=a.x+(a.sx<0?a.d:0),fy=a.y+(a.sy<0?a.d:0);
 let max=Math.max(N,photo.naturalWidth,photo.naturalHeight);
 let d=cl(Math.round(a.d+(dx*a.sx+dy*a.sy)/2),1,max);
 setBox(fx-(a.sx<0?d:0),fy-(a.sy<0?d:0),d)
};
stage.onpointerup=stage.onpointercancel=stage.onlostpointercapture=e=>{if(drag&&drag.id===e.pointerId){drag=null;clearTimeout(timer);render()}};
function zoom(f){
 if(!photo)return;let max=Math.max(N,photo.naturalWidth,photo.naturalHeight),d=cl(Math.round(box.d*f),1,max);
 setBox(box.x+(box.d-d)/2,box.y+(box.d-d)/2,d)
}
stage.addEventListener('wheel',e=>{if(photo&&!drag){e.preventDefault();zoom(e.deltaY>0?1.1:1/1.1)}},{passive:false});
stage.onkeydown=e=>{if(!photo)return;let step=e.shiftKey?10:1,m={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowDown:[0,1],ArrowUp:[0,-1]}[e.key];
 if(m){e.preventDefault();setBox(box.x+m[0]*step,box.y+m[1]*step,box.d)}
 else if(['+','=','-'].includes(e.key))zoom(e.key==='-'?1.1:1/1.1)};
$('plus').onclick=()=>zoom(1/1.1);$('minus').onclick=()=>zoom(1.1);$('full').onclick=fit;
$('center').onclick=()=>{if(photo)setBox((photo.naturalWidth-box.d)/2,(photo.naturalHeight-box.d)/2,box.d)};
new ResizeObserver(drawStage).observe(stage);


function render(){
if(!photo)return;
let ctx=panels[0].querySelector('canvas').getContext('2d'),ink=colors.map(rgb);
ctx.fillStyle='#fff';ctx.fillRect(0,0,N,N);ctx.imageSmoothingQuality='high';ctx.drawImage(photo,box.x,box.y,box.d,box.d,0,0,N,N);
let crop=ctx.getImageData(0,0,N,N).data;
if(autoActive)setAdjustments(autoSettings(crop));
let v=inputs.map(t=>+t.value),src=tone(crop,v);
panels.forEach((s,i)=>{
let [buf,count]=i?dither(src,ink,v[7],modes[i],$('linear').checked,$('adaptive').checked):[src,0],canvas=s.querySelector('canvas');
frames[i]=buf;paint(canvas,buf);s.querySelector('a').href=canvas.toDataURL();
if(i&&$('sim').checked){let copy=buf.slice();for(let n=0;n<copy.length;n+=4){let id=raw.findIndex(q=>q.every((c,k)=>c===buf[n+k]));copy.set(ink[id],n)}paint(canvas,copy)}
s.querySelector('p').textContent=i?($('sim').checked?'近似表示':'原色表示')+'　有彩色 '+(count*100/(N*N)).toFixed(1)+'%':'フルカラー ・ 減色前'
})}
function openImage(f){if(!f)return;let img=new Image(),url=URL.createObjectURL(f);img.onload=()=>{URL.revokeObjectURL(url);photo=img;drag=null;fit();$('status').textContent=f.name+'　'+img.naturalWidth+' × '+img.naturalHeight;render()};img.onerror=()=>{URL.revokeObjectURL(url);$('status').textContent='読み込めません。PNG や JPEG をお試しください。'};img.src=url}
$('pick').onchange=e=>openImage(e.target.files[0]);document.ondragover=e=>e.preventDefault();document.ondrop=e=>{e.preventDefault();openImage(e.dataTransfer.files[0])}

paint($('chart'),chart());$('test').href=$('chart').toDataURL();$('test').download='XYZA-240.png';
function encode(src){
 if(!src)throw Error('画像を先に選択してください');
 let pixels=pack(src,[0,1,3,2,5,6],0),data=new Uint8Array(28800);
 for(let y=0;y<240;y++)for(let x=0;x<120;x++){
 let b=pixels[y*120+119-x];data[y*120+x]=(b<<4)|(b>>4)}
 return data
}
let pending=false,retryToken=null,readerAvailable=false;
function ensureReaderPicker(){
 let select=document.createElement('select');select.id='reader';select.setAttribute('aria-label','使用するPC/SCリーダー');
 let option=document.createElement('option');option.textContent='リーダー一覧を取得中…';select.append(option);
 let label=document.createElement('label');label.textContent='使用するPC/SCリーダー：';label.append(select);
 let section=document.querySelector('section');section.prepend(label);section.querySelector('strong').textContent='PC/SC NFCリーダー　・　240 × 240'
}
function lock(on){$('retry').disabled=on||!retryToken;$('timing').disabled=$('reader').disabled=on||!readerAvailable;$('check').disabled=$('write').disabled=$('target').disabled=on}
async function loadReaders(){
 try{
  let r=await fetch('/readers',{cache:'no-store'});if(!r.ok)throw Error();
  let list=(await r.json()).readers||[],sel=$('reader'),old=sel.value;
  sel.innerHTML='';list.forEach(name=>{let o=document.createElement('option');o.value=o.textContent=name;sel.append(o)});
  if(list.includes(old))sel.value=old;
  readerAvailable=!!list.length;sel.disabled=!readerAvailable;
  if(!list.length){let o=document.createElement('option');o.textContent='リーダーが見つかりません';sel.append(o)}
 }catch{readerAvailable=false;$('reader').innerHTML='<option>リーダー一覧を取得できません</option>';$('reader').disabled=true}
}
async function poll(){
 try{let r=await fetch('/state',{cache:'no-store'});if(!r.ok)throw Error();
 let s=await r.json();if(!pending){retryToken=s.retry;$('retryBox').hidden=!retryToken;$('msg').textContent=s.msg;$('bar').value=s.count;lock(s.busy)}}
 catch{$('msg').textContent='サーバーとの通信が途切れました。端末のログを確認してください。';lock(true)}
}
async function act(write){
 let sel=$('target'),body=new Uint8Array();
 if(write){clearTimeout(timer);render();try{body=encode(+sel.value?frames[+sel.value]:chart())}catch(e){alert(e.message);return}
 if(!confirm(sel.selectedOptions[0].text+' で実機の表示を上書きします。完了まで動かさないでください。'))return}
 pending=true;lock(true);
 try{let r=await fetch(write?'/write':'/check',{method:'POST',headers:{'X-XYZA':'v62','X-Timing':$('timing').value,'X-Reader':$('reader').value},body});if(!r.ok)alert('受付エラー '+r.status)}
 catch{alert('通信エラー。再送前に端末ログを確認してください。')}
 finally{pending=false;await poll()}
}
$('retry').onclick=async()=>{
 const token=retryToken;
 if(!token||pending||!confirm('点滅も表示変更もなく、機器を離していないことを確認しましたか？ 未検証の F0 D4 85 00 00 を1回送ります。画像データは再転送しません。'))return;
 pending=true;lock(true);
 try{
  const r=await fetch('/retry',{method:'POST',headers:{'X-XYZA':'v62','X-Timing':'long','X-No-Flash':token},body:new Uint8Array()});
  if(!r.ok)alert('再試行を受け付けられませんでした。期限と転送状態を確認してください。')
 }catch{alert('通信エラー。再送せず実機を確認してください。')}
 finally{pending=false;await poll()}
};
ensureReaderPicker();$('check').onclick=()=>act(false);$('write').onclick=()=>act(true);loadReaders();poll();setInterval(poll,600)
