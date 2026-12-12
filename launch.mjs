// Session launcher for the installed official Codex. Never edits its files.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {packageRoot,defaultPetId,verifyAssets,installOnConnection} from './cli.mjs';
import {CdpConnection,listTargets,isNativePetTarget} from './cdp.mjs';
import {dataDir,sessionDir,readSettings,writeSettings} from './settings.mjs';
import {readCore,hasCore} from './core-runtime.mjs';
import {readAppearance} from './appearance.mjs';
import {readPreferences} from './preferences.mjs';
import {createDragCompatibility,createVisibilityBridge} from './drag-compatibility.mjs';
import readline from 'node:readline';
import {createPetStartupRetry,selectCodex,superviseCodex} from './codex-lifecycle.mjs';
import {restoreNativePets} from './restore.mjs';
const stateFile=path.join(sessionDir,'controller.json');
const stopFile=path.join(sessionDir,'stop-request');
const lockFile=path.join(sessionDir,'controller.lock');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export function discoverCodex() {
  const script=`$ErrorActionPreference='Stop'
$pkg=Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1
$registeredEntry=$null
if ($pkg -and $pkg.PackageFamilyName -ieq 'OpenAI.Codex_2p2nqsd0c76g0') {
  $localData=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
  if ($localData) {
    $aliasPath=Join-Path $localData 'Microsoft/WindowsApps/chatgpt-desktop.exe'
    $entry=Get-Item -LiteralPath $aliasPath -Force -ErrorAction SilentlyContinue
    if ($entry -and !$entry.PSIsContainer -and $entry.Length -eq 0 -and ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      $registeredEntry=$entry.FullName
    }
  }
}
$apps=@(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe' OR Name = 'Codex.exe'" |
  Where-Object { $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch 'live2d-codex-profiles' -and $_.ExecutablePath -match '(?i)[\\\\/]app[\\\\/](ChatGPT|Codex)\\.exe$' } |
  ForEach-Object {
    $m=[regex]::Match($_.CommandLine,'--remote-debugging-port(?:=|\\s+)(\\d+)')
    [pscustomobject]@{pid=$_.ProcessId;executable=$_.ExecutablePath;port=$(if($m.Success){[int]$m.Groups[1].Value}else{$null})}
  })
[pscustomobject]@{packagePath=$pkg.InstallLocation;packageVersion=[string]$pkg.Version;packageFamily=$pkg.PackageFamilyName;registeredEntry=$registeredEntry;running=$apps} | ConvertTo-Json -Depth 4 -Compress`;
  const raw=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true,timeout:15000});
  const found=JSON.parse(raw.replace(/^\uFEFF/,''));
  if(found.packagePath) {
    found.running=found.running.flatMap(app=>{
      const version=registeredCodexProcessVersion(app.executable,found.packagePath,found.packageFamily);
      return version?[{...app,version}]:[];
    });
    found.executable=path.join(found.packagePath,'app','ChatGPT.exe');
  } else found.executable=found.running[0]?.executable??null;
  return found;
}

export function registeredCodexProcessVersion(executable,packagePath,packageFamily) {
  if(!executable||!packageFamily)return null;
  const windows=path.win32;
  const appFolder=windows.dirname(executable);
  if(windows.basename(appFolder).toLowerCase()!=='app'||!/^(ChatGPT|Codex)\.exe$/i.test(windows.basename(executable)))return null;
  const processPackage=windows.dirname(appFolder);
  if(windows.dirname(processPackage).toLowerCase()!==windows.dirname(packagePath).toLowerCase())return null;
  // A Store update can register a new version while the old package still owns the running window.
  const [name,version,,,publisher,...extra]=windows.basename(processPackage).split('_');
  if(extra.length||!/^\d+(\.\d+){3}$/.test(version??'')||`${name}_${publisher}`.toLowerCase()!==packageFamily.toLowerCase())return null;
  return version;
}

export function preflight() {
  const found=discoverCodex();
  if(selectCodex(found).kind==='needs-relaunch')return {ready:false,reason:'running-without-debug-port',message:'当前 Codex 未开启宠物接入通道。请完整退出一次，保持助手运行，由助手接续打开；无需手动再点 Codex。',found};
  if(!found.registeredEntry&&(!found.executable||!fs.existsSync(found.executable)))return {ready:false,reason:'codex-not-found',message:'未找到已安装的官方 Codex。',found};
  return {ready:true,found};
}

