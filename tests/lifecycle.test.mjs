import './isolated-data.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {runInNewContext} from 'node:vm';
import {CdpConnection} from '../cdp.mjs';
import {createPetStartupRetry,selectCodex,acquireCodex,superviseCodex} from '../codex-lifecycle.mjs';
import {launchOfficialCodex,openCodexOnly,registeredCodexProcessVersion,requestPetWindow} from '../launch.mjs';
const installed=running=>({executable:'official-codex.exe',packageVersion:'fixture',running});
const app=(pid,port=null)=>({pid,port});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('the registered Windows entry launches Codex with its original pet connection flags',async()=>{
  const alias='C:/WindowsApps/chatgpt-desktop.exe', executable='C:/Program Files/WindowsApps/ChatGPT.exe';
  const attempts=[];
  const result=await launchOfficialCodex({registeredEntry:alias,executable},{
    reservePort:async()=>61230,
    start:async(path,flags)=>{attempts.push({path,flags});return 100;}
  });
  assert.deepEqual(attempts,[{path:alias,flags:['--remote-debugging-address=127.0.0.1','--remote-debugging-port=61230']}]);
  assert.deepEqual(result,{appPid:100,port:61230,launchMethod:'windows-app-alias'});
});

test('a disabled registered entry falls back once without changing the selected port',async()=>{
  const alias='C:/WindowsApps/chatgpt-desktop.exe', executable='C:/Program Files/WindowsApps/ChatGPT.exe';
  const attempts=[];
  const result=await launchOfficialCodex({registeredEntry:alias,executable},{
    reservePort:async()=>61231,
    start:async(path,flags)=>{
      attempts.push({path,port:flags[1]});
      if(path===alias)throw new Error('Windows did not launch the alias');
      return 101;
    }
  });
  assert.deepEqual(attempts,[{path:alias,port:'--remote-debugging-port=61231'},{path:executable,port:'--remote-debugging-port=61231'}]);
  assert.deepEqual(result,{appPid:101,port:61231,launchMethod:'direct-executable'});
});

function mockNativeMainPage(t){
  const target={type:'page',url:'app://-/index.html',webSocketDebuggerUrl:'ws://127.0.0.1:1/devtools/page/main'};
  const window=new EventTarget();
  let queryTimeout;
  const page={window,setTimeout(callback){queryTimeout=callback;return 1;},clearTimeout(){queryTimeout=null;}};
  const connect=t.mock.method(CdpConnection,'connect',async url=>{
    assert.equal(url,target.webSocketDebuggerUrl);
    return {evaluate:expression=>runInNewContext(expression,page),close(){}};
  });
  return {
    target,connect,
    enableBridge(sendMessageFromView){page.electronBridge={sendMessageFromView};},
    respond(isOpen){window.dispatchEvent(new MessageEvent('message',{data:{type:'avatar-overlay-open-state-changed',isOpen}}));},
    expireQuery(){queryTimeout();}
  };
}

