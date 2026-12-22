// Production review worklist tests. Test-only fixtures are never available to the UI.
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
function element(){return {textContent:'',hidden:false,disabled:false,value:'',children:[],attrs:{},listeners:{},addEventListener(name,fn){this.listeners[name]=fn;},replaceChildren(...items){this.children=items;},append(...items){this.children.push(...items);},classList:{toggle(){},add(){},remove(){}},setAttribute(key,value){this.attrs[key]=String(value);}};}
const nodes=new Map();
const sandbox={document:{getElementById(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);},createElement:element},window:{addEventListener(){}},Blob,URL,console,setTimeout,clearTimeout};
const context=vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/app.js'),'utf8').replace(/\nloadService\(\);\s*$/,'\n'),context);
const run=code=>vm.runInContext(code,context);
const frame=(objects=[],caps={detection:true,maturity:true},status='ok',index=0)=>({response:{status,adapter:{capabilities:caps},context:{frame_index:index,timestamp_s:index*2},objects,markers:[]}});
sandbox.first=frame([{id:'fruit-low',confidence:.38,maturity:{label:'immature',confidence:.7}},{id:'fruit-high',confidence:.95,maturity:{label:'ripe'}},{id:'fruit-no-score'}]);
sandbox.empty=frame([]); sandbox.marker=frame([],{markers:true});
sandbox.error=frame([{id:'fruit-low',confidence:.1}],{detection:true,maturity:true},'error');
const original=JSON.stringify(sandbox.first.response);
let count=0;function check(name,fn){fn();count++;console.log('PASS '+name);}
check('review queue is only a screen of actual returned fruit scores; empty and marker frames are not misses',()=>{
  const rows=JSON.parse(run('JSON.stringify(buildReviewQueue([first,empty,marker,error],.6).map(({objectId,kind})=>({objectId,kind})))'));
  assert.deepEqual(rows,[{objectId:'fruit-low',kind:'low'}]);
  assert.equal(run('buildReviewQueue([first],.3).length'),0);
});
check('suspected misses require human notes and detector capability',()=>{
  assert.equal(run('recordFrameReview(empty,"missed_detection_notes","疑似遮挡处漏检")'),true);
  assert.equal(run('recordFrameReview(marker,"missed_detection_notes","not proof")'),false);
  assert.equal(run('buildReviewQueue([empty,marker])[0].kind'),'missed');
});
check('manual candidate confirmation, ignore and false positive are separate from model results',()=>{
  assert.ok(run('recordInstanceReview(first,"fruit-low","ignored")'));
  assert.equal(run('buildReviewQueue([first]).length'),0);
  assert.ok(run('recordInstanceReview(first,"fruit-high","false_positive")'));
  assert.equal(run('buildReviewQueue([first])[0].kind'),'false');
  assert.ok(run('recordInstanceReview(first,"fruit-high","accepted")'));
  assert.equal(run('buildReviewQueue([first]).length'),0);
  assert.equal(run('recordInstanceReview(error,"fruit-low","accepted")'),false);
  assert.equal(JSON.stringify(sandbox.first.response),original);
});
check('manual category correction is capability-gated, independent, and exportable',()=>{
  assert.equal(run('recordMaturityCorrection(first,"fruit-low","semi_ripe")'),true);
  assert.equal(run('recordMaturityCorrection(first,"not-real-id","ripe")'),false);
  assert.equal(run('recordMaturityCorrection(marker,"fruit-low","ripe")'),false);
  assert.equal(run('recordMaturityCorrection(first,"fruit-low","invented")'),false);
  const exported=JSON.parse(run('JSON.stringify(exportedReviews([first]))'));
  assert.deepEqual(exported[0].object_maturity_corrections,[{object_id:'fruit-low',human_maturity_label:'semi_ripe'}]);
  assert.equal(JSON.stringify(sandbox.first.response),original);
});
check('repeated frame-local IDs never create an identity history',()=>{
  const fields=JSON.parse(run('JSON.stringify(fruitDetailFields(first.response,first.response.objects[0]))'));
  assert.equal(fields.find(f=>f.label==='首次出现帧').value,'待跟踪');
  assert.equal(fields.find(f=>f.label==='最近出现帧').value,'待跟踪');
  assert.equal(fields.find(f=>f.label==='历史观测记录').pending,true);
});