function writeState(state){fs.mkdirSync(sessionDir,{recursive:true});const temporary=stateFile+'.'+process.pid+'.tmp';fs.writeFileSync(temporary,JSON.stringify(state,null,2));fs.renameSync(temporary,stateFile);}
function log(message){fs.appendFileSync(path.join(sessionDir,'controller.log'),new Date().toISOString()+' '+message+'\n');}
function ownLock() {
  fs.mkdirSync(sessionDir,{recursive:true});
  if(fs.existsSync(lockFile)){
    const pid=Number(fs.readFileSync(lockFile,'utf8'));let alive=false;
    try{process.kill(pid,0);alive=true;}catch{}
    if(alive)throw new Error('Live2D 控制器已经运行。');
    fs.unlinkSync(lockFile);
  }
  const fd=fs.openSync(lockFile,'wx');fs.writeFileSync(fd,String(process.pid));fs.closeSync(fd);
}
function releaseLock(){try{if(fs.readFileSync(lockFile,'utf8')===String(process.pid))fs.unlinkSync(lockFile);}catch{}}
async function freePort(){return new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});}
function nativeEnvironment(){
  const env={...process.env};
  for(const key of Object.keys(env))if((key.startsWith('CODEX_')&&!['CODEX_HOME','CODEX_SQLITE_HOME','CODEX_ELECTRON_USER_DATA_PATH'].includes(key))||['ELECTRON_RUN_AS_NODE','NODE_OPTIONS'].includes(key))delete env[key];
  return env;
}

async function spawnCodexEntry(executable,args){
  const child=spawn(executable,args,{env:nativeEnvironment(),windowsHide:true,detached:true,stdio:'ignore'});
  await new Promise((resolve,reject)=>{
    child.once('spawn',resolve);
    child.once('error',reject);
  });
  child.unref();
  return child.pid;
}

export async function launchOfficialCodex(found,{reservePort=freePort,start=spawnCodexEntry}={}){
  const port=await reservePort();
  const args=['--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port];
  if(found.registeredEntry){
    try {
      const appPid=await start(found.registeredEntry,args);
      return {appPid,port,launchMethod:'windows-app-alias'};
    } catch(error) {
      // The alias can be switched off or invalidated between discovery and spawn.
      // Fall back only if Windows did not create a process.
      if(!found.executable)throw error;
    }
  }
  return {appPid:await start(found.executable,args),port,launchMethod:'direct-executable'};
}

// A separate desktop entry prepares the app for a later opt-in. It does
// not start the controller, open the pet, or schedule a restart.
export async function openCodexOnly({discover=discoverCodex,launch=launchOfficialCodex}={}){
  const found=await discover(),choice=selectCodex(found);
  if(choice.kind==='attach')return {status:'already-running',appPid:choice.app.pid};
  if(choice.kind==='needs-relaunch')return {status:'already-running',appPid:choice.pids[0]};
  if(choice.kind!=='launch')throw new Error('未找到已安装的官方 Codex。');
  return {status:'started',...await launch(found)};
}

// Wait for the app's open-state reply before requesting that it open the pet.
export async function requestPetWindow(port,{targets,canOpen=()=>true}={}){
  const main=(targets??await listTargets(port)).find(target=>{
    if(target.type!=='page'||!target.webSocketDebuggerUrl||isNativePetTarget(target))return false;
    try{const url=new URL(target.url);return url.protocol==='app:'&&url.hostname==='-'&&url.pathname==='/index.html'&&!url.searchParams.has('initialRoute');}catch{return false;}
  });
  if(!main)return {requested:false,reason:'main-window-not-ready'};
  const connection=await CdpConnection.connect(main.webSocketDebuggerUrl).catch(()=>null);
  if(!connection)return {requested:false,reason:'main-window-not-ready'};
  try{
    const state=await connection.evaluate(`(async()=>{
      const bridge=globalThis.electronBridge;
      if(typeof bridge?.sendMessageFromView!=='function')return {reason:'bridge-not-ready'};
      let handler,timer;
      const openState=new Promise(resolve=>{
        handler=event=>{if(event.data?.type==='avatar-overlay-open-state-changed'&&typeof event.data.isOpen==='boolean')resolve(event.data.isOpen);};
        window.addEventListener('message',handler);
        timer=setTimeout(()=>resolve(null),2000);
      });
      try{
        await bridge.sendMessageFromView({type:'avatar-overlay-open-state-request'});
        return {isOpen:await openState};
      }finally{clearTimeout(timer);window.removeEventListener('message',handler);}
    })()`);
    if(state?.isOpen===true)return {requested:false,alreadyOpen:true};
    if(state?.isOpen!==false)return {requested:false,reason:state?.reason??'open-state-unavailable'};
    if(!canOpen())return {requested:false,reason:'request-deferred'};
    await connection.evaluate(`(async()=>{await globalThis.electronBridge.sendMessageFromView({type:'avatar-overlay-open'});})()`);
    return {requested:true};
  }finally{connection.close();}
}

function processStillAlive(pid){try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}}


