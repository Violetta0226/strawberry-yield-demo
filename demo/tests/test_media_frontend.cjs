// Regression checks for retained observation layers and independent acquisition.
// No image/model fixtures are represented as empirical data; the canvas/media
// doubles expose only sequencing, layer writes and actual payload handling.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const nodes = new Map(), allocated = [];
function element(name='element') {
  const listeners = new Map();
  const el={name,textContent:'',hidden:false,disabled:false,checked:false,value:'',children:[],attributes:{},
    addEventListener(event,handler){if(!listeners.has(event))listeners.set(event,new Set());listeners.get(event).add(handler);},
    removeEventListener(event,handler){listeners.get(event)?.delete(handler);},
    emit(event,payload){for(const handler of [...(listeners.get(event)||[])])handler(payload);},
    setAttribute(key,value){this.attributes[key]=String(value);},getAttribute(key){return this.attributes[key];},removeAttribute(key){delete this.attributes[key];},
    replaceChildren(...children){this.children=children;},append(...children){this.children.push(...children);},remove(){this.removed=true;},
    classList:{toggle(){},add(){},remove(){}},pause(){this.paused=true;this.pauseCalls=(this.pauseCalls||0)+1;},load(){this.loadCalls=(this.loadCalls||0)+1;},
    currentTime:0,readyState:0,paused:false,seeking:false};
  if(name==='canvas'||['result-base','result-canvas'].includes(name)) {
    el.width=5;el.height=6;el.writes=[];
    const ctx={clearRect(...args){el.writes.push(['clear',...args]);},drawImage(...args){el.writes.push(['image',...args]);}};
    el.getContext=()=>ctx;
  }
  return el;
}
const sandbox={document:{getElementById(id){if(!nodes.has(id))nodes.set(id,element(id));return nodes.get(id);},createElement(tag){const el=element(tag);allocated.push(el);return el;},body:element('body')},
  window:{addEventListener(){}},Blob,URL,DOMException,console,setTimeout,clearTimeout,setInterval,clearInterval,
  requestAnimationFrame(callback){callback();}};