check('start button differentiates unavailable, marker-only, lazy model and replay',()=>{
  const base={mode:'real',ready:true,source:{kind:'video'},service:{adapter:{ready:true,capabilities:{}}}};
  sandbox.actionSession=base;
  assert.equal(run('analysisAction(actionSession).disabled'),true);
  assert.equal(run('analysisAction(actionSession,{markers:true}).label'),'开始码牌分析');
  assert.match(run('analysisAction(actionSession,{markers:true}).note'),/不是草莓检测/);
  base.service.adapter.ready=false;
  assert.equal(run('analysisAction(actionSession,{detection:true}).label'),'加载模型并分析');
  assert.match(run('analysisAction(actionSession,{detection:true}).note'),/尚未就绪/);
  base.mode='demo';assert.equal(run('analysisAction(actionSession,{detection:true}).disabled'),true);
});
check('review keyframe rail mirrors current real result without changing raw count',()=>{
  run(`state.mode='real';state.source={kind:'image'};state.results=[first];state.selected=-1;first.previewURL='/sample.png';`);
  const main=sandbox.document.getElementById('frame-strip');main.replaceChildren();const review=sandbox.document.getElementById('review-frame-list');review.replaceChildren();
  run('appendFrameButton(0);markSelectedFrame(0)');
  assert.equal(main.children.length,1);assert.equal(review.children.length,1);
  assert.equal(review.children[0].attrs['aria-pressed'],'true');
  assert.match(review.children[0].attrs['aria-label'],/3 个本帧实例/);
  assert.equal(nodes.get('review-frame-empty').hidden,true);
});
check('review workspace selected-instance choices are actual and independently synchronized',()=>{
  run(`state.selected=0;state.selectedFruit={item:first,id:'fruit-low'};syncReviewInstanceControls()`);
  assert.equal(nodes.get('review-instance-decision').disabled,false);
  assert.equal(nodes.get('review-instance-correction').disabled,false);
  assert.equal(nodes.get('review-instance-current').textContent,'本帧实例 · fruit-low');
  assert.equal(nodes.get('review-instance-correction').value,'semi_ripe');
  run('state.selectedFruit=null;syncReviewInstanceControls()');
  assert.equal(nodes.get('review-instance-decision').disabled,true);
  assert.equal(nodes.get('review-instance-correction').disabled,true);
});
check('threshold edits refresh once on input so blur cannot detach the clicked queue row',()=>{
  run('initManualReview()');
  const listeners=nodes.get('review-confidence-threshold').listeners;
  assert.equal(typeof listeners.input,'function');
  assert.equal(listeners.change,undefined);
});
check('six processing lanes never substitute decoded marker candidates for fruit identity or detection',()=>{
  sandbox.markerLane={selected:0,results:[{response:{status:'ok',objects:[],markers:[{marker_id_candidate:3,status:'decoded_unverified'}],adapter:{capabilities:{markers:true}}}}]};
  const lane=JSON.parse(run('JSON.stringify(processingLaneReadout(markerLane))'));
  assert.deepEqual(lane,{markers:'1 个',decoded:'1 个',identity:'未确认',detection:'未接入',segmentation:'未接入',maturity:'未接入'});
  const fruit=JSON.parse(run('JSON.stringify(processingLaneReadout({selected:0,results:[{response:{status:"ok",objects:[{id:"local",mask:{roi:[0,0,1,1]},maturity:{label:"ripe"}},{id:"other"}],markers:[],adapter:{capabilities:{detection:true,segmentation:true,maturity:true}}}}]}))'));
  assert.equal(fruit.detection,'2 个');assert.equal(fruit.segmentation,'1/2 个');assert.equal(fruit.maturity,'1/2 个');
  assert.equal(fruit.markers,'未接入');
});
check('timeline exposes actual counts, returned phase and independent manual frame review status',()=>{
  run('recordFrameReview(first,"frame_status","reviewed");refreshFrameReviewBadge(first)');
  const firstButton=nodes.get('frame-strip').children[0],row=nodes.get('review-frame-list').children[0];
  assert.equal(firstButton.attrs['data-review-state'],'reviewed');assert.equal(row.attrs['data-review-state'],'reviewed');
  assert.match(firstButton.attrs['aria-label'],/3 个本帧实例.*推理返回.*已复核/);
  assert.equal(JSON.stringify(sandbox.first.response),original);
});
check('review preview preserves aspect and permits real marker overlay without implying strawberry detection',()=>{
  assert.equal(run('reviewResultAvailable(marker)'),true);assert.equal(run('reviewResultAvailable(error)'),false);
  assert.equal(run('reviewResultAvailable(null)'),false);
  const portrait=JSON.parse(run('JSON.stringify(fittedPreviewResolution(3072,4096))'));
  assert.deepEqual([portrait.width,portrait.height],[585,780]);
  const fields=JSON.parse(run('JSON.stringify(fruitDetailFields(first.response,first.response.objects[0]))'));
  assert.equal(fields.find(f=>f.label==='跨帧 Fruit ID').pending,true);
});
console.log(`${count} review-worklist logic checks passed (test-only fixtures).`);