export async function start({port:requestedPort,fps=60,petId=defaultPetId,waitForExit=false,waitTimeoutMs=3600000,openPet=false,watchCodex=false,nativeHelper=false}={}){
  if(![30,60].includes(fps))throw new Error('Choose 30 or 60 FPS');
  const manifest=verifyAssets();readCore();ownLock();
  let stopping=false,reconnectRequested=false,wakeWait=null,currentCompatibility=null,latestState=null;
  let restoration={restored:true,reason:'not-attached',results:[]};
  const base={controllerPid:process.pid,petId,bindingMode:petId===null?'follow-current':'fixed',fps,watchCodex};
  const shouldStop=()=>stopping||fs.existsSync(stopFile);
  const wake=()=>{wakeWait?.();};
  const wait=ms=>new Promise(resolve=>{let timer;const finish=()=>{clearTimeout(timer);if(wakeWait===finish)wakeWait=null;resolve();};timer=setTimeout(finish,ms);wakeWait=finish;});
  const input=readline.createInterface({input:process.stdin});
  input.on('line',line=>{
    if(line.length>1024)return;
    try{
      const message=JSON.parse(line);
      if(message.type==='reconnect'&&Object.keys(message).length===1){reconnectRequested=true;wake();return;}
      if(message.type==='window-drag'&&typeof message.moving==='boolean'&&Object.keys(message).every(k=>['type','moving','nativeFastHideCount'].includes(k))){
        if(latestState&&Number.isInteger(message.nativeFastHideCount)&&message.nativeFastHideCount>=0)latestState.nativeFastHideCount=message.nativeFastHideCount;
        void currentCompatibility?.setMoving(message.moving);
      }
    }catch{}
  });
  input.on('close',()=>{void currentCompatibility?.setMoving(false);if(nativeHelper){stopping=true;wake();}});
  try{
    if(fs.existsSync(stopFile))fs.unlinkSync(stopFile);
    if(!requestedPort&&!waitForExit){const check=preflight();if(!check.ready)throw new Error(check.message);}
    let lastLifecycle='';
    const onState=value=>{
      latestState={...base,...value,appPid:null,port:null,updatedAt:new Date().toISOString()};writeState(latestState);
      const identity=JSON.stringify(value);if(identity!==lastLifecycle){log('Connection lifecycle: '+identity);lastLifecycle=identity;}
    };
    const runSession=async connectionInfo=>{
      const {appPid,port}=connectionInfo;
      const state={...base,...connectionInfo,status:'waiting-for-pet',startedAt:new Date().toISOString()};latestState=state;
      const visibilityBridge=createVisibilityBridge(port);
      const compatibility=createDragCompatibility(visibilityBridge,{enabled:readPreferences().dragCompatibility,onChange:value=>{state.dragCompatibility=value;writeState(state);}});
      currentCompatibility=compatibility;state.dragCompatibility=compatibility.status();
      writeState(state);log('Connected process='+appPid+'; port='+port+'; launch='+(connectionInfo.launchMethod??'existing-process')+'; petId='+petId+'; fps='+fps);
      const targetsState=new Map();
      const startupRetry=openPet?createPetStartupRetry():null;
      const canOpenPet=()=>{
        const guard=compatibility.status();
        return !shouldStop()&&!guard.temporarilyHidden&&!(guard.enabled&&guard.moving);
      };
      let unreachable=0,hadVisiblePet=false;
      const begin=Date.now();
      try{
        while(!shouldStop()){
          if(appPid&&!processStillAlive(appPid)){log('Codex exited; watching for its next launch.');break;}
          if(reconnectRequested){targetsState.clear();reconnectRequested=false;startupRetry?.reset();}
          const preferences=readPreferences(),{petSize}=readSettings();state.earlyAvoidance=preferences.earlyAvoidance;state.avoidanceTrigger=preferences.avoidanceTrigger;
          if(compatibility.status().enabled!==preferences.dragCompatibility)void compatibility.setEnabled(preferences.dragCompatibility);
          if(compatibility.status().temporarilyHidden||compatibility.status().enabled&&compatibility.status().moving){state.dragCompatibility=compatibility.status();state.updatedAt=new Date().toISOString();writeState(state);await sleep(100);continue;}
          let allTargets,targets;
          try{
            allTargets=await listTargets(port);
            targets=allTargets.filter(isNativePetTarget);
            unreachable=0;
          }catch(error){
            unreachable++;
            if(unreachable>=3){state.status='reconnecting';state.updatedAt=new Date().toISOString();writeState(state);}
            if(Date.now()-begin>20000&&unreachable>8){log('Codex connection closed; rediscovering the current process.');break;}
            await sleep(700);continue;
          }
          const ids=new Set(targets.map(t=>t.id));
          for(const id of targetsState.keys())if(!ids.has(id))targetsState.delete(id);
          let sampled=false;
          for(const target of targets){
            const previous=targetsState.get(target.id);
            if(previous?.attempts>=3||(previous?.petSize===petSize&&previous.nextCheck>Date.now()))continue;
            const connection=await CdpConnection.connect(target.webSocketDebuggerUrl).catch(()=>null);if(!connection)continue;
            try{
              // Keep auto mode unbound: Codex may briefly render its built-in pet
              // before restoring the signed-in account's selected custom pet.
              const snapshot=await connection.evaluate('({status:globalThis.__codexLive2D?.status?.()??null,vendorBuildId:globalThis.__dshLive2dPetVendor?.buildId??null,selectedPetId:document.querySelector(".codex-avatar-root[data-codex-pet-id][data-codex-pet-state]")?.getAttribute("data-codex-pet-id")??null,visibility:document.visibilityState})');
              let status=snapshot.status;
              if(!status||status.disposed||snapshot.vendorBuildId!==manifest.runtime_build.id||status.rendererBuildId!==manifest.renderer_build){status=await installOnConnection(connection,{petId,fps,petSize});log(`Attached to official pet window ${target.id}; active=${status.active}`);}
              const appearance=readAppearance();
              if(JSON.stringify(status.appearance)!==JSON.stringify(appearance))status=await connection.evaluate(`globalThis.__codexLive2D.setAppearance(${JSON.stringify(appearance)})`);
              if(status.petSize!==petSize)status=await connection.evaluate(`globalThis.__codexLive2D.setPetSize(${petSize})`);
              const observedAt=Date.now();
              targetsState.set(target.id,{
                petSize,nextCheck:observedAt+3000,observedAt,status,visibility:snapshot.visibility,selectedPetId:snapshot.selectedPetId,
                attempts:status.active?0:(previous?.attempts??0)+(status.lastError&&!status.lastError.includes('root not found')?1:0)
              });
              sampled=true;
              if(status.active)void visibilityBridge.prepare().catch(()=>{});
            }catch(error){log(`Pet renderer attach failed: ${error.message.slice(0,400)}`);targetsState.set(target.id,{petSize,nextCheck:Date.now()+10000,attempts:(previous?.attempts??0)+1});}
            finally{connection.close();}
          }
          const observations=[...targetsState.values()].filter(entry=>entry.status);
          const visible=observations.find(entry=>entry.visibility==='visible'&&entry.status.active);
          const hidden=observations.length>0&&observations.every(entry=>entry.visibility==='hidden');
          const latest=visible??observations[0];
          const lastError=latest?.status.lastError;
          let status='waiting-for-pet';
          if(visible){status='active';hadVisiblePet=true;}
          else if(hidden||hadVisiblePet&&!targets.length)status='pet-hidden';
          else if(lastError){
            if(lastError.includes('pet root not found')||lastError.includes('pet root is not available')){
              if(petId!==null)status='waiting-for-selected-pet';
            }else status='waiting-or-failed';
          }
          if(sampled||state.status!==status){
            if(status==='pet-hidden'&&state.status!==status)log('Native pet window is hidden.');
            state.status=status;
            state.selectedPetId=latest?.selectedPetId??null;
            state.lastStatus=latest?.status;
            state.updatedAt=new Date().toISOString();
            writeState(state);
          }
          if(startupRetry&&canOpenPet()){
            try{
              const result=await startupRetry.tryRequest(visible?.observedAt??null,()=>requestPetWindow(port,{
                targets:allTargets,canOpen:()=>canOpenPet()&&startupRetry.isActive()
              }));
              if(result?.requested)log('Requested that Codex show the pet window.');
            }catch(error){log(`Native pet visibility request failed: ${error.message.slice(0,200)}`);}
          }
          await sleep(700);
        }

      }finally{await compatibility.close();currentCompatibility=null;}
      restoration=appPid&&!processStillAlive(appPid)?{restored:true,reason:'app-exited',results:[]}:await restoreNativePets(port);
      log('Native pet restoration: '+JSON.stringify(restoration));
    };
    if(requestedPort)await runSession({appPid:null,port:requestedPort,version:null,startedOfficialClient:false});
    else await superviseCodex({discover:discoverCodex,launch:launchOfficialCodex,runSession,onState,shouldStop,
      takeLaunchRequest:()=>{const requested=reconnectRequested;reconnectRequested=false;return requested;},wait,
      watch:watchCodex,timeoutMs:watchCodex?Infinity:waitTimeoutMs});
    if(latestState?.port===null)restoration={restored:true,reason:'not-attached',results:[]};
    latestState={...(latestState??base),restoration,status:'stopped',stoppedAt:new Date().toISOString()};writeState(latestState);
  }finally{stopping=true;input.close();releaseLock();}
}