const context=vm.createContext(sandbox);
const code=fs.readFileSync(path.join(__dirname,'../web/app.js'),'utf8').replace(/\ninitTheme\(\);[\s\S]*?\nloadService\(\);\s*$/,'\n');
vm.runInContext(code,context);
const run=code=>vm.runInContext(code,context);
run(`syncButtons=()=>{}; renderFruitHighlight=()=>{}; renderObservation=()=>{}; renderDetails=()=>{}; renderReviewControls=()=>{}; clearFruitSelection=()=>{state.selectedFruit=null;}; selectableFruitObjects=()=>[]; overlayOptions=()=>({enabled:false,mask:false});`);
const base=nodes.get('result-base')||sandbox.document.getElementById('result-base'), overlay=nodes.get('result-canvas'), player=nodes.get('source-video');
const frame=(id,width,height)=>({previewURL:id,response:{context:{width,height,timestamp_s:0,source_kind:'video'},status:'ok',adapter:{capabilities:{}},objects:[],markers:[]}});
const frames=[frame('old',5,6),frame('new',8,4)];
sandbox.frames=frames;
function setup(){
  run(`state.results=frames; state.selected=0; state.drawingReady=true; state.pendingFrameIndex=-1; state.mode='real'; state.ready=true; state.running=false; state.retainedFrameReady=true; state.source={kind:'video'};`);
  base.width=overlay.width=5;base.height=overlay.height=6;base.hidden=overlay.hidden=false;player.hidden=true;base.writes.length=overlay.writes.length=0;
}
function deferredImages(){
  const pending=new Map();sandbox.loadStub=url=>new Promise((resolve,reject)=>pending.set(url,{resolve,reject}));
  run('loadImage=loadStub');return pending;
}
let passed=0;
async function check(name,fn){await fn();console.log(`PASS ${name}`);passed++;}
(async()=>{
  await check('pending asynchronous decode never clears/resizes displayed frame or selects mismatched data',async()=>{
    setup();const pending=deferredImages();const promise=run('drawFrame(state.results[1],1)');
    assert.equal(base.width,5);assert.equal(overlay.height,6);assert.equal(base.hidden,false);assert.equal(overlay.hidden,false);
    assert.equal(base.writes.length,0);assert.equal(overlay.writes.length,0);assert.equal(run('state.selected'),0);assert.equal(run('state.drawingReady'),true);
    assert.equal(run('state.pendingFrameIndex'),1);assert.match(nodes.get('viewer-loading').textContent,/保留当前结果/);
    const raw={naturalWidth:8,naturalHeight:4,tag:'decoded-raw'};
    pending.get('new').resolve(raw);assert.equal(await promise,true);
    assert.deepEqual([base.width,base.height,overlay.width,overlay.height],[8,4,8,4]);assert.equal(run('state.selected'),1);
    const rawBuffer=base.writes.at(-1)[1], overlayBuffer=overlay.writes.at(-1)[1];
    assert.equal(rawBuffer.writes[0][1],raw);assert.equal(overlayBuffer.writes.length,0,'transparent overlay does not contain original pixels');
    assert.equal(nodes.get('viewer-loading').hidden,true);
    const combined=run('composedObservationCanvas()');assert.equal(combined.writes[0][1],base);assert.equal(combined.writes[1][1],overlay);
  });
  await check('superseded image decode cannot overwrite newer selected frame',async()=>{
    setup();const pending=deferredImages();const older=run('drawFrame(state.results[0],0)');const newer=run('drawFrame(state.results[1],1)');
    pending.get('new').resolve({naturalWidth:8,naturalHeight:4});assert.equal(await newer,true);
    const writes=base.writes.length;pending.get('old').resolve({naturalWidth:5,naturalHeight:6});assert.equal(await older,false);
    assert.equal(run('state.selected'),1);assert.equal(base.width,8);assert.equal(base.writes.length,writes);
  });
  await check('decode failure preserves previous paired image/selection and export availability',async()=>{
    setup();const pending=deferredImages();const failure=run('drawFrame(state.results[1],1)');pending.get('new').reject(new Error('bad pixels'));
    assert.equal(await failure,false);assert.equal(base.width,5);assert.equal(base.writes.length,0);
    assert.equal(run('state.selected'),0);assert.equal(run('state.drawingReady'),true);assert.match(nodes.get('viewer-note').textContent,/保留已有有效画面/);
  });
  await check('live raw playback retains clock while new sample readout is explicitly independent',async()=>{
    setup();player.hidden=false;player.paused=false;player.currentTime=7.25;
    run(`state.analysisView='raw'; state.running=true;`);const lastPause=player.pauseCalls;
    assert.equal(run('showLatestSampleWithRawPlayback(1)'),true);
    assert.equal(player.hidden,false);assert.equal(player.paused,false);assert.equal(player.currentTime,7.25);assert.equal(player.pauseCalls,lastPause);
    assert.equal(run('state.selected'),1);assert.equal(run('state.drawingReady'),false);assert.match(nodes.get('viewer-note').textContent,/不是当前播放帧/);
  });
  await check('native media waits for decoded pixels and independent seek leaves player untouched',async()=>{
    const decoder=element('decoder');sandbox.decoder=decoder;decoder.videoWidth=128;decoder.videoHeight=72;
    let settled=false;const loading=run(`loadVideoData(decoder,'blob:test')`).then(()=>{settled=true;});
    decoder.readyState=1;decoder.emit('loadeddata');await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
    decoder.readyState=2;decoder.emit('loadeddata');await loading;assert.equal(settled,true);
    decoder.hidden=true;decoder.readyState=2;decoder.currentTime=0;player.currentTime=7.25;player.paused=false;
    const seeking=run(`seekVideo(5,state.sourceEpoch,decoder,()=>false)`);
    assert.equal(decoder.currentTime,5);decoder.emit('seeked');await seeking;
    assert.equal(player.currentTime,7.25);assert.equal(player.paused,false);
  });
  await check('actual selected timing distinguishes marker-only, fruit and unavailable output',async()=>{
    sandbox.markerSession={mode:'real',selected:0,results:[{response:{status:'ok',duration_ms:18.7,adapter:{name:'ArUco',capabilities:{markers:true,detection:false}},markers:[{},{}]}}]};
    const marker=run('observationModelReadout(markerSession)');assert.match(marker.frame,/码牌候选 2 个（非果实）/);assert.match(marker.duration,/码牌服务 19 ms/);
    const fruits=run(`observationModelReadout({mode:'real',selected:0,results:[{response:{status:'ok',duration_ms:3,adapter:{name:'team',capabilities:{detection:true}},objects:[]}}]})`);
    assert.match(fruits.frame,/草莓 0 个/);assert.match(fruits.duration,/模型服务 3 ms/);
    const missing=run(`observationModelReadout({mode:'real',selected:-1,results:[],service:{adapter:{capabilities:{}}}})`);
    assert.equal(missing.frame,'草莓检测未接入');assert.equal(missing.duration,'暂无实测耗时');
  });
  await check('portrait contain-fit panning can expose only available zoomed source pixels',async()=>{
    const fit=run('imagePanBounds(960,540,720,1280,1)');assert.equal(fit.x,0);assert.equal(fit.y,0);
    const doubled=run('imagePanBounds(960,540,720,1280,2)');assert.equal(doubled.x,0);assert.equal(doubled.y,270);
    const quadrupled=run('imagePanBounds(960,540,720,1280,4)');assert.equal(quadrupled.x,127.5);assert.equal(quadrupled.y,810);
    const clamped=run('clampImagePan(700,-900,imagePanBounds(960,540,720,1280,4))');assert.equal(clamped.x,127.5);assert.equal(clamped.y,-810);
    assert.equal(run('imagePanBounds(0,540,720,1280,1)'),null);
  });
  await check('transformed contain rectangle still maps fruit hits to native portrait coordinates',async()=>{
    // Fit in 960x540, then 4x around center, pan +100 horizontally and -300 vertically.
    const mapped=run('containedSourcePoint({left:100-1440,top:-300-810,width:3840,height:2160},720,1280,580,-30)');
    assert.equal(mapped.x,360);assert.equal(mapped.y,640);
    assert.equal(run('containedSourcePoint({left:-1340,top:-1110,width:3840,height:2160},720,1280,-300,0)'),null);
  });
  await check('picture zoom survives raw/retained overlay toggles and resets on a new video source without touching original sizes',async()=>{
    const viewer=sandbox.document.getElementById('viewer'), raw=sandbox.document.getElementById('source-image');
    viewer.clientWidth=960;viewer.clientHeight=540;viewer.styles={};viewer.style={setProperty(key,value){viewer.styles[key]=value;}};
    viewer.closest=()=>sandbox.document.getElementById('review-panel');
    raw.hidden=false;raw.complete=true;raw.naturalWidth=720;raw.naturalHeight=1280;base.hidden=true;player.hidden=true;
    run('state.source={kind:"image",url:"blob:portrait"};state.ready=true;state.sourceLoading=false;state.retainedFrameReady=false;state.results=[];state.selected=-1;syncImageViewer();');
    assert.equal(viewer.attributes['data-media-kind'],'image');assert.equal(nodes.get('image-tools').hidden,false);
    assert.equal(nodes.get('media-backdrop').attributes.src,'blob:portrait');
    assert.equal(run('setImageViewerZoom(4)'),true);assert.equal(viewer.styles['--image-view-scale'],'4');
    run('imageView.x=10000;imageView.y=-2000;applyImageViewerTransform()');assert.equal(viewer.styles['--image-view-x'],'127.5px');assert.equal(viewer.styles['--image-view-y'],'-810px');
    assert.equal(raw.naturalWidth,720);assert.equal(raw.naturalHeight,1280);
    raw.hidden=true;base.hidden=false;base.width=720;base.height=1280;overlay.width=720;overlay.height=1280;overlay.hidden=false;
    run('state.retainedFrameReady=true;state.retainedFrameSource=state.source;syncImageViewer()');
    assert.equal(viewer.styles['--image-view-scale'],'4');assert.equal(nodes.get('media-backdrop').attributes.src,'blob:portrait');
    assert.deepEqual([base.width,base.height,overlay.width,overlay.height],[720,1280,720,1280]);
    run('state.source={kind:"video"};state.ready=false;state.sourceLoading=true;syncImageViewer()');
    assert.equal(viewer.attributes['data-media-kind'],'image');assert.equal(nodes.get('image-tools').hidden,true);
    assert.equal(viewer.styles['--image-view-scale'],'4','retained earlier valid image stays framed during loading');
    base.hidden=true;overlay.hidden=true;player.hidden=false;
    run('state.retainedFrameReady=false;state.retainedFrameSource=null;state.ready=true;state.sourceLoading=false;syncImageViewer()');
    assert.equal(viewer.attributes['data-media-kind'],'video');assert.equal(viewer.styles['--image-view-scale'],'1');
    assert.equal(nodes.get('image-tools').hidden,true);assert.equal(nodes.get('media-backdrop').hidden,true);
    assert.equal(run('setImageViewerZoom(2)'),false,'video mode cannot zoom/affect native playback');
  });
  await check('zoomed picture pointer drag clamps pan and suppresses accidental fruit selection click',async()=>{
    const viewer=nodes.get('viewer'),raw=nodes.get('source-image');
    raw.id='source-image';raw.hidden=false;raw.complete=true;base.hidden=true;player.hidden=true;
    run('state.source={kind:"image",url:"blob:drag"};state.ready=true;state.sourceLoading=false;initImageViewer();setImageViewerZoom(4)');
    let prevented=0,stopped=0;
    const payload=(clientX,clientY)=>({pointerId:11,button:0,clientX,clientY,target:raw,cancelable:true,preventDefault(){prevented++;},stopPropagation(){stopped++;}});
    viewer.emit('pointerdown',payload(100,150));viewer.emit('pointermove',payload(130,110));
    assert.equal(viewer.styles['--image-view-x'],'30px');assert.equal(viewer.styles['--image-view-y'],'-40px');
    assert.equal(viewer.attributes['data-image-panning'],'true');viewer.emit('pointerup',payload(130,110));
    assert.equal(viewer.attributes['data-image-panning'],'false');assert.ok(run('imageView.suppressUntil>clockMS()'));
    viewer.emit('click',payload(130,110));assert.equal(stopped,1);assert.equal(prevented,2);assert.equal(run('imageView.suppressUntil'),0);
  });
  await check('visual RGB gain preset is bounded and linearly blends with the original',async()=>{
    const zero=run('balanceGains(0)'),half=run('balanceGains(50)'),full=run('balanceGains(100)');
    assert.deepEqual([zero.r,zero.g,zero.b],[1,1,1]);
    assert.ok(Math.abs(half.r-.94)<1e-9&&Math.abs(half.g-1.09)<1e-9&&Math.abs(half.b-.96)<1e-9);
    assert.deepEqual([full.r,full.g,full.b],[.88,1.18,.92]);
    assert.equal(run('balanceGains(-20).g'),1);assert.equal(run('balanceGains(130).g'),1.18);
  });
  await check('same-frame comparison split spans visible portrait pixels and follows zoom/pan',async()=>{
    const fit=run('balanceComparisonGeometry(960,540,720,1280,1,0,0,50)');
    assert.deepEqual([fit.visibleLeft,fit.visibleRight,fit.dividerX,fit.maskX],[328.125,631.875,480,.5]);
    const nearLeft=run('balanceComparisonGeometry(960,540,720,1280,1,0,0,5)');
    assert.equal(nearLeft.dividerX,343.3125,'slider must not start in pillarbox matte');
    const zoomed=run('balanceComparisonGeometry(960,540,720,1280,4,100,-300,25)');
    assert.deepEqual([zoomed.visibleLeft,zoomed.visibleRight,zoomed.dividerX],[0,960,240]);
    assert.ok(Math.abs(zoomed.maskX-.4114583333333333)<1e-9);
    assert.equal(run('balanceComparisonGeometry(960,540,0,1280,1,0,0,50)'),null);
  });
  await check('live video color modes preserve playback, frame clock, acquisition and canvas pixels',async()=>{
    const viewer=nodes.get('viewer'),raw=nodes.get('source-image');
    raw.hidden=true;base.hidden=true;overlay.hidden=true;player.hidden=false;player.readyState=4;
    player.videoWidth=1280;player.videoHeight=720;player.currentTime=12.25;player.paused=false;
    run('state.source={kind:"video",url:"blob:color-video"};state.ready=true;state.sourceLoading=false;state.retainedFrameReady=false;state.retainedFrameSource=null;state.running=true;syncImageViewer();syncColorViewer();');
    const pause=player.pauseCalls,loads=player.loadCalls,clock=player.currentTime,drawEpoch=run('state.drawEpoch');
    const count=allocated.length,writes=[base.writes.length,overlay.writes.length],sample=run('state.selected');
    assert.equal(run('selectColorViewMode("compare")'),true);assert.equal(viewer.attributes['data-color-mode'],'compare');
    assert.equal(nodes.get('color-mode-compare').attributes['aria-pressed'],'true');assert.equal(nodes.get('balance-compare-chrome').hidden,false);
    run('setBalanceSplit(20);setBalanceStrength(50)');
    assert.equal(viewer.styles['--balance-divider-x'],'192px');
    assert.equal(nodes.get('balance-split-mask').attributes.x,'20.00000%');
    assert.equal(nodes.get('balance-split-mask').attributes.width,'80.00000%');
    assert.equal(nodes.get('balance-full-g').attributes.slope,'1.090');assert.equal(nodes.get('balance-compare-g').attributes.slope,'1.090');
    assert.equal(run('selectColorViewMode("balanced")'),true);assert.equal(nodes.get('balance-compare-chrome').hidden,true);
    assert.equal(run('selectColorViewMode("original")'),true);assert.equal(viewer.attributes['data-color-mode'],'original');
    assert.equal(player.currentTime,clock);assert.equal(player.paused,false);assert.equal(player.pauseCalls,pause);assert.equal(player.loadCalls,loads);
    assert.equal(run('state.running'),true);assert.equal(run('state.selected'),sample);assert.equal(run('state.drawEpoch'),drawEpoch);assert.equal(allocated.length,count);
    assert.deepEqual([base.writes.length,overlay.writes.length],writes,'display filters must not draw or mutate results');
  });
  await check('retained image comparison survives same-source overlay and failing replacement; exports stay native',async()=>{
    const viewer=nodes.get('viewer'),raw=nodes.get('source-image');
    raw.hidden=false;raw.complete=true;raw.naturalWidth=720;raw.naturalHeight=1280;
    base.hidden=true;overlay.hidden=true;player.hidden=true;
    run('state.source={kind:"image",url:"blob:color-image"};state.ready=true;state.sourceLoading=false;state.retainedFrameReady=false;state.retainedFrameSource=null;state.running=false;syncImageViewer();syncColorViewer();selectColorViewMode("compare");');
    assert.equal(run('setImageViewerZoom(4)'),true);run('imageView.x=100;imageView.y=-300;applyImageViewerTransform();setBalanceSplit(25)');
    assert.equal(viewer.styles['--balance-divider-x'],'240px');assert.equal(nodes.get('balance-split-mask').attributes.x,'41.14583%');
    raw.hidden=true;base.hidden=false;base.width=720;base.height=1280;overlay.width=720;overlay.height=1280;overlay.hidden=false;
    run('state.retainedFrameReady=true;state.retainedFrameSource=state.source;state.drawingReady=true;syncImageViewer();syncColorViewer()');
    assert.equal(viewer.attributes['data-color-mode'],'compare');assert.equal(viewer.styles['--image-view-scale'],'4');
    const writes=[base.writes.length,overlay.writes.length];const combined=run('composedObservationCanvas()');
    assert.equal(combined.writes[0][1],base);assert.equal(combined.writes[1][1],overlay);assert.deepEqual([combined.width,combined.height],[720,1280]);
    assert.deepEqual([base.writes.length,overlay.writes.length],writes);
    run('state.source={kind:"image",url:"blob:failed-replacement"};state.ready=false;state.sourceLoading=true;syncImageViewer();syncColorViewer()');
    assert.equal(viewer.attributes['data-color-mode'],'compare');assert.equal(nodes.get('color-mode-original').disabled,true);
    run('state.sourceLoading=false;syncImageViewer();syncColorViewer()');
    assert.equal(base.hidden,false);assert.equal(viewer.attributes['data-color-mode'],'compare');assert.equal(viewer.styles['--image-view-scale'],'4');
    raw.hidden=false;base.hidden=true;overlay.hidden=true;
    run('state.ready=true;state.retainedFrameReady=false;state.retainedFrameSource=null;syncImageViewer();syncColorViewer()');
    assert.equal(viewer.attributes['data-color-mode'],'original');assert.equal(nodes.get('color-mode-original').disabled,false);
    assert.equal(viewer.styles['--image-view-scale'],'1');assert.equal(nodes.get('balance-compare-chrome').hidden,true);
  });
  await check('comparison handle drag follows its visible split without seeking video or panning image',async()=>{
    const viewer=nodes.get('viewer');viewer.getBoundingClientRect=()=>({left:100,top:0});
    run('initColorViewer();selectColorViewMode("compare")');const handle=nodes.get('balance-divider-handle');
    const payload=clientX=>({pointerId:52,button:0,clientX,preventDefault(){},stopPropagation(){}});
    const center=100+480,nearRight=100+328.125+303.75*.75;
    handle.emit('pointerdown',payload(center));handle.emit('pointermove',payload(nearRight));handle.emit('pointerup',payload(nearRight));
    assert.equal(run('colorView.split'),75);assert.equal(run('colorView.drag'),null);assert.equal(run('imageView.x'),0);
    assert.equal(nodes.get('balance-split').value,'75');
    assert.equal(viewer.styles['--balance-divider-x'],'555.9375px');
  });
  console.log(`${passed} media frontend regression checks passed.`);
})().catch(error=>{console.error(error);process.exitCode=1;});
