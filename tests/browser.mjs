import './isolated-data.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import http from 'node:http';
import {sessionDir,readSettings,writeSettings} from '../settings.mjs';
import {CdpConnection,listTargets} from '../cdp.mjs';
import {installOnConnection,packageRoot} from '../cli.mjs';
const artifacts=path.join(packageRoot,'tests/.artifacts');fs.mkdirSync(artifacts,{recursive:true});
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dafeiyu-browser-'));
const fixturePetId='browser-fixture';
const browser=spawn(process.env.EDGE_BINARY||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--edge-skip-compat-layer-relaunch','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--disable-sync','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
let diagnostic='';browser.stderr.on('data',bytes=>{diagnostic=(diagnostic+bytes.toString()).slice(-3000);});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const report={scope:'Native rectangular hit-region contract with alpha-derived body regions, transparent padding, original event bubbling, separate controls and restore.',checks:[]};
const check=(name,pass,evidence)=>{report.checks.push({name,pass:!!pass,evidence});if(!pass)throw new Error(name);};
let c,proxy,controller;
try{
  const portFile=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!fs.existsSync(portFile);i++){if(browser.exitCode!==null&&browser.exitCode!==0)throw new Error('Browser exited '+browser.exitCode+': '+diagnostic);await sleep(100);}
  c=await CdpConnection.connect((await listTargets(Number(fs.readFileSync(portFile,'utf8').split('\n')[0]))).find(t=>t.type==='page').webSocketDebuggerUrl);
  await c.send('Page.enable');await c.send('Runtime.enable');
  await c.send('Emulation.setDeviceMetricsOverride',{width:900,height:900,deviceScaleFactor:1,mobile:false});
  const frame=(await c.send('Page.getFrameTree')).frameTree.frame.id;
  await c.send('Page.setDocumentContent',{frameId:frame,html:`<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; connect-src blob:"><style>body{margin:0}.group{position:absolute;left:150px;top:160px;width:400px;height:434px}.codex-avatar-root{position:relative;width:400px;height:434px;background-image:linear-gradient(red,blue)}</style></head><body><div class="group" id="pet-group"><div id="native-pet" data-avatar-overlay-hit-region="mascot" data-avatar-mascot="true" data-testid="avatar-mascot-button" style="width:100%;height:100%"><div class="codex-avatar-root" data-codex-pet-id="${fixturePetId}" data-codex-pet-state="idle"></div></div></div><button id="control" data-avatar-overlay-hit-region="realtime-voice" style="position:absolute;left:320px;top:700px;width:60px;height:30px">Control</button></body></html>`});
  await c.evaluate(`window.__petClicks=0;window.__controlClicks=0;document.querySelector('#native-pet').addEventListener('pointerdown',()=>window.__petClicks++);document.querySelector('#control').addEventListener('pointerdown',()=>window.__controlClicks++);window.__nativeHit=(x,y)=>[...document.querySelectorAll('[data-avatar-overlay-hit-region]')].some(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.pointerEvents!=='none'&&s.display!=='none'&&s.visibility!=='hidden'&&x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom&&document.elementsFromPoint(x,y).some(t=>t===e||e.contains(t));});`);
  const csp=await c.send('Runtime.evaluate',{expression:`(()=>{try{new Function('return 1')();return true;}catch{return false;}})()`,returnByValue:true,allowUnsafeEvalBlockedByCSP:false});
  check('strict_csp_blocks_dynamic_functions',csp.result?.value===false);
  await installOnConnection(c,{fps:60,petId:fixturePetId});
  const state=await c.evaluate('globalThis.__codexLive2D.status()');
  await sleep(1200);
  const moving=await c.evaluate('globalThis.__codexLive2D.status()');
  check('real_model_continuously_renders',moving.frames-state.frames>20&&!moving.lastError,{frames:moving.frames-state.frames});
  const hoverHead=await c.evaluate(`(()=>{
    const root=document.querySelector('.codex-avatar-root');
    const rect=root.getBoundingClientRect();
    const h=__codexLive2D.status().interaction.headSample;
    root.setAttribute('data-codex-pet-state','jumping');
    return {x:rect.x+(h.x+h.width/2)*rect.width,y:rect.y+(h.y+h.height/2)*rect.height};
  })()`);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...hoverHead});
  await sleep(400);
  const nativeHover=await c.evaluate('__codexLive2D.status()');
  check('native_hover_jump_does_not_start_a_selfie',
    nativeHover.nativeState==='jumping'&&nativeHover.state==='idle'&&
    nativeHover.motion.history.every(event=>event.group!=='SelfieQuick')&&
    nativeHover.interaction.petting&&nativeHover.face.owner==='head-pat'&&
    nativeHover.face.eyes.left===0&&nativeHover.face.eyes.right===0,nativeHover.face);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:10,y:10});
  await c.evaluate("document.querySelector('.codex-avatar-root').setAttribute('data-codex-pet-state','idle')");
  await sleep(430);
  await c.evaluate('globalThis.__codexLive2D.playMotion("Hammer")');await sleep(500);
  const hammer=await c.evaluate('globalThis.__codexLive2D.status()');
  check('hammer_preserves_character_scale',hammer.modelScale===moving.modelScale&&hammer.sizeMultiplier===1.06);
  check('alpha_mask_loaded',state.active&&state.hitArea.regions>5&&!state.hitArea.error,state.hitArea);
  await c.evaluate('globalThis.__codexLive2D.setAppearance({expression:"star-eyes",autoExpressions:false,accessories:{glasses:"glasses-round",sticker:"sticker-cat",tablecloth:"dark-tablecloth"}})');
  await sleep(800);
  const dressed=await c.evaluate('globalThis.__codexLive2D.status()');
  check('face_and_multiple_accessory_groups_compose',dressed.expression==='星星眼'&&dressed.appearanceParameters.ParamCheek70===1&&dressed.appearanceParameters.ParamCheek83===1&&dressed.appearanceParameters.cc2===1,dressed.appearanceParameters);
  await c.evaluate('globalThis.__codexLive2D.setState("waiting")');await sleep(400);
  check('manual_face_survives_native_state_changes',await c.evaluate('globalThis.__codexLive2D.status().expression==="星星眼"'));
  await c.evaluate('globalThis.__codexLive2D.setAppearance({accessories:{glasses:"glasses-square"}})');await sleep(800);
  const switched=await c.evaluate('globalThis.__codexLive2D.status()');
  check('switching_glasses_replaces_the_previous_pair',switched.appearanceParameters.ParamCheek72===1&&!('ParamCheek70' in switched.appearanceParameters)&&!('ParamCheek83' in switched.appearanceParameters),switched.appearanceParameters);
  await sleep(600);
  check('accessory_values_do_not_accumulate_per_frame',await c.evaluate('globalThis.__codexLive2D.status().appearanceParameters.ParamCheek72===1'));
  check('invalid_appearance_does_not_replace_valid_selection',await c.evaluate('(()=>{try{globalThis.__codexLive2D.setAppearance({accessories:{glasses:"invalid"}})}catch{}return globalThis.__codexLive2D.status().appearance.accessories.glasses==="glasses-square"})()'));
  await c.evaluate('globalThis.__codexLive2D.setAppearance({});globalThis.__codexLive2D.setState("idle")');await sleep(800);
  check('reset_clears_accessories_and_restores_automatic_faces',await c.evaluate('(()=>{const s=globalThis.__codexLive2D.status();return s.appearance.expression==="auto"&&s.appearance.autoExpressions&&Object.values(s.appearance.accessories).every(v=>v==="none")&&Object.keys(s.appearanceParameters).length===0})()'));
  const geometry=await c.evaluate(`(()=>{const root=document.querySelector('.codex-avatar-root').getBoundingClientRect();const areas=[...document.querySelectorAll('[data-codex-live2d-hit-region]')].map(e=>e.getBoundingClientRect());const r=areas[Math.floor(areas.length/2)];return {visible:{x:r.x+r.width/2,y:r.y+r.height/2},top:{x:root.x+root.width/2,y:root.y+2},bottom:{x:root.x+root.width/2,y:root.bottom-2},padding:{x:root.x-20,y:root.y-20},root:root.toJSON(),area:areas.reduce((sum,r)=>sum+r.width*r.height,0),nativePE:getComputedStyle(document.querySelector('#native-pet')).pointerEvents,controlPE:getComputedStyle(document.querySelector('#control')).pointerEvents};})()`);
  const hit=point=>c.evaluate(`window.__nativeHit(${point.x},${point.y})`);
  const liveStatus=()=>c.evaluate('globalThis.__codexLive2D.status()');
  async function waitForStatus(predicate,timeoutMs=8000){
    const end=Date.now()+timeoutMs;
    let status;
    do{status=await liveStatus();if(predicate(status))return status;await sleep(60)}while(Date.now()<end);
    return status;
  }
  check('visible_body_is_interactive',await hit(geometry.visible),geometry.visible);
  check('transparent_top_is_click_through',!await hit(geometry.top),geometry.top);
  check('transparent_bottom_is_click_through',!await hit(geometry.bottom),geometry.bottom);
  check('expanded_drawing_padding_is_click_through',!await hit(geometry.padding),geometry.padding);
  check('whole_sprite_rectangle_is_disabled',geometry.nativePE==='none');
  check('hit_area_is_smaller_than_sprite',geometry.area/(geometry.root.width*geometry.root.height)<0.7,{ratio:geometry.area/(geometry.root.width*geometry.root.height)});
  const scaleGeometry=await c.evaluate(`(()=>{
    const api=__codexLive2D;
    function measure(size){
      const s=api.setPetSize(size),r=document.querySelector('.codex-avatar-root').getBoundingClientRect();
      const rows=[...document.querySelectorAll('[data-codex-live2d-hit-region]')].map(e=>e.getBoundingClientRect());
      const first=rows[0],last=rows.at(-1),h=s.interaction.headRegion;
      return {size:s.petSize,scale:s.modelScale,error:s.hitArea.error,top:first.top,bottom:last.bottom,
        area:rows.reduce((sum,rect)=>sum+rect.width*rect.height,0),head:{x:r.x+(h.x+h.width/2)*r.width,y:r.y+(h.y+h.height*.43)*r.height},
        upper:{x:first.x+first.width/2,y:first.y+first.height/2},control:document.querySelector('#control').getBoundingClientRect().toJSON()};
    }
    const small=measure(60),normal=measure(100),large=measure(130);
    return {small,normal,large,newlyInteractive:__nativeHit(large.upper.x,large.upper.y)};
  })()`);
  const {small,normal,large,newlyInteractive}=scaleGeometry;
  check('size_scales_real_artwork_and_rebuilds_clickable_silhouette',small.area<normal.area&&normal.area<large.area&&large.top<small.top&&newlyInteractive&&!large.error&&Math.abs(large.scale/normal.scale-1.3)<.001&&Math.abs(small.scale/normal.scale-.6)<.001,scaleGeometry);
  check('size_keeps_bottom_and_native_buttons_in_place',Math.abs(large.bottom-small.bottom)<19&&JSON.stringify(large.control)===JSON.stringify(small.control),scaleGeometry);
  for(const shape of [large,small]){
    await c.evaluate(`__codexLive2D.setPetSize(${shape.size})`);
    await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...shape.head});await sleep(490);
    check('head_pat_tracks_the_scaled_artwork_at_'+shape.size,(await liveStatus()).interaction.petting,shape.head);
    await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.padding});await sleep(460);
  }
  await c.evaluate('__codexLive2D.setPetSize(100)');
  async function click(point){await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});await c.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});}
  await click(geometry.visible);await click(geometry.top);await click(geometry.bottom);
  check('visible_body_events_bubble_to_original_handler',await c.evaluate('window.__petClicks')===1);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.top});await sleep(100);
  check('transparent_margin_does_not_hover_pet_group',await c.evaluate(`!document.querySelector('#pet-group').matches(':hover')`));
  await click({x:350,y:715});
  check('original_control_remains_interactive',geometry.controlPE==='auto'&&await c.evaluate('window.__controlClicks')===1);
  await c.evaluate(`window.__nearMessages=[];window.addEventListener('message',event=>{if(event.data?.type==='avatar-overlay-action'&&event.data.action?.type==='pet-pointer-proximity-changed')window.__nearMessages.push(event.data.action.isNear);});`);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.top});await sleep(260);
  await c.evaluate(`window.dispatchEvent(new MessageEvent('message',{data:{type:'avatar-overlay-action',action:{type:'pet-pointer-proximity-changed',isNear:true}}}))`);
  check('native_proximity_does_not_open_controls_in_blank_margin',await c.evaluate(`!globalThis.__codexLive2D.status().controlsHover.expanded&&!window.__nearMessages.includes(true)`));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.visible});
  check('artwork_hover_opens_controls',await c.evaluate(`globalThis.__codexLive2D.status().controlsHover.expanded&&window.__nearMessages.at(-1)===true`));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:350,y:715});await sleep(260);
  check('moving_to_real_control_keeps_controls_open',await c.evaluate(`globalThis.__codexLive2D.status().controlsHover.expanded`));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.padding});await sleep(260);
  check('leaving_artwork_and_controls_collapses_controls',await c.evaluate(`!globalThis.__codexLive2D.status().controlsHover.expanded&&window.__nearMessages.at(-1)===false`));
  await c.evaluate('globalThis.__codexLive2D.setAppearance({expression:"cry",accessories:{glasses:"glasses-round"}});globalThis.__codexLive2D.playMotion("Hammer")');await sleep(250);
  await c.evaluate('globalThis.__codexLive2D.setAppearance({expression:"star-eyes",accessories:{glasses:"glasses-round"}})');await sleep(220);
  let face=await c.evaluate('globalThis.__codexLive2D.status()');
  check('new_face_replaces_old_face_and_motion_selectors',face.face.selectors.ParamCheek16===1&&!('ParamCheek20' in face.face.selectors)&&!('ParamCheek27' in face.face.selectors)&&!('ParamCheek76' in face.face.selectors),face.face);
  check('exclusive_faces_preserve_selected_accessories',face.appearanceParameters.ParamCheek70===1);
  fs.writeFileSync(path.join(artifacts,'exclusive-face.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await c.evaluate('for(const expression of ["angry","cry","dizzy","love-eyes","star-eyes"])globalThis.__codexLive2D.setAppearance({expression})');await sleep(220);
  face=await c.evaluate('globalThis.__codexLive2D.status()');
  check('rapid_face_changes_render_only_the_latest_choice',face.expression==='星星眼'&&Object.keys(face.face.selectors).length===1&&face.face.selectors.ParamCheek16===1,face.face);
  await c.evaluate('globalThis.__codexLive2D.setAppearance({});globalThis.__codexLive2D.setState("idle")');
  await sleep(450);
  const headPoints=await c.evaluate(`(()=>{
    const h=__codexLive2D.status().interaction.headSample,r=document.querySelector('.codex-avatar-root').getBoundingClientRect();
    if(!h)throw Error('No opaque pixels at the head');
    const left=r.x+h.x*r.width,y=r.y+(h.y+h.height/2)*r.height;
    return {center:{x:left+h.width*r.width/2,y},edge:{inside:{x:left+1,y},outside:{x:left-2,y}},
      table:{x:r.x+r.width*.5,y:r.y+r.height*.72}};
  })()`);
  const head=headPoints.center;
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...headPoints.table});await sleep(420);
  check('visible_desk_does_not_start_head_patting',await hit(headPoints.table)&&!(await liveStatus()).interaction.petting);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...headPoints.edge.outside});await sleep(400);
  check('hold_margin_does_not_start_patting',await c.evaluate('!globalThis.__codexLive2D.status().interaction.petting'));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...headPoints.edge.inside});await sleep(500);
  check('visible_inner_head_edge_can_start_patting',await c.evaluate('globalThis.__codexLive2D.status().interaction.petting'));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...headPoints.edge.outside});await sleep(450);
  check('three_pixel_movement_across_the_head_edge_keeps_eyes_closed',await c.evaluate('(()=>{const s=globalThis.__codexLive2D.status();return s.interaction.petting&&s.face.owner==="head-pat"&&Math.abs(s.face.eyes.left)<.001&&Math.abs(s.face.eyes.right)<.001})()'));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...head});await sleep(550);
  const petStart=await c.evaluate('globalThis.__codexLive2D.status()');
  check('head_hover_has_its_own_closed_eye_interaction',petStart.interaction.petting&&petStart.face.owner==='head-pat'&&Math.abs(petStart.face.eyes.left)<.001&&Math.abs(petStart.face.eyes.right)<.001,petStart.face);
  await c.evaluate('globalThis.__codexLive2D.setState("failed")');await sleep(650);
  await c.evaluate('globalThis.__codexLive2D.setState("review")');await sleep(650);
  const petHeld=await c.evaluate('globalThis.__codexLive2D.status()');
  check('task_changes_cannot_interrupt_head_patting',petHeld.face.owner==='head-pat'&&petHeld.motion.group==='Idle'&&Math.abs(petHeld.face.eyes.left)<.001&&Math.abs(petHeld.face.eyes.right)<.001,petHeld.face);
  check('automatic_face_clock_is_paused_while_patting',petHeld.expressionCycle.nextInMs===petStart.expressionCycle.nextInMs&&JSON.stringify(petHeld.expressionCycle.history)===JSON.stringify(petStart.expressionCycle.history));
  check('head_patting_clears_other_expression_selectors',Object.keys(petHeld.face.selectors).length===0,petHeld.face.selectors);
  fs.writeFileSync(path.join(artifacts,'head-patting.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await c.evaluate('globalThis.__codexLive2D.setAppearance({expression:"love-eyes",accessories:{glasses:"glasses-round"}})');await sleep(180);
  check('manual_choice_is_saved_without_stealing_the_head_pose',await c.evaluate('(()=>{const s=globalThis.__codexLive2D.status();return s.appearance.expression==="love-eyes"&&s.face.owner==="head-pat"&&s.appearanceParameters.ParamCheek70===1})()'));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.padding});await sleep(80);
  check('brief_pointer_gaps_keep_head_patting_stable',await c.evaluate('globalThis.__codexLive2D.status().interaction.petting'));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...head});await sleep(80);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.padding});await sleep(650);
  face=await c.evaluate('globalThis.__codexLive2D.status()');
  check('leaving_head_restores_the_latest_saved_face',!face.interaction.petting&&face.face.owner==='manual'&&face.expression==='爱心眼'&&face.face.selectors.ParamCheek17===1&&face.face.selectors.ParamCheek16===undefined,face.face);
  check('release_has_a_cooldown_before_automatic_actions',face.motion.group==='Idle'&&face.expressionCycle.paused);
  const dragHead=await c.evaluate(`(()=>{
    const h=__codexLive2D.status().interaction.headRegion,r=document.querySelector('.codex-avatar-root').getBoundingClientRect();
    const x=r.x+(h.x+h.width/2)*r.width;
    for(const fraction of [.38,.52,.66]){
      const y=r.y+(h.y+h.height*fraction)*r.height;
      if(__nativeHit(x,y))return {x,y};
    }
    throw new Error('No clickable central head point');
  })()`);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...dragHead});await sleep(450);
  const beforePress=await c.evaluate('({petting:__codexLive2D.status().interaction.petting,clicks:window.__petClicks})');
  await c.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...dragHead});await sleep(160);
  const afterPress=await c.evaluate('({petting:__codexLive2D.status().interaction.petting,clicks:window.__petClicks})');
  check('drag_press_releases_patting_without_swallowing_input',beforePress.petting&&!afterPress.petting&&afterPress.clicks===beforePress.clicks+1,{dragHead,beforePress,afterPress});
  await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...dragHead});
  await sleep(450);
  await c.evaluate(`(()=>{const target=document.elementFromPoint(${dragHead.x},${dragHead.y});target.dispatchEvent(new MouseEvent('mouseleave'));})()`);
  await sleep(340);
  check('leaving_an_internal_hit_strip_does_not_release_a_stationary_pat',(await liveStatus()).interaction.petting);
  await c.evaluate(`window.dispatchEvent(new MessageEvent('message',{data:{type:'avatar-overlay-action',action:{type:'pet-pointer-proximity-changed',isNear:false}}}))`);await sleep(500);
  const stillHeld=await liveStatus();
  check('native_far_does_not_cancel_a_confirmed_stationary_head_hover',stillHeld.interaction.petting&&stillHeld.interaction.ignoredNativeExits>0,stillHeld.interaction);
  await c.evaluate(`window.dispatchEvent(new MouseEvent('mouseleave'))`);await sleep(500);
  const gone=await liveStatus();
  check('window_departure_releases_head_pose_and_records_why',!gone.interaction.petting&&gone.interaction.lastHeadExit==='window-leave',gone.interaction);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.padding});
  await c.evaluate('globalThis.__codexLive2D.setAppearance({});globalThis.__codexLive2D.setState("idle")');await sleep(450);
  check('transparent_padding_never_starts_head_patting',await c.evaluate('!globalThis.__codexLive2D.status().interaction.petting'));
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...dragHead});await sleep(450);
  await c.evaluate('__codexLive2D.setState("failed")');
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...geometry.padding});await sleep(650);
  const calm=await liveStatus();
  check('automatic_face_goes_calm_after_head_pat_even_when_task_changes',!calm.interaction.petting&&calm.expression===null&&calm.expressionCycle.paused&&Object.keys(calm.face.selectors).length===0,calm.face);
  const resumed=await waitForStatus(s=>!s.expressionCycle.paused&&s.expression!==null);
  check('normal_automatic_expression_resumes_after_calm_interval',!resumed.expressionCycle.paused&&resumed.expression!==null,resumed.face);
  const setup=await c.evaluate('(()=>{const a=__codexLive2D;a.setState("idle");a.setAppearance({autoExpressions:false});a.playMotion("Selfie");return a.status()})()');
  check('selfie_face_is_not_used_while_the_phone_is_being_opened',setup.motion.step==='OpenCase'&&setup.expression!=='开心兴奋');
  const selfie=await waitForStatus(s=>s.motion.step==='Selfie'&&s.expression==='开心兴奋');
  check('excited_face_is_shown_during_the_selfie_step',selfie.motion.step==='Selfie'&&selfie.expression==='开心兴奋',selfie.motion);
  const postSelfie=await waitForStatus(s=>s.motion.group==='Idle');
  check('excited_face_is_removed_when_the_selfie_finishes',postSelfie.motion.group==='Idle'&&postSelfie.expression!=='开心兴奋',postSelfie.face);
  const fixedExcited=await c.evaluate('__codexLive2D.setAppearance({expression:"excited"})');
  check('excited_face_can_still_be_selected_manually',fixedExcited.expression==='开心兴奋');
  await c.evaluate('globalThis.__codexLive2D.restore()');
  check('restore_removes_hit_overrides',await c.evaluate(`document.querySelectorAll('[data-codex-live2d-pointer-host],[data-codex-live2d-hit-region]').length===0&&getComputedStyle(document.querySelector('#native-pet')).pointerEvents==='auto'`));
  // Expose this isolated browser fixture under the inspected native URL only
  // in a test-local discovery server. Never discover or launch daily Codex.
  const actual=(await listTargets(Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]))).find(target=>target.type==='page');
  proxy=http.createServer((request,response)=>{response.setHeader('Content-Type','application/json');response.end(JSON.stringify([{...actual,url:'app://-/index.html?initialRoute=%2Favatar-overlay'}]));});
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  writeSettings({petId:null,fps:60});
  await c.evaluate('document.querySelector(".codex-avatar-root").setAttribute("data-codex-pet-id","codex")');
  controller=spawn(process.execPath,[path.join(packageRoot,'launch.mjs'),'start','--port',String(proxy.address().port)],{env:process.env,windowsHide:true,stdio:'ignore'});
  let live;
  for(let i=0;i<100;i++){
    try{live=JSON.parse(fs.readFileSync(path.join(sessionDir,'controller.json'),'utf8'));}catch{}
    if(live?.status==='active')break;
    if(controller.exitCode!==null)throw new Error('Test controller exited before attaching');
    await sleep(100);
  }
  check('auto_mode_does_not_persist_the_startup_fallback',live?.status==='active'&&live.bindingMode==='follow-current'&&readSettings().petId===null);
  async function runAppearance(args,script='appearance.mjs'){
    const child=spawn(process.execPath,[path.join(packageRoot,script),...args],{env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let output='',errors='';child.stdout.on('data',bytes=>output+=bytes);child.stderr.on('data',bytes=>errors+=bytes);
    await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(errors||'Appearance command failed')))});
    return JSON.parse(output);
  }
  const savedSize=await runAppearance(['set-pet-size','117'],'launch.mjs');
  const resized=await waitForStatus(s=>s.petSize===117,4000);
  check('custom_size_hot_applies_through_the_same_controller',savedSize.petSize===117&&readSettings().petSize===117&&resized.petSize===117&&controller.exitCode===null);
  const liveChoice={expression:'love-eyes',accessories:{hair:'ponytail'}};
  const applied=await runAppearance(['apply',Buffer.from(JSON.stringify(liveChoice)).toString('base64')]);await sleep(600);
  check('appearance_command_hot_applies_without_restarting_controller',applied.applied&&controller.exitCode===null&&await c.evaluate('globalThis.__codexLive2D.status().appearance.accessories.hair==="ponytail"&&globalThis.__codexLive2D.status().expression==="爱心眼"'));
  const reset=await runAppearance(['reset']);await sleep(600);
  check('appearance_command_reset_restores_saved_defaults',reset.applied&&await c.evaluate('globalThis.__codexLive2D.status().appearance.expression==="auto"&&Object.keys(globalThis.__codexLive2D.status().appearanceParameters).length===0'));
  const effectResult=await runAppearance(['effect','draw-undo']);await sleep(100);
  check('effect_command_reaches_running_pet_without_saving_it',effectResult.applied&&!effectResult.saved&&await c.evaluate('globalThis.__codexLive2D.status().desktopEffect==="draw-undo"&&globalThis.__codexLive2D.status().appearanceParameters.chehui===1'));
  await sleep(800);check('effect_command_releases_temporary_parameters',await c.evaluate('globalThis.__codexLive2D.status().desktopEffect===null&&!("chehui" in globalThis.__codexLive2D.status().appearanceParameters)'));
  const beforeSelection=await c.evaluate('globalThis.__codexLive2D.status().frames');
  await c.evaluate(`{const root=document.querySelector('.codex-avatar-root');const custom=root.cloneNode(false);custom.removeAttribute('data-codex-live2d-rendered');custom.setAttribute('data-codex-pet-id',${JSON.stringify(fixturePetId)});root.replaceWith(custom);}`);
  await sleep(900);
  const afterSelection=await c.evaluate('globalThis.__codexLive2D.status()');
  check('default_pet_to_custom_pet_transition_keeps_rendering',afterSelection.active&&afterSelection.rootConnected&&afterSelection.frames>beforeSelection&&!afterSelection.lastError);
  check('custom_pet_selection_keeps_auto_mode_unbound',readSettings().petId===null);
  const restored=await runAppearance(['restore'],'launch.mjs');
  for(let i=0;i<120&&controller.exitCode===null;i++)await sleep(100);
  check('controller_stops_without_closing_host',controller.exitCode===0&&await c.evaluate('document.querySelector("#native-pet")!==null'));
  check('controller_restores_original_picture',await c.evaluate('document.querySelectorAll("[data-codex-live2d-rendered]").length===0&&getComputedStyle(document.querySelector(".codex-avatar-root")).backgroundImage!=="none"'));
  check('restore_command_waits_for_controller_owned_verification',restored.restored===true&&restored.results[0].visible===true&&restored.results[0].reloaded===false);
  check('controller_persists_the_verified_restore_outcome',JSON.parse(fs.readFileSync(path.join(sessionDir,'controller.json'),'utf8')).restoration.restored===true);
  report.pass=true;
}catch(error){report.pass=false;report.failure=error.stack;process.exitCode=1;}
finally{if(controller?.exitCode===null)controller.kill();if(proxy)await new Promise(resolve=>proxy.close(resolve));if(c){try{await c.send('Browser.close');}catch{}c.close();}if(browser.exitCode==null)browser.kill();fs.writeFileSync(path.join(artifacts,'browser-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