async function main(){
  const args=process.argv.slice(2),command=args.shift()??'preflight';
  const value=(flag,fallback)=>{const i=args.indexOf(flag);return i>=0?args[i+1]:fallback;};
  if(command==='preflight'){const result=preflight();console.log(JSON.stringify(result,null,2));process.exitCode=result.ready?0:2;return;}
  if(command==='open-codex'){console.log(JSON.stringify(await openCodexOnly()));return;}
  if(command==='start'){const settings=readSettings();await start({port:value('--port',null)==null?null:Number(value('--port')),fps:Number(value('--fps',String(settings.fps))),petId:value('--pet-id',settings.petId),waitForExit:args.includes('--wait-for-exit'),openPet:args.includes('--open-pet'),watchCodex:args.includes('--watch-codex'),nativeHelper:args.includes('--native-helper')});return;}
  if(command==='configure'){
    if(fs.existsSync(lockFile)){const pid=Number(fs.readFileSync(lockFile,'utf8'));if(processStillAlive(pid))throw new Error('Restore the original pet before changing the binding or FPS.');}
    const settings=readSettings();
    const id=value('--pet-id',settings.petId);
    console.log(JSON.stringify(writeSettings({petId:id==='auto'?null:id,fps:Number(value('--fps',String(settings.fps)))})));return;
  }
  if(command==='environment'){console.log(JSON.stringify({dataDir,coreReady:hasCore(),settings:readSettings()}));return;}
  if(command==='set-pet-size'){console.log(JSON.stringify(writeSettings({petSize:Number(args[0])})));return;}
  if(command==='restore'){
    fs.mkdirSync(sessionDir,{recursive:true});fs.writeFileSync(stopFile,'stop');
    let state=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):null;
    const owner=fs.existsSync(lockFile)?Number(fs.readFileSync(lockFile,'utf8')):null;
    if(owner&&processStillAlive(owner)){
      const deadline=Date.now()+25000;
      // The controller owns restoration while stopping. A second caller must
      // not reload a page that the attach loop is still using.
      while(fs.existsSync(lockFile)&&processStillAlive(owner)&&Date.now()<deadline)await sleep(100);
      if(fs.existsSync(lockFile)&&processStillAlive(owner))throw new Error('控制器仍在停止，请稍后重试恢复。');
      state=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):null;
      if(state?.controllerPid===owner&&state?.status==='stopped'&&state.restoration){console.log(JSON.stringify(state.restoration,null,2));return;}
    }
    const result=state?.port?await restoreNativePets(state.port):{restored:true,reason:'not-started',results:[]};
    if(state){state.restoration=result;writeState(state);}
    console.log(JSON.stringify(result,null,2));return;
  }
  if(command==='status'){console.log(fs.existsSync(stateFile)?fs.readFileSync(stateFile,'utf8'):'{"status":"not-started"}');return;}
  throw new Error('Commands: preflight, open-codex, start, status, restore, configure, environment');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{fs.mkdirSync(sessionDir,{recursive:true});log(error.message);console.error(error.message);process.exitCode=1;});
