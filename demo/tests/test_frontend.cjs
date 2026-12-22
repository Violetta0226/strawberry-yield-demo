// Tests the production export/summary logic in a VM, without a browser or a model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function element() {
  return {textContent:'', hidden:false, disabled:false, value:'', children:[],
    addEventListener(){}, replaceChildren(...items){this.children=items;}, append(...items){this.children.push(...items);},
    classList:{toggle(){},add(){},remove(){}}, setAttribute(){}};
}
const nodes = new Map();
const sandbox = {
  document:{getElementById(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);}, createElement:element},
  window:{addEventListener(){}}, Blob, URL, console, setTimeout, clearTimeout,
};
const context = vm.createContext(sandbox);
const source = fs.readFileSync(path.join(__dirname,'../web/app.js'),'utf8').replace(/\nloadService\(\);\s*$/, '\n');
vm.runInContext(source,context);
function run(code){return vm.runInContext(code,context);}
let passed = 0;
function check(name,fn){fn();passed++;console.log(`PASS ${name}`);}

check('unsupported and unavailable never become zero detections',()=>{
  assert.equal(run(`availableCounts({status:'ok',adapter:{capabilities:{detection:false}},objects:[]})`),false);
  assert.equal(run(`availableCounts({status:'unavailable',adapter:{capabilities:{detection:true}},objects:[]})`),false);
  assert.equal(run(`availableCounts({status:'ok',adapter:{capabilities:{detection:true}},objects:[]})`),true);
});
check('only a SHA-256 verified video reference supplies source frame totals; source FPS is separate',()=>{
  const fixture={kind:'video',total_frames:1499,source_fps:30,source_sha256:'a'.repeat(64),source_metadata_basis:'sha256_verified_offline_video_scan'};
  sandbox.sourceMetadataFixture=fixture;
  assert.equal(run('sampleVideoMetadata(sourceMetadataFixture).total_frames'),1499);
  assert.equal(run('sampleVideoMetadata(sourceMetadataFixture).source_fps'),30);
  assert.equal(run('sampleVideoMetadata({...sourceMetadataFixture,source_metadata_basis:"guess"}).total_frames'),undefined);
  assert.equal(run('sampleVideoMetadata({...sourceMetadataFixture,source_sha256:"wrong"}).total_frames'),undefined);
});
check('single instrument reading preserves capability and frame semantics',()=>{
  const stateFor = (status, capabilities, objects=[], markers=[]) => ({status, adapter:{capabilities}, objects, markers});
  sandbox.readingFixture=stateFor('ok',{detection:true},[{},{}]);
  let reading=run('observationReading(readingFixture)');
  assert.equal(reading.value,'2'); assert.equal(reading.label,'本帧草莓实例'); assert.equal(reading.numeric,true);
  sandbox.readingFixture=stateFor('ok',{detection:false,segmentation:false,markers:true},[],[{}]);
  reading=run('observationReading(readingFixture)');
  assert.equal(reading.value,'1'); assert.equal(reading.label,'本帧码牌候选');
  sandbox.readingFixture=stateFor('ok',{detection:true},[]);
  assert.equal(run('observationReading(readingFixture).value'),'0');
  sandbox.readingFixture=stateFor('unavailable',{detection:true},[]);
  assert.equal(run('observationReading(readingFixture).numeric'),false);
  assert.equal(run('observationReading(null).numeric'),false);
  assert.equal(run('observationReading(readingFixture,"source").numeric'),false);
});
check('dashboard marker trend never substitutes for yield or fruit count',()=>{
  sandbox.dashboardFixture = {service:{adapter:{name:'码牌候选测试',capabilities:{detection:false,markers:true}}},
    source:{name:'test.mp4'},ready:true,running:false,selected:0,failures:[],results:[{response:{status:'ok',context:{frame_index:0,timestamp_s:0},
      adapter:{capabilities:{detection:false,markers:true}},objects:[],markers:[{},{},{}]}}]};
  const dashboard=JSON.parse(run('JSON.stringify(dashboardSnapshot(dashboardFixture))'));
  assert.equal(dashboard.count,null);
  assert.equal(dashboard.countReading.value,'未接入');
  assert.equal(dashboard.series.kind,'markers'); assert.deepEqual(dashboard.series.points.map(p=>p.value),[3]);
  assert.equal(dashboard.yieldSeries.kind,null);
  assert.equal(dashboard.status,'码牌观察完成');
  assert.equal(dashboard.reference.count,null);
});
check('dashboard series keeps actual zero, missing and failure gaps; never sums fruit frames',()=>{
  function frame(i,status,cap,objects,markers=[]){return {response:{status,context:{frame_index:i,timestamp_s:i*5},adapter:{capabilities:cap},objects,markers}};}
  sandbox.seriesFixture={results:[frame(0,'ok',{detection:true},[]),frame(1,'unavailable',{detection:true},[]),
    frame(2,'ok',{detection:true},[{},{}]),frame(4,'ok',{markers:true},[],[{},{}])],failures:[{context:{frame_index:3,timestamp_s:15}}]};
  const series=JSON.parse(run('JSON.stringify(dashboardSeries(seriesFixture,true))'));
  assert.equal(series.kind,'fruit');
  assert.deepEqual(series.points.map(p=>p.value),[0,null,2,null,null]);
  assert.deepEqual(series.points.map(p=>p.time),[0,5,10,15,20]);
  assert.equal(series.availableFrames,2);
  assert.equal(series.returnedFrames,4);
  assert.equal(run(`dashboardFrameCount({status:'unavailable',adapter:{capabilities:{detection:true}},objects:[]},'fruit')`),null);
});
check('dashboard maturity preserves unknown, other and absent classifications',()=>{
  sandbox.maturityFixture={status:'ok',adapter:{capabilities:{maturity:true}},objects:[
    {maturity:{label:'immature'}},{maturity:{label:'ripe'}},{maturity:{label:'unknown'}},{maturity:{label:'custom'}},{}]};
  const maturity=JSON.parse(run('JSON.stringify(dashboardMaturity(maturityFixture))'));
  assert.equal(maturity.available,true); assert.equal(maturity.total,5); assert.equal(maturity.classified,4); assert.equal(maturity.missing,1);
  assert.deepEqual(Object.fromEntries(maturity.rows.map(x=>[x.key,x.count])),{immature:1,semi_ripe:0,ripe:1,unknown:1,other:1,missing:1});
  assert.equal(run(`dashboardMaturity({status:'ok',adapter:{capabilities:{maturity:false}},objects:[]}).available`),false);
  assert.equal(run(`dashboardMaturity({status:'ok',adapter:{capabilities:{maturity:true}},objects:[]}).total`),0);
});
check('dashboard geometry only exposes allowed units/capabilities with physical calibration',()=>{
  sandbox.sizeFixture={status:'ok',adapter:{capabilities:{pixel_size:true,physical_size:true}},objects:[{id:'L1',measurements:[
    {name:'mask_area',value:10,unit:'px²',method:'mask_pixel_count'},
    {name:'size',value:3.2,unit:'cm',method:'calibrated',calibration_reference:'A'},
    {name:'size',value:9,unit:'mm',method:'calibrated'},
    {name:'weight',value:20,unit:'g',method:'estimate',calibration_reference:'A'},
    {name:'invalid',value:-12,unit:'px²'}]}]};
  const size=JSON.parse(run('JSON.stringify(dashboardMeasurements(sizeFixture))'));
  assert.equal(size.pixelObjects,1); assert.equal(size.physicalObjects,1);
  assert.deepEqual(size.pixel.map(x=>[x.value,x.unit]),[[10,'px²']]);
  assert.deepEqual(size.physical.map(x=>[x.value,x.unit]),[[3.2,'cm']]);
  assert.equal(run(`dashboardMeasurements({...sizeFixture,adapter:{capabilities:{physical_size:false,pixel_size:false}}}).physical.length`),0);
});
check('measurement reference is read-only and unavailable is not zero records',()=>{
  sandbox.referenceFixture={available:true,records:[{measurement_id:'A',weight_g:12,dimension_1_cm:3.4},{measurement_id:'B',weight_g:20},{measurement_id:'C',weight_g:null}],
    summary:{count:3,with_marker_candidate:2,position_only:1,confirmed_links:0}};
  const ref=JSON.parse(run('JSON.stringify(dashboardReferenceSummary(referenceFixture))'));
  assert.equal(ref.available,true); assert.equal(ref.count,3); assert.equal(ref.withMarker,2); assert.equal(ref.confirmedLinks,0);
  assert.equal(ref.dimensionRecords,1);
  assert.equal(ref.minWeight,12); assert.equal(ref.maxWeight,20); assert.deepEqual(ref.weights.map(x=>x.value),[12,20]);
  assert.equal(ref.totalWeight,undefined);
  const missing=JSON.parse(run('JSON.stringify(dashboardReferenceSummary({available:false,records:[],summary:{count:null}}))'));
  assert.equal(missing.count,null); assert.equal(missing.minWeight,null); assert.equal(missing.confirmedLinks,null);
  const snapshot=JSON.parse(run('JSON.stringify(dashboardSnapshot(dashboardFixture,referenceFixture))'));
  assert.equal(snapshot.sizeReading.value,'实测参考'); assert.ok(snapshot.sizeReading.note.includes('物理尺寸未接入'));
  assert.notEqual(snapshot.sizeReading.numeric,true); assert.equal(snapshot.count,null);
});
check('two dimension lanes preserve individual recorded values and missing directions',()=>{
  sandbox.separateDimensionFixture=[{measurement_id:'A',dimension_1_cm:3.4,dimension_2_cm:4.2},
    {measurement_id:'B',dimension_1_cm:3.4,dimension_2_cm:null},{measurement_id:'C',dimension_1_cm:-1,dimension_2_cm:3},
    {measurement_id:'D',dimension_1_cm:'5',dimension_2_cm:5.3}];
  const stats=JSON.parse(run(`JSON.stringify(['dimension_1_cm','dimension_2_cm'].map(field=>referenceSampleStats(separateDimensionFixture,field)))`));
  assert.deepEqual(stats[0],{points:[{id:'A',value:3.4},{id:'B',value:3.4}],count:2,minimum:3.4,maximum:3.4});
  assert.deepEqual(stats[1],{points:[{id:'A',value:4.2},{id:'C',value:3},{id:'D',value:5.3}],count:3,minimum:3,maximum:5.3});
  assert.equal(run('referenceSampleStats([],"dimension_1_cm").minimum'),null);
});
check('reference chart axis uses real-unit bounds and equal values stack instead of being hidden',()=>{
  sandbox.axisFixture=[14.9,27.4,23.1,23.1];
  const axis=JSON.parse(run('JSON.stringify(referenceAxis(axisFixture))'));
  assert.ok(axis.low<=14.9 && axis.high>=27.4); assert.ok(axis.ticks.length>=3);
  assert.ok(axis.ticks.every(Number.isFinite)); assert.ok(axis.ticks.every((v,i,vs)=>i===0||v>vs[i-1]));
  const stacked=JSON.parse(run(`JSON.stringify(referenceStack(axisFixture.map(value=>({value})), value=>value*8))`));
  assert.equal(stacked.length,4); assert.deepEqual(stacked.filter(p=>p.value===23.1).map(p=>p.lane),[0,1]);
  assert.equal(run('referenceAxis([null,undefined,-1,"3"])'),null);
  const identical=run('referenceAxis([4.2,4.2])'); assert.ok(identical.high>identical.low);
});
check('reference histogram bins retain both real direction counts and only explicit maturity remarks',()=>{
  sandbox.histogramFixture=[{measurement_id:'A',dimension_1_cm:3.4,dimension_2_cm:4.2,sugar_note:'青果'},
    {measurement_id:'B',dimension_1_cm:3.4,dimension_2_cm:null,sugar_note:'可能成熟果'},
    {measurement_id:'C',dimension_1_cm:-1,dimension_2_cm:3,weight_g:25},{measurement_id:'D',dimension_2_cm:5.3,maturity_label:'ripe'}];
  const histogram=JSON.parse(run(`JSON.stringify(referenceHistogram(['dimension_1_cm','dimension_2_cm'].map(field=>referenceSampleStats(histogramFixture,field)),histogramFixture))`));
  assert.equal(histogram.total,5);
  const samples=histogram.bins.flatMap(bin=>bin.directions.flat());
  assert.equal(samples.filter(sample=>sample.maturity.group==='immature').length,2);
  assert.equal(samples.filter(sample=>sample.maturity.group==='unknown').length,2);
  assert.equal(samples.filter(sample=>sample.maturity.group==='ripe').length,1);
  assert.equal(run(`referenceRecordLink({has_marker_candidate:true,review_status:'待核对'})`),'未关联');
  assert.equal(run(`referenceRecordLink({fruit_id:'verified-id',review_status:'已确认',association_confirmed:true})`),'已关联 · verified-id');
});
check('interactive SVG histogram and weight scatter render one focusable mark per actual value',()=>{
  const factory=(_ns,tag)=>{
    const node=element(); node.tag=tag; node.attrs={}; node.events={}; node.setAttribute=(key,value)=>node.attrs[key]=value; node.addEventListener=(event,handler)=>node.events[event]=handler; return node;
  };
  sandbox.document.createElementNS=factory;
  try {
    const dimensions=element(),weights=element();
    sandbox.examinedDimensions=dimensions; sandbox.examinedWeights=weights;
    run(`renderReferenceSize(examinedDimensions,['dimension_1_cm','dimension_2_cm'].map(field=>referenceSampleStats(separateDimensionFixture,field)),separateDimensionFixture)`);
    run(`renderReferenceWeight(examinedWeights,[{id:'A',value:14.9},{id:'B',value:27.4},{id:'C',value:27.4}],[{measurement_id:'A',dimension_1_cm:3.4,dimension_2_cm:4.2,weight_g:14.9,review_status:'待核对'}])`);
    const realDots=host=>host.children[0].children.filter(c=>c.tag==='circle'&&c.children.some(n=>n.tag==='title'));
    const bars=dimensions.children[0].children.filter(c=>c.tag==='rect'&&c.attrs.class==='histogram-bar');
    assert.equal(bars.length,5); assert.equal(realDots(weights).length,3);
    assert.ok(bars.every(c=>['1','2'].includes(String(c.attrs['data-direction']))&&c.attrs.tabindex==='0'&&c.attrs['data-maturity']==='unknown'));
    const direction2=bars.filter(c=>c.attrs['data-direction']==='2'),direction1=bars.filter(c=>c.attrs['data-direction']==='1');
    assert.equal(direction2.length,3);assert.equal(direction1.length,2);
    assert.ok(direction2.every(c=>c.attrs.fill.startsWith('url(#ref-hist-d2-')));
    assert.ok(direction1.every(c=>!c.attrs.fill.startsWith('url(')));
    assert.ok(realDots(weights).every(c=>c.children[0].textContent.includes('实测待核')));
    assert.notEqual(realDots(weights)[1].attrs.cx,realDots(weights)[2].attrs.cx);
    assert.equal(realDots(weights)[1].attrs.cy,realDots(weights)[2].attrs.cy);
    assert.ok(realDots(weights)[0].attrs['aria-label'].includes('方向1 3.4 cm / 方向2 4.2 cm'));
    assert.ok(realDots(weights)[0].attrs['aria-label'].includes('方向含义待确认'));
    assert.ok(realDots(weights)[0].attrs['aria-label'].includes('视频单果：未关联'));
    realDots(weights)[0].events.click(); assert.ok(nodes.get('reference-weight-detail').textContent.includes('A · 果重 14.9 g'));
    assert.equal(realDots(weights)[0].attrs['aria-pressed'],'true');
    assert.equal(nodes.get('reference-selected-id').textContent,'A');
    assert.equal(nodes.get('reference-selected-d1').textContent,'3.4 cm');
    assert.equal(nodes.get('reference-selected-d2').textContent,'4.2 cm');
    assert.equal(nodes.get('reference-selected-weight').textContent,'14.9 g');
    assert.equal(nodes.get('reference-selected-link').textContent,'未关联');
    assert.ok(bars.filter(c=>c.attrs['data-measurement-id']==='A').every(c=>c.attrs['data-related']==='true'));
    realDots(weights)[1].events.mouseenter(); assert.ok(nodes.get('reference-weight-detail').textContent.includes('B · 果重 27.4 g'));
    realDots(weights)[1].events.mouseleave(); assert.ok(nodes.get('reference-weight-detail').textContent.includes('A · 果重 14.9 g'));
    realDots(weights)[1].events.keydown({key:'Enter',preventDefault(){}});
    assert.equal(realDots(weights)[0].attrs['aria-pressed'],'false'); assert.equal(realDots(weights)[1].attrs['aria-pressed'],'true');
    const sampleA=bars.find(c=>c.attrs['data-measurement-id']==='A');
    sampleA.events.keydown({key:' ',preventDefault(){}});
    assert.equal(realDots(weights)[0].attrs['data-related'],'true');
    assert.equal(realDots(weights)[1].attrs['data-related'],'false');
    assert.equal(realDots(weights)[1].attrs['aria-pressed'],'false');
    assert.equal(nodes.get('reference-selected-id').textContent,'A');
    bars[0].events.focus(); assert.ok(nodes.get('reference-size-detail').textContent.includes('方向'));
    assert.ok(weights.children[0].children.some(c=>c.tag==='desc'&&c.textContent.includes('不是时间轴')));
    assert.equal(dimensions.children[0].attrs.role,'group'); assert.ok(dimensions.children[0].children.some(c=>c.tag==='desc'&&c.textContent.includes('方向定义待核')));
  } finally {delete sandbox.document.createElementNS;}
});
check('calculation chain reports each available stage without treating markers as masks or weight estimates',()=>{
  const marker=JSON.parse(run('JSON.stringify(yieldCalculationStatuses(dashboardSnapshot(dashboardFixture,referenceFixture)))'));
  assert.equal(marker[0].state,'unavailable'); assert.equal(marker[3].state,'unavailable');assert.equal(marker[4].state,'unavailable');
  const status=JSON.parse(run(`JSON.stringify(yieldCalculationStatuses({caps:{segmentation:true},result:{status:'ok',objects:[{mask:{}}]},count:1,measurements:{physicalObjects:1},reference:{available:true,confirmedLinks:1}}))`));
  assert.equal(status[0].state,'available'); assert.equal(status[1].state,'available');assert.ok(status[2].label.includes('当前待关联')); assert.equal(status[3].state,'unavailable');
});
check('reference detail preserves absent records and independent raw sample provenance',()=>{
  const pending=JSON.parse(run('JSON.stringify(referenceSampleReadout(null))'));
  assert.equal(pending.id,'等待选择');assert.equal(pending.d1,'未记录');assert.equal(pending.weight,'未记录');assert.equal(pending.link,'待选择');
  const actual=JSON.parse(run(`JSON.stringify(referenceSampleReadout({measurement_id:'record-X',dimension_1_cm:3.1,dimension_2_cm:null,weight_g:16.25,review_status:'待核对',sugar_note:'青果',has_marker_candidate:true}))`));
  assert.equal(actual.d1,'3.1 cm');assert.equal(actual.d2,'未记录');assert.equal(actual.weight,'16.25 g');
  assert.equal(actual.maturity,'青果 · 原表备注');assert.equal(actual.link,'未关联');assert.equal(actual.note,'实测日期未提供');
});
check('real forecast horizons display compact evidence states without blank graph axes or data paths; simulation remains separate',()=>{
  sandbox.document.createElementNS=(_ns,tag)=>{const node=element();node.tag=tag;node.attrs={};node.setAttribute=(key,value)=>node.attrs[key]=value;return node;};
  const originalCreate=sandbox.document.createElement;
  sandbox.document.createElement=(tag)=>sandbox.document.createElementNS('',tag);
  try {
    run('renderRealPredictionRange(7)');
    assert.equal(nodes.get('prediction-real-horizon').textContent,'未来 7 天');
    const ids=['prediction-real-mature-chart','prediction-real-harvest-chart'];
    for(const id of ids){const chart=nodes.get(id).children[0];assert.equal(chart.attrs['data-prediction-state'],'unavailable');assert.equal(chart.tag,'div');assert.ok(!chart.children.some(c=>['svg','line','path','circle','polyline'].includes(c.tag)));assert.ok(chart.children.some(c=>c.textContent.includes('D+7')));assert.ok(chart.children.some(c=>c.className==='forecast-evidence-note'));const requirements=chart.children.find(c=>c.className==='forecast-requirements');assert.equal(requirements.children.length,2);}
    run('renderRealPredictionRange(14)'); assert.ok(nodes.get(ids[0]).children[0].children.some(c=>c.textContent.includes('D+14')));
    const simulated=run(`demoForecastChart(demoPredictionScenario(7),'mature')`);
    assert.equal(simulated.attrs['data-prediction-state'],'simulation');assert.ok(simulated.children.some(c=>c.tag==='path'));assert.ok(simulated.children.some(c=>c.tag==='text'&&c.textContent==='模拟成熟果数量（个）'));assert.ok(simulated.children.some(c=>c.tag==='text'&&c.textContent==='演示数据'));
  } finally {sandbox.document.createElement=originalCreate;delete sandbox.document.createElementNS;}
});
check('prediction T0 crop is scoped to the selected frame; marker/raw inputs never fabricate fruit identity',()=>{
  sandbox.predictionPlanFixture={mode:'real',ready:true,selected:0,source:{kind:'video'},results:[{previewURL:'blob:frame-1',response:{status:'ok',context:{width:128,height:64},adapter:{capabilities:{detection:true,maturity:true}},objects:[
    {id:'real-A',bbox_xyxy:[10,5,30,35],maturity:{label:'ripe'}},{id:'real-B',bbox_xyxy:[30,4,60,45],maturity:{label:'immature'}},{id:'no-crop',bbox_xyxy:[999,999,1001,1001],maturity:{label:'ripe'}}]}}]};
  assert.equal(run('predictionObservationPlan(predictionPlanFixture).fruit.id'),'real-A');
  assert.equal(run('predictionObservationPlan(predictionPlanFixture).chosen'),false);
  run(`predictionPlanFixture.selectedFruit={item:predictionPlanFixture.results[0],id:'real-B'}`);
  const chosen=run('predictionObservationPlan(predictionPlanFixture)');
  assert.equal(chosen.chosen,true); assert.equal(chosen.fruit.id,'real-B'); assert.equal(chosen.maturity,'青果');
  let evidence=run('predictionCurrentEvidence(predictionObservationPlan(predictionPlanFixture),true)');
  assert.equal(evidence.size,'待标定');assert.ok(evidence.identity.includes('未跟踪'));assert.ok(evidence.history.includes('同果时序待接入'));
  run(`predictionPlanFixture.results[0].response.adapter.capabilities.physical_size=true;predictionPlanFixture.results[0].response.objects[1].measurements=[{name:'尺寸',value:3.5,unit:'cm',method:'calibrated',calibration_reference:'scale-A'}]`);
  evidence=run('predictionCurrentEvidence(predictionObservationPlan(predictionPlanFixture),true)');assert.ok(evidence.size.includes('3.5 cm'));
  assert.equal(run('predictionCurrentEvidence(predictionObservationPlan(predictionPlanFixture),false).size'),'待单果识别');
  run(`predictionPlanFixture.selectedFruit.id='no-crop'`);
  assert.equal(run('predictionObservationPlan(predictionPlanFixture).fruit'),null);
  run(`predictionPlanFixture.results[0].response.adapter.capabilities={markers:true}`);
  assert.equal(run('predictionObservationPlan(predictionPlanFixture).fruit'),null);
  assert.equal(run('predictionObservationPlan(predictionPlanFixture).url'),'blob:frame-1');
  assert.equal(run(`predictionObservationPlan({...predictionPlanFixture,selected:-1}).kind`),'video');
  assert.equal(run(`predictionObservationPlan({...predictionPlanFixture,selected:-1,source:{kind:'image',url:'actual-source.png'}}).url`),'actual-source.png');
  assert.equal(run(`predictionObservationPlan({...predictionPlanFixture,selected:-1,ready:false}).kind`),'none');
  assert.equal(run(`predictionObservationTime({kind:'frame',context:{timestamp_s:7,source_kind:'video'}})`),'采样约 00:07 · 日期未提供');
  assert.equal(run(`predictionObservationTime({kind:'video'},12)`),'视频 00:12 · 日期未提供');
  assert.equal(run(`predictionObservationTime({kind:'image'})`),'日期未提供');
  assert.equal(run(`predictionObservationTime({kind:'none'})`),'待观测');
});
check('model phase never calls marker-only or not-loaded adapter a ready strawberry model',()=>{
  sandbox.statusFixture={mode:'real',service:{adapter:{ready:false}},operation:{phase:'ready'},running:false};
  let phase=run(`modelPhasePresentation(statusFixture,{detection:true})`);
  assert.equal(phase.tone,'unavailable'); assert.equal(phase.label,'模型待加载/验证');
  phase=run(`modelPhasePresentation({...statusFixture,running:true,operation:{phase:'inferencing'}},{markers:true})`);
  assert.equal(phase.tone,'unavailable'); assert.match(phase.label,/草莓模型未接入.*码牌分析中/);
  phase=run(`modelPhasePresentation({...statusFixture,operation:{phase:'complete'}},{markers:true})`);
  assert.match(phase.label,/草莓模型未接入.*码牌分析完成/);
  assert.equal(run(`modelPhasePresentation({...statusFixture,mode:'demo'},{detection:true}).tone`),'demo');
  assert.equal(run(`modelPhasePresentation({...statusFixture,operation:{phase:'complete'}},{detection:true}).label`),'模型推理完成');
});
check('overlay controls expose only declared visual capabilities; marker master remains available independently',()=>{
  assert.deepEqual(JSON.parse(run(`JSON.stringify(overlayAvailability({markers:true}))`)),{box:false,mask:false,confidence:false,markers:true,enabled:true});
  assert.deepEqual(JSON.parse(run(`JSON.stringify(overlayAvailability({detection:true,segmentation:false,maturity:true}))`)),{box:true,mask:false,confidence:true,markers:false,enabled:true});
  assert.deepEqual(JSON.parse(run(`JSON.stringify(overlayAvailability({detection:false,segmentation:false,markers:false}))`)),{box:false,mask:false,confidence:false,markers:false,enabled:false});
});
check('enterprise sugar raw values or notes remain unconverted',()=>{
  assert.equal(run(`dashboardSugarValue({sugar_value:11.125,sugar_note:'青果'})`),'11.125');
  assert.equal(run(`dashboardSugarValue({sugar_value:0})`),'0');
  assert.equal(run(`dashboardSugarValue({sugar_value:null,sugar_note:'青果'})`),'青果');
  assert.equal(run(`dashboardSugarValue({sugar_value:null,sugar_note:''})`),'—');
});
check('shared workspace view switching preserves active inference, guarding undecoded source only',()=>{
  assert.equal(run(`dashboardSectionVisible('overview analysis','overview')`),true);
  assert.equal(run(`dashboardSectionVisible('overview analysis','analysis')`),true);
  assert.equal(run(`dashboardSectionVisible('overview analysis','phenotype')`),false);
  assert.equal(run(`dashboardViewAllowed('prediction',{running:true,ready:true})`),true);
  assert.equal(run(`dashboardViewAllowed('analysis',{running:true})`),true);
  assert.equal(run(`dashboardViewAllowed('yield',{sourceLoading:true})`),false);
  assert.equal(run(`dashboardViewAllowed('yield',{running:false,sourceLoading:false})`),true);
  assert.equal(run(`dashboardViewAllowed('unknown',{running:false})`),false);
  assert.equal(run(`dashboardViewAllowed('overview',{running:false})`),false);
  assert.equal(run(`dashboardViewAllowed('phenotype',{running:false})`),false);
});
check('contain-mapped click coordinates account for scaled portrait and landscape frames and reject letterboxes',()=>{
  const point=(...args)=>JSON.parse(run(`JSON.stringify(containedSourcePoint(...${JSON.stringify(args)}))`));
  assert.deepEqual(point({left:100,top:50,width:400,height:300},640,360,300,200),{x:320,y:180});
  assert.equal(point({left:100,top:50,width:400,height:300},640,360,300,60),null);
  assert.deepEqual(point({left:20,top:10,width:800,height:400},360,640,420,210),{x:180,y:320});
  assert.equal(point({left:20,top:10,width:800,height:400},360,640,30,210),null);
  assert.equal(point({left:0,top:0,width:0,height:10},360,640,0,0),null);
});
check('fruit hit testing prefers real polygon, then the smallest box, with no ID tracking assumptions',()=>{
  sandbox.hitObjects=[{id:'large',bbox_xyxy:[0,0,100,100]}, {id:'small',bbox_xyxy:[20,20,80,80]},
    {id:'polygon',bbox_xyxy:[10,10,90,90],polygon:[[10,10],[90,10],[10,90]]}, {id:'roi',mask:{roi:[200,200,220,230]}}];
  assert.equal(run(`fruitHitTest(hitObjects,{x:25,y:25}).id`),'polygon');
  assert.equal(run(`fruitHitTest(hitObjects,{x:75,y:75}).id`),'small');
  assert.equal(run(`fruitHitTest(hitObjects,{x:10,y:90}).id`),'polygon');
  assert.equal(run(`fruitHitTest(hitObjects,{x:205,y:205}).id`),'roi');
  assert.equal(run(`fruitHitTest(hitObjects,{x:170,y:170})`),null);
  assert.equal(run(`fruitHitTest([hitObjects[2]],{x:75,y:75})`),null);
});
check('single-fruit details use only explicit model fields; area cannot become weight or tracked identity',()=>{
  sandbox.fruitDetailFixture={status:'ok',adapter:{capabilities:{detection:true,segmentation:true,maturity:true,pixel_size:true,physical_size:true}},
    context:{frame_index:4,timestamp_s:2},objects:[{id:'frame-local-1',label:'strawberry',confidence:.82,
      maturity:{label:'ripe',confidence:.93},bbox_xyxy:[0,0,10,20],track_id:'unverified-extra',weight:99,measurements:[
        {name:'mask_area',value:46,unit:'px²',method:'mask nonzero'},
        {name:'长径',value:15,unit:'mm',method:'validated caliper',calibration_reference:'scale verified'},
        {name:'unverified',value:999,unit:'mm',method:'guess'}]}],markers:[]};
  const original=JSON.stringify(sandbox.fruitDetailFixture);
  const fields=JSON.parse(run('JSON.stringify(fruitDetailFields(fruitDetailFixture,fruitDetailFixture.objects[0]))'));
  const byLabel=Object.fromEntries(fields.map(field=>[field.label,field]));
  assert.equal(byLabel['果实 ID（帧内）'].value,'frame-local-1');
  assert.equal(byLabel['检测置信度'].value,'82.0%');
  assert.equal(byLabel['成熟度置信度'].value,'93.0%');
  assert.equal(byLabel['分割像素面积'].value,'46 px²');
  assert.equal(byLabel['估计尺寸 / 实物量测'].value,'长径 15 mm');
  assert.equal(byLabel['重量估计区间'].value,'待计算');
  assert.equal(byLabel['首次出现帧'].value,'待跟踪');
  assert.equal(byLabel['最近出现帧'].value,'待跟踪');
  assert.equal(byLabel['当前采样位置'].value,'采样序号 4 · 约 00:02');
  assert.equal(JSON.stringify(sandbox.fruitDetailFixture),original);
  assert.equal(run(`selectableFruitObjects({status:'ok',adapter:{capabilities:{markers:true}},objects:[{id:'not-a-fruit'}]}).length`),0);
});
check('recognition stats only count actual detections and preserve unconfirmed category',()=>{
  const unavailable=JSON.parse(run('JSON.stringify(recognitionStats({count:null,maturity:{available:false,rows:[]}}))'));
  assert.equal(unavailable.total,null);
  assert.ok(unavailable.categories.every(row=>row.count===null&&row.fraction===null));
  const actual=JSON.parse(run('JSON.stringify(recognitionStats({count:5,maturity:dashboardMaturity(maturityFixture)}))'));
  assert.equal(actual.total,5); assert.equal(actual.hasStages,true);
  assert.deepEqual(actual.categories.map(row=>row.count),[1,0,1,3]);
  assert.deepEqual(actual.categories.map(row=>row.fraction),[.2,0,.2,.6]);
  const zero=JSON.parse(run('JSON.stringify(recognitionStats({count:0,maturity:dashboardMaturity({status:"ok",adapter:{capabilities:{maturity:true}},objects:[]})}))'));
  assert.deepEqual(zero.categories.map(row=>row.count),[0,0,0,0]);
  assert.ok(zero.categories.every(row=>row.fraction===null));
});
check('mean detection confidence uses finite real detection scores and reports the returned denominator only',()=>{
  const actual=JSON.parse(run(`JSON.stringify(dashboardDetectionConfidence({status:'ok',adapter:{capabilities:{detection:true,maturity:true}},objects:[{confidence:0},{confidence:1},{confidence:.8},{confidence:null},{confidence:'0.95'},{confidence:-1},{confidence:1.1},{maturity:{confidence:.99}},{confidence:NaN}]}))`));
  assert.equal(actual.available,true);assert.equal(actual.valid,3);assert.equal(actual.total,9);assert.ok(Math.abs(actual.mean-.6)<1e-9);
  assert.deepEqual(JSON.parse(run(`JSON.stringify(dashboardDetectionConfidence({status:'ok',adapter:{capabilities:{markers:true}},objects:[{confidence:.9}]}))`)),{available:false,mean:null,valid:null,total:null});
  const missing=JSON.parse(run(`JSON.stringify(dashboardDetectionConfidence({status:'ok',adapter:{capabilities:{detection:true}},objects:[{maturity:{confidence:.9}}]}))`));
  assert.deepEqual(missing,{available:false,mean:null,valid:0,total:1});
  const noFruit=JSON.parse(run(`JSON.stringify(dashboardDetectionConfidence({status:'ok',adapter:{capabilities:{detection:true}},objects:[]}))`));
  assert.deepEqual(noFruit,{available:false,mean:null,valid:0,total:0});
});
check('overlay toggles are independent; confidence is never fabricated or mislabeled',()=>{
  const opts=(...values)=>JSON.parse(run(`JSON.stringify(resolveOverlayOptions(${values.join(',')}))`));
  assert.deepEqual(opts(false,true,true,true),{enabled:false,box:false,mask:false,confidence:false});
  assert.deepEqual(opts(true,false,true,false),{enabled:true,box:false,mask:true,confidence:false});
  assert.equal(run(`objectOverlayLabel({label:'strawberry',maturity:{label:'semi_ripe',confidence:.83}},resolveOverlayOptions(true,false,true,true))`),'转色果 83.0%');
  assert.equal(run(`objectOverlayLabel({label:'strawberry',confidence:.99,maturity:{label:'ripe'}},resolveOverlayOptions(true,true,true,true))`),'成熟果 · 检测 99.0%');
  assert.equal(run(`objectOverlayLabel({label:'strawberry',maturity:{label:'ripe'}},resolveOverlayOptions(true,true,true,true))`),'成熟果');
  assert.equal(run(`objectOverlayLabel({label:'strawberry',confidence:.99},resolveOverlayOptions(true,false,false,false))`),'');
  assert.equal(run(`objectOverlayLabel({label:'strawberry',confidence:0},resolveOverlayOptions(true,false,false,true))`),'草莓 0.0%');
  const fixture={objects:[{label:'strawberry',confidence:.8,bbox_xyxy:[10,10,30,40],polygon:[[10,10],[30,10],[30,40]],maturity:{label:'immature',confidence:.8}}],markers:[]};
  sandbox.overlayFixture=fixture;
  const calls=[];
  sandbox.testCtx={beginPath(){},lineTo(){},moveTo(){},closePath(){},fill(){calls.push('mask')},stroke(){},strokeRect(){calls.push('box')},measureText(){return {width:70}},fillRect(){},fillText(label){calls.push(label)},setLineDash(){}};
  run('drawOverlays(testCtx,overlayFixture,640,resolveOverlayOptions(true,true,false,false))');
  assert.deepEqual(calls,['box','青果']); calls.length=0;
  run('drawOverlays(testCtx,overlayFixture,640,resolveOverlayOptions(true,false,true,false))');
  assert.deepEqual(calls,['mask','青果']); calls.length=0;
  run('drawOverlays(testCtx,overlayFixture,640,resolveOverlayOptions(true,false,false,true))');
  assert.deepEqual(calls,['青果 80.0%']); calls.length=0;
});
check('RTSP snapshot uses real dimensions and no invented media timestamp',()=>{
  const result=JSON.parse(run(`JSON.stringify(rtspFrameContext({name:'RTSP 实时流',kind:'rtsp',url:'rtsp://private'},3,1280,720))`));
  assert.deepEqual(result,{source_name:'RTSP 实时流',source_kind:'image',frame_index:3,timestamp_s:null,width:1280,height:720});
  assert.equal(JSON.stringify(result).includes('private'),false);
});
check('simulations are separate, deterministic fictional calculations with 7/14 day boundaries',()=>{
  const yields=JSON.parse(run('JSON.stringify(demoYieldScenario())'));
  assert.deepEqual(yields.singlePlant,[90,150]); assert.deepEqual(yields.layer,[900,1500]);
  assert.deepEqual(yields.greenhouse,[3600,6000]); assert.deepEqual(yields.harvestNow,[1200,2000]);
  assert.deepEqual(yields.harvestDay7,[2400,4000]);
  const firstWeek=JSON.parse(run('JSON.stringify(demoPredictionScenario(7))'));
  const secondWeek=JSON.parse(run('JSON.stringify(demoPredictionScenario(14))'));
  assert.equal(firstWeek.points.at(-1).day,7); assert.equal(firstWeek.points.at(-1).kg,3.2);
  assert.equal(secondWeek.points.at(-1).day,14); assert.equal(secondWeek.points.at(-1).kg,4.8);
  assert.equal(run('demoModes.yield || demoModes.prediction'),false);
});
check('observation sidebar stays pending instead of leaking an opened hypothetical simulation into the real result rail',()=>{
  try {
    run('demoModes.yield=true;demoModes.prediction=true;renderDemoBrief("yield");renderDemoBrief("prediction");');
    const text=node=>[node.textContent,...node.children.map(text)].join(' ');
    const yieldText=text(nodes.get('yield-brief')),forecastText=text(nodes.get('prediction-brief'));
    for(const label of ['单株预计重量','当前可采收量','每层预计产量','每栋棚预计产量'])assert.ok(yieldText.includes(label));
    assert.ok(yieldText.includes('待估算'));assert.ok(!/90 – 150|3.6|6 kg/.test(yieldText));
    for(const label of ['7天预计上市量','14天预计上市量','成熟果数量变化','可信状态'])assert.ok(forecastText.includes(label));
    assert.ok(forecastText.includes('待预测'));assert.ok(!/3.2 kg|4.8 kg|240 个/.test(forecastText));
  } finally {run('demoModes.yield=false;demoModes.prediction=false;');}
});
check('theme changes persist only theme and leave media/session untouched',()=>{
  const themeButtons=['day','night'].map(themeChoice=>({dataset:{themeChoice},setAttribute(key,value){this[key]=value;}}));
  sandbox.document.documentElement={dataset:{theme:'day'}};
  sandbox.document.querySelectorAll=()=>themeButtons;
  let stored;
  sandbox.window.localStorage={setItem(k,v){stored=[k,v];}};
  const video=nodes.get('source-video');
  video.pause=()=>{throw new Error('theme change touched video')}; video.currentTime=3.25;
  sandbox.mockSource={name:'test.mp4',kind:'video'};
  run('state.source=mockSource; state.selected=2; changeTheme("night")');
  assert.equal(sandbox.document.documentElement.dataset.theme,'night');
  assert.deepEqual(stored,['strawberry-theme','night']);
  assert.equal(themeButtons[0]['aria-pressed'],'false'); assert.equal(themeButtons[1]['aria-pressed'],'true');
  assert.equal(run('state.source===mockSource && state.selected===2'),true);
  assert.equal(video.currentTime,3.25);
  run('changeTheme("day")');assert.equal(sandbox.document.documentElement.dataset.theme,'day');
  delete sandbox.document.querySelectorAll; delete sandbox.document.documentElement;
  delete sandbox.window.localStorage;
});
check('CSV text blocks formula prefixes and preserves normal numbers',()=>{
  for(const value of ['=SUM(1,2)',' +cmd','\t@IMPORT','-bad']){
    sandbox.testValue=value; assert.ok(run('csvCell(testValue)').startsWith('"\''));
  }
  assert.equal(run('csvCell(-0.25)'),'"-0.25"');
  assert.equal(run('csvCell(null)'),'""');
  assert.equal(run(`csvCell('a"b')`),'"a""b"');
});
check('export preserves exact returned masks, units and sample semantics',()=>{
  run(`state.source={name:'test.png',kind:'image',width:8,height:6};
    state.service={adapter:{name:'TEST FIXTURE',capabilities:{detection:true}}};
    state.results=[{response:{status:'ok',context:{frame_index:0,timestamp_s:null},objects:[{id:'frame-only',mask:{roi:[0,0,2,2],png_base64:'TEST_MASK_BYTES'},maturity:{label:'semi_ripe',confidence:0.8},measurements:[{value:3,unit:'px²',method:'mask_pixel_count'}]}],markers:[],warnings:[]}}];`);
  const exported=JSON.parse(run('JSON.stringify(exportDocument())'));
  assert.equal(exported.frames[0].objects[0].mask.png_base64,'TEST_MASK_BYTES');
  assert.equal(exported.frames[0].objects[0].measurements[0].unit,'px²');
  assert.equal(exported.frames[0].objects[0].maturity.label,'semi_ripe');
  assert.ok(exported.notes.some(x=>x.includes('不是原视频帧号')));
  assert.equal('weight' in exported.frames[0].objects[0],false);
});