test('startup uses the first ready main page poll and waits for a confirmed closed state',async t=>{
  const native=mockNativeMainPage(t);
  let now=0;
  const startup=createPetStartupRetry({now:()=>now});
  let targets=[
    {...native.target,url:'about:blank'},
    {...native.target,type:'service_worker'},
    {...native.target,url:'app://-/index.html?initialRoute=%2Favatar-overlay'},
    {...native.target,url:'app://-/index.html?initialRoute=%2Fother'},
    {type:'page',url:'app://-/index.html'}
  ];
  const poll=()=>startup.tryRequest(null,()=>requestPetWindow(0,{targets}));
  for(const pollAt of [0,700]){
    now=pollAt;
    assert.deepEqual(await poll(),{requested:false,reason:'main-window-not-ready'});
  }
  assert.equal(native.connect.mock.callCount(),0);
  now=1400;
  targets=[...targets,native.target];
  native.connect.mock.mockImplementationOnce(async()=>{throw new Error('CDP target closed');});
  assert.deepEqual(await poll(),{requested:false,reason:'main-window-not-ready'});

  now=2100;
  assert.deepEqual(await poll(),{requested:false,reason:'bridge-not-ready'});

  now=2800;
  const messages=[];
  let querySent;
  const queried=new Promise(resolve=>{querySent=resolve;});
  native.enableBridge(({type})=>{
    messages.push({at:now,type});
    if(type==='avatar-overlay-open-state-request')querySent(true);
  });
  const pending=poll();
  assert.equal(await Promise.race([queried,pending.then(()=>false)]),true);
  assert.deepEqual(messages,[{at:2800,type:'avatar-overlay-open-state-request'}]);
  now=2950;
  native.respond(false);
  assert.deepEqual(await pending,{requested:true});
  assert.deepEqual(messages,[
    {at:2800,type:'avatar-overlay-open-state-request'},
    {at:2950,type:'avatar-overlay-open'}
  ]);
  assert.equal(native.connect.mock.callCount(),3);
});

test('unanswered startup queries use the retry interval and late replies respect drag and expiry',async t=>{
  const native=mockNativeMainPage(t);
  let now=0,dragging=false;
  const startup=createPetStartupRetry({now:()=>now});
  const poll=()=>startup.tryRequest(null,()=>requestPetWindow(0,{targets:[native.target],canOpen:()=>!dragging&&startup.isActive()}));
  const messages=[];
  let reply=()=>{native.respond('false');now+=2000;native.expireQuery();};
  native.enableBridge(({type})=>{
    messages.push(type);
    if(type==='avatar-overlay-open-state-request')reply();
  });
  assert.deepEqual(await poll(),{requested:false,reason:'open-state-unavailable'});
  now=4999;assert.equal(await poll(),undefined);
  now=5000;reply=()=>native.respond(true);
  assert.deepEqual(await poll(),{requested:false,alreadyOpen:true});
  now=10000;reply=()=>{dragging=true;native.respond(false);};
  assert.deepEqual(await poll(),{requested:false,reason:'request-deferred'});
  now=59900;dragging=false;reply=()=>{now=60000;native.respond(false);};
  assert.deepEqual(await poll(),{requested:false,reason:'request-deferred'});
  assert.deepEqual(messages,Array(4).fill('avatar-overlay-open-state-request'));
});

test('startup retries when Codex opens the pet briefly and then hides it',async()=>{
  let now=0;
  const startup=createPetStartupRetry({now:()=>now});
  const opened={requested:true},request=()=>opened;
  assert.equal(await startup.tryRequest(null,request),opened);
  now=700;assert.equal(await startup.tryRequest(now,request),undefined);
  now=3500;assert.equal(await startup.tryRequest(null,request),undefined);
  now=4999;assert.equal(await startup.tryRequest(null,request),undefined);
  now=5000;assert.equal(await startup.tryRequest(null,request),opened);
  now=5700;assert.equal(await startup.tryRequest(now,request),undefined);
  now=12000;assert.equal(await startup.tryRequest(5700,request),undefined);
  // A cached visible sample cannot finish verification.
  assert.equal(await startup.tryRequest(null,request),opened);
});

test('six seconds of fresh visibility preserve a later manual hide until Show pet',async()=>{
  let now=0;
  const startup=createPetStartupRetry({now:()=>now});
  const opened={requested:true},request=()=>opened;
  now=700;assert.equal(await startup.tryRequest(now,request),undefined);
  now=6699;assert.equal(await startup.tryRequest(now,request),undefined);
  assert.equal(startup.isActive(),true);
  now=6700;assert.equal(await startup.tryRequest(now,request),undefined);
  now=7700;assert.equal(await startup.tryRequest(null,request),undefined);
  startup.reset();
  assert.equal(await startup.tryRequest(null,request),opened);
  now+=60000;assert.equal(await startup.tryRequest(null,request),undefined);
});

