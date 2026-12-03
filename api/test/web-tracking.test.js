import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = (await readFile(new URL('../../web/app.js', import.meta.url), 'utf8')).replace(/boot\(\);\s*$/, '');
function ui() {
  const elements = new Map();
  const element = () => ({ innerHTML: '', textContent: '', style: {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} });
  const get = name => { if (!elements.has(name)) elements.set(name, element()); return elements.get(name); };
  const document = { title: '', querySelector: get, getElementById: get, addEventListener() {}, createElement: element,
    body: { classList: { toggle() {} }, appendChild() {} }, documentElement: { dataset: {} } };
  const context = vm.createContext({ document, localStorage: { getItem() {}, setItem() {} }, matchMedia: () => ({ matches: false }), setInterval() {}, Date, Intl, URLSearchParams });
  vm.runInContext(source, context);
  return { get, document, eval: code => vm.runInContext(code, context) };
}
test('verified countdown does not advance merely because wall-clock time passes', () => {
  const h = ui();
  h.eval(`sessions = [{id:'s1', title:'Deep focus', status:'active', planned_seconds:1500, elapsed_seconds:500, verified_seconds:90, required_domains:['example.org']}]; loadedAt=Date.now()-600000; tick();`);
  assert.equal(h.get('#timer-digits').textContent, '23:30');
  assert.match(h.document.title, /^23:30 · Deep focus — Steady$/);
  h.eval('sessions[0].verified_seconds = 1500; tick();');
  assert.equal(h.get('#timer-digits').textContent, '00:00');
  assert.match(h.document.title, /^Done · Deep focus — Steady$/);
});
test('all dashboard views render with domain goals and empty activity history', () => {
  const h = ui();
  h.eval(`user={id:'u',display_name:'Test',timezone:'UTC'}; selectedDate='2026-11-30';
    preferences={quiet_mode:false,reduced_motion:false,banned_domains:['youtube.com','<img src=x>']};
    tasks=[{id:'t',title:'Read <article>',status:'planned',required_domains:['example.org'],estimated_minutes:25,verified_seconds:90}];
    report={focusSeconds:500,verifiedFocusSeconds:90,completedTasks:0,checkins:[],activity:{hours:[],domains:[],categories:[],activeSeconds:0,idleSeconds:0,observedSeconds:0,tabSwitches:0}};`);
  for (const view of ['overview', 'tasks', 'plan', 'focus', 'insights', 'activity', 'ml', 'settings']) {
    h.eval(`view='${view}'; render();`);
    const html = h.get('#app').innerHTML;
    assert.ok(html.includes('tracking-connection'), view);
    assert.ok(!html.includes('Read <article>'), 'escape task title');
    assert.ok(!html.includes('<img src=x>'), 'escape banned domain');
    assert.doesNotMatch(html, /\b(professor|evaluation|rubric|demonstration)\b/i, `clean copy on ${view}`);
  }
  h.eval(`user = null; render();`);
  assert.doesNotMatch(h.get('#app').innerHTML, /\b(professor|evaluation|rubric|demonstration)\b/i, 'clean copy on auth screen');
  h.eval(`user={id:'u',display_name:'Test',timezone:'UTC'};`);

  h.eval(`tasks=[
    {id:'t',title:'Read <article>',status:'planned',project_id:'p1',project_name:'Systems',required_domains:['example.org'],estimated_minutes:25,verified_seconds:90,subtask_count:0},
    {id:'t2',title:'Essay outline',status:'planned',project_id:'p1',project_name:'Systems',estimated_minutes:30,subtask_count:1},
    {id:'t2s',parent_task_id:'t2',title:'Draft bullets',status:'completed',project_id:'p1',estimated_minutes:15}
  ]; projects=[{id:'p1',name:'Systems'}];`);

  h.eval("view='tasks'; render();");
  assert.match(h.get('#app').innerHTML, /id="quick-task-form"/);
  assert.match(h.get('#app').innerHTML, /data-action="breakdown-task"/);
  assert.match(h.get('#app').innerHTML, /All steps done!/);
  assert.match(h.get('#app').innerHTML, /data-action="filter-project"/);
  h.eval("taskView='board'; render();");
  assert.match(h.get('#app').innerHTML, /class="task-board"/);
  assert.match(h.get('#app').innerHTML, /class="step-btn done"/);
  h.eval("taskView='list';");

  h.eval("view='plan'; render();");
  assert.match(h.get('#app').innerHTML, /id="plan-capacity"/);

  h.eval("view='settings'; render();");
  assert.match(h.get('#app').innerHTML, /\+ reddit\.com/);

  h.eval("pendingStart={taskId:'t',minutes:15}; view='focus'; render();");
  assert.match(h.get('#app').innerHTML, /15:00/);
  assert.match(h.get('#app').innerHTML, /VERIFIED TARGET READY/);
  assert.match(h.get('#app').innerHTML, /requires 25 verified minutes/);
  assert.match(h.get('#app').innerHTML, /Ambient focus sound/);
  assert.match(h.get('#app').innerHTML, /id="park-thought-form"/);
  assert.match(h.get('#app').innerHTML, /30s breather/);
  assert.match(h.get('#app').innerHTML, /Zen mode/);

  h.eval(`sessions=[{id:'s2',task_id:'t2',title:'Essay outline',status:'paused',planned_seconds:1800,elapsed_seconds:120,verified_seconds:0,required_domains:[]}]; render(); sessions=[]; pendingStart=null;`);
  assert.match(h.get('#app').innerHTML, /checkpoint-highlight/);
  assert.match(h.get('#app').innerHTML, /Continue from the next section/);

  h.eval(`bannerCompact=true; rhythm={timezone:'UTC',daysCount:14,activeDaysCount:3,totalFocusSeconds:2700,totalActiveSeconds:1800,totalCompletedTasks:2,days:[{date:'2026-11-30',shortLabel:'Nov 30',focusSeconds:1500,activeSeconds:900,completedTasks:1,checkins:1,avgFocus:4,level:4}]};
    report.checkins=[{focus:4,stress:2,energy:5}]; view='overview'; render();`);
  assert.match(h.get('#app').innerHTML, /14-day rhythm/);
  assert.match(h.get('#app').innerHTML, /3 of 14 active days/);
  assert.match(h.get('#app').innerHTML, /Browser companion optional/);
  assert.match(h.get('#app').innerHTML, /Latest today:/);
  h.eval("bannerCompact=false;");

  h.eval(`mlReport={status:'ok',scope:'selected_day',activeSeconds:600,minRequiredSeconds:120,
    indices:{hyperactivity:{score:72.4,band:'Elevated',drivers:[{key:'switchRatePerMin',label:'Tab switch rate',value:2.5,unit:'/min',weightPct:42}]},
             inattentiveness:{score:41.2,band:'Moderate',drivers:[{key:'medianDwellSeconds',label:'Short median focus dwell',value:95,unit:'s',weightPct:35}]}},
    features:{activeSeconds:600,uniqueDomains:3,boutCount:8,switchRatePerMin:2.5,tabSwitches:25,burstSwitchRatio:0.4,shortBoutRatio:0.5,medianDwellSeconds:95,domainEntropy:0.7,idleFragmentationRate:1.2,offTaskRatio:0.5},
    baseline:{available:true,daysCount:3,hyperactivityMean:40,hyperactivityStd:10,zHyperactivity:3.24,inattentivenessMean:38,inattentivenessStd:5,zInattentiveness:0.64,anomaly:true},
    trend:[{date:'2026-11-30',hyperactivityScore:72.4,inattentivenessScore:41.2}],
    clusters:{available:true,windowCount:6,clusters:[{label:'Sustained Focus',count:4,share:0.667,avgSwitchRatePerMin:0.5,avgMedianDwellSeconds:300,avgDomainEntropy:0.2}]},
    topDistractingDomains:[{domain:'reddit.com',activeSeconds:240,bouts:5,shortBoutRatio:0.8}],
    focusPurity:{segmentCount:2,focusBrowsingSeconds:300,onTaskSeconds:240,offTaskSeconds:60,focusPurityPct:80,bannedExposure:{ruleCount:1,bannedSeconds:30,bannedHits:1,domains:[{domain:'youtube.com',seconds:30}]}},
    circadianProfile:{available:true,hours:[{hour:10,label:'10:00',activeSeconds:600,focusSeconds:300,switches:1,readinessScore:88}],peakHours:[{hour:10,label:'10:00',activeSeconds:600,focusSeconds:300,switches:1,readinessScore:88}],highFrictionHours:[]},
    moodCorrelations:{available:true,pairedCheckins:4,stressVsSwitchRate:0.82,energyVsDwell:0.75,insights:['Higher stress aligns with faster switching.']},
    adaptiveRecommendation:{recommendedMinutes:15,frictionLevel:'high',reason:'Elevated drift.',peakHourHint:'10:00',task:{id:'t',title:'Read <article>',status:'planned',estimatedMinutes:25,verifiedSeconds:90,requiredDomains:['example.org']}},
    polyglotHealth:{postgres:{tasks:1,sessions:1,segments:2,checkins:4,outboxTotal:3,outboxProcessed:3,outboxSyncPct:100,consentEpochDrift:0},mongodb:{activityEvents:42,taskEventMirror:3}},
    modelInfo:{algorithm:'Logistic + KMeans',totalEventsAnalyzed:42},
    disclaimer:'Non-diagnostic ML pattern analysis.'}; view='ml'; render();`);
  assert.match(h.get('#app').innerHTML, /Hyperactivity \/ Restlessness Index/);
  assert.match(h.get('#app').innerHTML, /Inattentiveness \/ Drift Index/);
  assert.match(h.get('#app').innerHTML, /Focus-session purity/);
  assert.match(h.get('#app').innerHTML, /Polyglot store health/);
  assert.match(h.get('#app').innerHTML, /Peak focus hours/);
  assert.match(h.get('#app').innerHTML, /class="circadian-strip"/);
  assert.match(h.get('#app').innerHTML, /Start 15m focus/);
  assert.match(h.get('#app').innerHTML, /reddit\.com/);
});
