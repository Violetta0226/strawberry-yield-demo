// Deliberately constructed contract edge cases. No test values enter the dashboard.
const assert=require("node:assert/strict");
require("../web/counts.js");
const C=globalThis.pcCounts;
const r={n:2,classes:[0,0,1],unknown:1,estimated:1,sum_g:20};
const job={phase:"done",stats:{instances:63},result:r};
const frame={status:"ok",adapter:{capabilities:{detection:true}},context:{timestamp_s:10},
 objects:[{id:"L0",maturity:{label:"ripe"}},{id:"M0"}]};
assert.deepEqual(C.current(frame),{n:2,counts:[0,0,1,1],seconds:10});
assert.deepEqual(C.samples([{response:frame},{response:frame}]),{frames:2,observations:4,pending:4});
assert.deepEqual(C.totals(job),{n:2,counts:[0,0,1,1]});
assert.equal(C.totals({...job,phase:"processing"}),null);
assert.equal(C.totals({...job,result:{...r,n:63}}),null);
assert.equal(C.totals(null),null);
assert.equal(C.number({T:2,uid:2}),null);
assert.equal(C.number({official:4,included:false}),null);
assert.equal(C.number({official:4,included:true}),"#004");
assert.deepEqual(C.weight(r),{n:1,g:20,average:20});
assert.equal(C.weight({...r,estimated:0,sum_g:null}).average,null);
const series={conditional_n:1,probabilities:[{}],daily_rows:Array.from({length:15},(_,i)=>({expected:i===0?6:i===3?.5:0,growth_g:i===0?100:i===3?10:0}))};
assert.deepEqual(C.harvest(series),{days:[3],week:{n:.5,weight:10},fortnight:{n:.5,weight:10}});
assert.equal(C.harvest({...series,conditional_n:0}).week.weight,null);
assert.equal(C.harvest({...series,daily_rows:[]}).week.n,null);
console.log("PASS preview / official identity / grades / observation / volume scopes");