test('the Codex-only entry leaves a running app alone and supports connecting later',async()=>{
  const neverLaunch=()=>assert.fail('an existing Codex must be reused');
  for(const current of [app(10),app(10,61108)]){
    assert.deepEqual(await openCodexOnly({discover:()=>installed([current]),launch:neverLaunch}),
      {status:'already-running',appPid:10});
  }
  let current=installed([]),launches=0;
  const opened=await openCodexOnly({discover:()=>current,launch:async()=>{
    launches++;current=installed([app(20,61109)]);return {appPid:20,port:61109};
  }});
  assert.equal(opened.status,'started');
  assert.equal(fs.existsSync(path.join(process.env.DAFEIYU_DATA_DIR,'sessions','controller.lock')),false);
  const attached=await acquireCodex({discover:()=>current,launch:neverLaunch});
  assert.equal(attached.appPid,opened.appPid);
  assert.equal(attached.port,opened.port);
  assert.equal(launches,1);
});

test('an existing compatible Codex is selected even alongside an ordinary process',()=>{
  assert.equal(selectCodex(installed([app(10),app(20,61108)])).app.pid,20);
  for(const port of [null,0,80,65536,'61108'])assert.equal(selectCodex(installed([app(10,port)])).kind,'needs-relaunch');
});

test('a running official Store package is still recognized after an update registers a new one',async()=>{
  const root='C:/Program Files/WindowsApps/';
  const latest=root+'OpenAI.Codex_26.1120.6357.0_x64__publisher';
  const older=root+'OpenAI.Codex_26.1120.5083.0_x64__publisher/app/ChatGPT.exe';
  const family='OpenAI.Codex_publisher';
  const version=registeredCodexProcessVersion(older,latest,family);
  assert.equal(version,'26.1120.5083.0');
  assert.equal(registeredCodexProcessVersion(older.replace('publisher','different'),latest,family),null);
  assert.equal(registeredCodexProcessVersion(older.replace(root,'D:/Downloads/'),latest,family),null);
  const connection=await acquireCodex({
    discover:()=>({...installed([{...app(10,61108),version}]),packageVersion:'26.1120.6357.0'}),
    launch:()=>assert.fail('must reuse the older process')
  });
  assert.equal(connection.appPid,10);
  assert.equal(connection.version,version);
});

test('closing and immediately reopening normally is rediscovered without launching a duplicate',async()=>{
  const sequence=[installed([app(10)]),installed([app(20)]),installed([])],states=[];let launched=0;
  const connected=await acquireCodex({discover:()=>sequence.shift(),wait:async()=>{},onState:value=>states.push(value),launch:async()=>{launched++;return {appPid:30,port:61108}}});
  assert.equal(launched,1);assert.equal(connected.appPid,30);
  assert.deepEqual(states.map(x=>x.waitingPids),[[10],[20]]);
  assert.equal(states[1].waitingReason,'reopened-without-connection');
});

test('a manually reopened compatible process attaches immediately instead of waiting for old PIDs',async()=>{
  const sequence=[installed([app(10)]),installed([app(20,61109)])];let launched=false;
  const next=await acquireCodex({discover:()=>sequence.shift(),wait:async()=>{},launch:async()=>{launched=true}});
  assert.equal(next.appPid,20);assert.equal(next.startedOfficialClient,false);assert.equal(launched,false);
});

test('after app exit the supervisor waits without reopening Codex, then attaches its next compatible launch',async()=>{
  let stopped=false,current=installed([app(10,61108)]),sessions=0,launched=0;
  await superviseCodex({watch:true,discover:()=>current,launch:async()=>{launched++},shouldStop:()=>stopped,wait:async()=>{},
    runSession:async info=>{sessions++;assert.equal(info.appPid,sessions===1?10:20);if(sessions===1)current=installed([]);else stopped=true},
    onState:value=>{assert.equal(value.status,'watching-for-codex');assert.equal(launched,0);current=installed([app(20,61109)])}});
  assert.equal(sessions,2);assert.equal(launched,0);
});