check('confirmed replay accepts only reviewed on-disk model result archive envelopes',()=>{
  sandbox.replayFixture={available:true,source_name:'fixture',provenance:{kind:'recorded_model_inference',reviewed_by:'fixture reviewer',reviewed_at:'2026-01-01',model_version:'fixture',model_sha256:'fixture digest'},frames:[
    {image_url:'/api/demo-replay/frame/0',result:{status:'ok',context:{frame_index:0,width:640,height:480},adapter:{capabilities:{detection:true}},objects:[],markers:[]}},
    {image_url:'/api/demo-replay/frame/1',result:{status:'ok',context:{frame_index:1,width:640,height:480},adapter:{capabilities:{detection:true}},objects:[{id:'a'}],markers:[]}}
  ]};
  assert.equal(run('isConfirmedReplay(replayFixture)'),true);
  assert.equal(run('isConfirmedReplay({available:false,frames:[]})'),false);
  assert.equal(run('isConfirmedReplay({...replayFixture,provenance:{...replayFixture.provenance,kind:"synthetic"}})'),false);
  assert.equal(run('isConfirmedReplay({...replayFixture,provenance:{...replayFixture.provenance,reviewed_by:""}})'),false);
  assert.equal(run('isConfirmedReplay({...replayFixture,frames:[{...replayFixture.frames[0],image_url:"https://example.invalid/foo"}]})'),false);
  assert.equal(run('isConfirmedReplay({...replayFixture,frames:[replayFixture.frames[0],replayFixture.frames[0]]})'),false);
});
check('sampling throughput is measured separately from media FPS and never reuses archive timing',()=>{
  assert.equal(run('measuredSampleThroughput({successfulFruit:1,startedAt:0,lastMeasuredAt:100},"real")'),null);
  assert.equal(run('measuredSampleThroughput({successfulFruit:2,startedAt:100,lastMeasuredAt:1100},"real")'),2);
  assert.equal(run('measuredSampleThroughput({successfulFruit:2,startedAt:100,lastMeasuredAt:1100},"demo")'),null);
  assert.equal(run('measuredSampleThroughput({successfulFruit:2,startedAt:100,lastMeasuredAt:100},"real")'),null);
  assert.equal(run('measuredSampleThroughput({successfulFruit:0,startedAt:100,lastMeasuredAt:1100},"real")'),null);
});
check('manual reviews retain original model instances and permit missed-detection notes only with actual detection',()=>{
  sandbox.reviewFixture={response:{status:'ok',context:{frame_index:5,timestamp_s:10},adapter:{capabilities:{detection:true}},objects:[{id:'fruit-1',maturity:{label:'ripe',confidence:.91}}],markers:[]}};
  sandbox.noDetection={response:{status:'ok',context:{frame_index:9,timestamp_s:20},adapter:{capabilities:{detection:false,markers:true}},objects:[],markers:[{}]}};
  const original=JSON.stringify(sandbox.reviewFixture.response);
  assert.equal(run('recordInstanceReview(reviewFixture,"fruit-1","false_positive")'),true);
  assert.equal(run('recordInstanceReview(reviewFixture,"unknown","accepted")'),false);
  assert.equal(run('recordFrameReview(reviewFixture,"frame_status","issues")'),true);
  assert.equal(run('recordFrameReview(reviewFixture,"missed_detection_notes","右侧疑似漏检")'),true);
  assert.equal(run('recordFrameReview(reviewFixture,"frame_notes","复核记录")'),true);
  assert.equal(run('recordFrameReview(noDetection,"missed_detection_notes","不能判断")'),false);
  assert.equal(run('recordFrameReview(noDetection,"frame_notes","只有码牌")'),true);
  assert.equal(JSON.stringify(sandbox.reviewFixture.response),original);
  assert.equal(run('availableCounts(reviewFixture.response)'),true);
  const reviews=JSON.parse(run('JSON.stringify(exportedReviews([reviewFixture,noDetection]))'));
  assert.equal(reviews[0].frame_index,5);
  assert.equal(reviews[0].frame_status,'issues');
  assert.equal(reviews[0].missed_detection_notes,'右侧疑似漏检');
  assert.deepEqual(reviews[0].object_reviews,[{object_id:'fruit-1',status:'false_positive'}]);
  assert.deepEqual(reviews[1].object_reviews,[]);
  assert.equal(reviews[1].missed_detection_notes,'');
});
check('draft replay capture requires exact real detections and is never approved',()=>{
  sandbox.captureFixture={mode:'real',running:false,results:[{inputBlob:new Blob(['exact-png']),response:{status:'ok',
    adapter:{version:'model1',model_sha256:'a'.repeat(64),capabilities:{detection:true,maturity:true}},
    context:{frame_index:0,input_sha256:'b'.repeat(64)},markers:[],objects:[{label:'strawberry',bbox_xyxy:[1,1,3,3],confidence:.9,maturity:{label:'ripe',confidence:.91}}]}}]};
  assert.equal(run('canCaptureReplay(captureFixture)'),true);
  assert.equal(run('canCaptureReplay({...captureFixture,mode:"demo"})'),false);
  assert.equal(run('canCaptureReplay({...captureFixture,running:true})'),false);
  assert.equal(run('canCaptureReplay({...captureFixture,results:[{response:captureFixture.results[0].response}]})'),false);
  assert.equal(run('canCaptureReplay({...captureFixture,results:[{...captureFixture.results[0],response:{...captureFixture.results[0].response,objects:[]}}]})'),false);
  const draft=JSON.parse(run('JSON.stringify(replayCaptureEnvelope("raw.png",[{image_base64:"AA==",result:captureFixture.results[0].response}],[],"test"))'));
  assert.equal(draft.kind,'unreviewed_model_capture'); assert.equal(draft.reviewed,false);
  assert.equal(draft.frames[0].result.objects[0].maturity.confidence,.91);
});
check('archive export explicitly preserves provenance, selected index and separate review record',()=>{
  run('state.mode="demo"; state.archive=replayFixture; state.source={name:"fixture archive",kind:"replay"}; state.results=[reviewFixture]; state.selected=0;');
  const result=JSON.parse(run('JSON.stringify(exportDocument())'));
  assert.equal(result.run_mode,'demo');
  assert.equal(result.provenance.kind,'recorded_model_inference');
  assert.equal(result.selected_frame_index,5);
  assert.equal(result.sampling,null);
  assert.equal(result.frames[0].objects.length,1);
  assert.equal(result.frames[0].objects[0].maturity.confidence,.91);
  assert.equal(result.reviews[0].object_reviews[0].status,'false_positive');
  assert.equal('review' in result.frames[0],false);
  run('state.mode="real"; state.archive=null;');
  assert.equal(run('exportDocument().provenance.kind'),'live_adapter_inference');
});

