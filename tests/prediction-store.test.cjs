// Run with: npm test
// The durable prediction log: merge semantics and the properties the whole
// design rests on. Run against the file driver, which exercises every line
// above the driver seam without credentials.
const fs=require("node:fs");
const os=require("node:os"),pathmod=require("node:path");
const DIR=pathmod.join(os.tmpdir(),"newsscope-test-log-"+process.pid);
fs.rmSync(DIR,{recursive:true,force:true});
process.env.PREDICTION_LOG_DIR=DIR;
delete process.env.BLOB_READ_WRITE_TOKEN;
const jiti=require("../node_modules/jiti")(__filename,{alias:{"@":"/home/user/Test1"},interopDefault:true,esmResolve:true});
const S=jiti(pathmod.resolve(__dirname,"../lib/predictionStore.ts"));
let fails=0;
const ok=(n,c,e="")=>{if(!c)fails++;console.log(`${c?"PASS":"FAIL"}  ${n}${e?"  "+e:""}`);};

const rec=(id,over={})=>({id,gameId:"g"+id,league:"NBA",matchup:"A @ B",market:"Spread",
  selection:"B -3.5",americanOdds:-110,modelProbability:0.55,marketProbability:0.52,
  recordedAt:new Date(Date.now()-86400000).toISOString(),kind:"margin",side:"home",
  threshold:3.5,lineAtPick:3.5,...over});

(async()=>{
  ok("a driver is selected when a location is configured", S.storeConfigured()===true,
    S.getDriver()?.name);

  // 1. append and dedupe
  let r=await S.appendToLog([rec("a"),rec("b")]);
  ok("first write stores both", r.added===2&&r.total===2, JSON.stringify(r));
  r=await S.appendToLog([rec("a"),rec("b")]);
  ok("re-posting the same picks adds nothing", r.added===0&&r.updated===0&&r.total===2);
  r=await S.appendToLog([rec("c")]);
  ok("a new pick is appended alongside", r.added===1&&r.total===3);

  // 2. grading is additive and cannot be undone by a stale client
  r=await S.appendToLog([rec("a",{graded:true,won:true,finalHome:110,finalAway:104,
    gradedAt:new Date().toISOString()})]);
  ok("a result is merged into an existing pick", r.updated===1&&r.added===0);
  let log=await S.readLog();
  let a=log.records.find(x=>x.id==="a");
  ok("the pick is now graded and won", a.graded===true&&a.won===true);
  // A browser re-posts its stale, ungraded copy.
  r=await S.appendToLog([rec("a")]);
  log=await S.readLog(); a=log.records.find(x=>x.id==="a");
  ok("a STALE ungraded copy cannot reopen a settled pick",
    a.graded===true&&a.won===true, `graded=${a.graded} won=${a.won}`);
  ok("and that no-op is reported as no change", r.updated===0&&r.added===0);

  // 3. the two writers hold different knowledge and must not erase each other
  await S.appendToLog([rec("b",{closingLine:4.5,lineValue:1.0,
    clvCheckedAt:new Date().toISOString()})]);
  await S.appendToLog([rec("b",{graded:true,won:false,finalHome:100,finalAway:104,
    gradedAt:new Date().toISOString()})]);
  log=await S.readLog();
  const b=log.records.find(x=>x.id==="b");
  ok("CLV from one writer and the grade from another both survive",
    b.closingLine===4.5&&b.lineValue===1.0&&b.graded===true&&b.won===false,
    JSON.stringify({cl:b.closingLine,lv:b.lineValue,g:b.graded,w:b.won}));

  // 4. ordering and revisioning
  const old=rec("old",{recordedAt:new Date(Date.now()-10*86400000).toISOString()});
  const fresh=rec("fresh",{recordedAt:new Date().toISOString()});
  await S.appendToLog([old,fresh]);
  log=await S.readLog();
  ok("records come back newest first", log.records[0].id==="fresh",
    log.records.map(x=>x.id).join(","));
  ok("the revision advances on every real write", log.revision>=5, String(log.revision));

  // 5. merge is pure and order-independent at the function level
  const m1=S.mergeRecords([rec("x")],[rec("x",{graded:true,won:true})]);
  const m2=S.mergeRecords([rec("x",{graded:true,won:true})],[rec("x")]);
  ok("merge is order-independent for a grade", m1.records[0].graded===true&&m2.records[0].graded===true);
  ok("merge ignores records with no id", S.mergeRecords([],[{...rec("y"),id:undefined}]).records.length===0);

  // 6. with no store configured nothing is claimed
  delete process.env.PREDICTION_LOG_DIR;
  const jiti2=require("../node_modules/jiti")(__filename+"2",
    {alias:{"@":"/home/user/Test1"},interopDefault:true,esmResolve:true,cache:false});
  const S2=jiti2(pathmod.resolve(__dirname,"../lib/predictionStore.ts"));
  ok("unconfigured: no driver", S2.storeConfigured()===false);
  const none=await S2.appendToLog([rec("z")]);
  ok("unconfigured: the write reports stored:false rather than lying",
    none.stored===false&&none.added===0, JSON.stringify(none));
  const empty=await S2.readLog();
  ok("unconfigured: reads give an empty log, not a crash", empty.records.length===0);

  console.log(fails===0?"\nALL CHECKS PASSED":`\n${fails} CHECK(S) FAILED`);
  process.exit(fails===0?0:1);
})();