test('an explicit helper click opens Codex from the idle watcher',async()=>{
  let stopped=false,request=false,current=installed([app(10,61108)]),launched=0,sessions=0;
  await superviseCodex({watch:true,discover:()=>current,shouldStop:()=>stopped,wait:async()=>{},takeLaunchRequest:()=>{const result=request;request=false;return result},
    launch:async()=>{launched++;return {appPid:20,port:61109}},
    runSession:async()=>{sessions++;if(sessions===1)current=installed([]);else stopped=true},onState:()=>{assert.equal(launched,0);request=true}});
  assert.equal(launched,1);assert.equal(sessions,2);
});

test('ordinary manual restarts remain open until the user arranges a handoff',async()=>{
  let stopped=false,request=false,normal=false,launched=0;const states=[];
  await superviseCodex({watch:true,discover:()=>normal?installed([app(20)]):installed([app(10,61108)]),shouldStop:()=>stopped,wait:async()=>{},
    takeLaunchRequest:()=>{const result=request;request=false;return result},launch:async()=>{launched++},runSession:async()=>{normal=true},
    onState:value=>{states.push(value);if(states.length===1)request=true;else stopped=true}});
  assert.deepEqual(states.map(x=>x.autoRelaunch),[false,true]);assert.equal(launched,0);
});

test('stopping while discovery is pending cannot open an application',async()=>{
  let stopped=false,launched=0;
  const result=await acquireCodex({discover:async()=>{stopped=true;return installed([])},shouldStop:()=>stopped,launch:async()=>{launched++}});
  assert.equal(result,null);assert.equal(launched,0);
});

test('cancelling an idle watcher does not wake Codex',async()=>{
  let stopped=false,launched=0,sessions=0;
  await superviseCodex({watch:true,discover:()=>sessions?installed([]):installed([app(10,61108)]),shouldStop:()=>stopped,
    launch:async()=>{launched++},runSession:async()=>{sessions++},wait:async()=>{},onState:()=>{stopped=true}});
  assert.equal(sessions,1);assert.equal(launched,0);
});

test('bounded non-watching waits still expire without closing Codex',async()=>{
  let now=0;const states=[];
  const result=await acquireCodex({discover:()=>installed([app(10)]),launch:()=>assert.fail('must not launch'),onState:value=>states.push(value),
    now:()=>now,timeoutMs:10,wait:async()=>{now=11}});
  assert.equal(result,null);assert.equal(states.at(-1).status,'expired');
});

test('the native-helper controller exits when its owning input pipe closes',async t=>{
  const data=process.env.DAFEIYU_DATA_DIR;
  if(!fs.existsSync(path.join(data,'runtime/live2dcubismcore.min.js'))){t.skip('Locally licensed Core required for the process integration check');return;}
  const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));
  const child=spawn(process.execPath,[path.resolve('launch.mjs'),'start','--port',String(port),'--native-helper'],{env:{...process.env},windowsHide:true,stdio:['pipe','ignore','pipe']});
  let errors='';child.stderr.on('data',data=>{errors+=data});
  const completed=new Promise(resolve=>child.once('exit',code=>resolve(code)));
  let deadline;
  try{
    const stateFile=path.join(data,'sessions/controller.json');
    for(let i=0;i<100&&!fs.existsSync(stateFile);i++)await pause(25);
    assert.equal(fs.existsSync(stateFile),true,errors);child.stdin.end();
    const code=await Promise.race([completed,new Promise((_,reject)=>{deadline=setTimeout(()=>reject(Error('Orphan controller did not stop')),6000)})]);
    assert.equal(code,0,errors);assert.equal(JSON.parse(fs.readFileSync(stateFile,'utf8')).status,'stopped');
    assert.equal(fs.existsSync(path.join(data,'sessions/controller.lock')),false);
  }finally{clearTimeout(deadline);if(child.exitCode===null){child.kill();await completed}}
});