(async()=>{
  sandbox.atob = value => Buffer.from(value,'base64').toString('binary');
  const originalBytes=Buffer.from([0,137,80,78,71,255,10,99]);
  sandbox.originalBase64=originalBytes.toString('base64');
  const capturedBytes=Buffer.from(await run('encodedPNGBlob(originalBase64).arrayBuffer()'));
  check('retained PNG bytes equal the serialized inference request byte-for-byte',()=>assert.deepEqual(capturedBytes,originalBytes));
  run(`downloadBlob=(blob,name)=>{captured={blob,name};};
    state.failures=[];
    state.results=[{response:{status:'unavailable',context:{source_name:'=unsafe',source_kind:'image',frame_index:0,timestamp_s:null},objects:[],markers:[],warnings:['not configured'],adapter:{name:'TEST FIXTURE',capabilities:{detection:false}}}}];
    exportCSV();`);
  const csv=await run('captured.blob.text()');
  check('CSV unavailable summary leaves count blank and escapes source',()=>{
    const lines=csv.trim().split('\r\n');
    assert.equal(lines.length,2);
    assert.ok(lines[1].startsWith('"\'=unsafe"'));
    assert.ok(lines[1].includes('"unavailable","frame_summary","TEST FIXTURE",""'));
  });
  run('recordFrameReview(reviewFixture,"frame_notes","=2+2"); state.results=[reviewFixture]; state.failures=[]; exportCSV();');
  const reviewedCSV=await run('captured.blob.text()');
  check('CSV includes independent raw count, mode, provenance, status and escaped review notes',()=>{
    const lines=reviewedCSV.trim().split('\r\n');
    assert.ok(lines[0].includes('"run_mode","provenance_kind","provenance_json"'));
    assert.ok(lines[0].includes('"missed_detection_notes","frame_review_notes","instance_review_status"'));
    assert.ok(lines[1].includes('"ok","object","","1"'));
    assert.ok(lines[1].includes('"real","live_adapter_inference"'));
    assert.ok(lines[1].includes('"issues","右侧疑似漏检","\'=2+2","false_positive"'));
  });
  console.log(`${passed} frontend logic checks passed (no browser or model inference).`);
})().catch(e=>{console.error(e);process.exitCode=1;});
