import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHybridCameraPort,createStandaloneMapLibreCameraPort,nextCameraMode,recenterZoom,isTrackEvent} from '../src/services/mapCameraController';

test('opening screen hides the temporary map and attribution until account setup ends',()=>{
  const startup=readFileSync(new URL('../src/components/StartupMap.tsx',import.meta.url),'utf8');
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  assert.match(app,/if \(!startupReady \|\| auth\.loading \|\| !accountReady\) return <StartupMap/);
  assert.doesNotMatch(startup,/InteractiveMap|MapTrafficControl|useDeviceLocation|OpenFreeMap/);
  assert.match(startup,/aria-label="Abrindo o RUAVO"/);
});

test('camera mode is deterministic: gestures pause, GPS resumes and trip exit resets',()=>{
  assert.equal(nextCameraMode('following','drag'),'exploring');
  assert.equal(nextCameraMode('exploring','recenter'),'following');
  assert.equal(nextCameraMode('exploring','stop'),'following');
  assert.equal(nextCameraMode('following','recenter'),'following');
});
test('recenter respects chosen navigation zoom and establishes useful zoom from broad map',()=>{
  assert.equal(recenterZoom(17,true),17);
  assert.equal(recenterZoom(11,true),11);
  assert.equal(recenterZoom(4,true),18.5);
  assert.equal(recenterZoom(19,false),17);
  assert.equal(recenterZoom(NaN,true),18.5);
  assert.equal(recenterZoom(22,true),19);
});
test('hybrid controller uses only Leaflet camera commands and supports reduced motion',()=>{
  const calls:Array<{name:string;args:unknown[]}>=[];
  const surface={
    stop:()=>{},
    getZoom:()=>17,
    setView:(...args:[unknown,...unknown[]])=>calls.push({name:'setView',args}),
    flyTo:(...args:[unknown,...unknown[]])=>calls.push({name:'flyTo',args}),
    panTo:(...args:[unknown,...unknown[]])=>calls.push({name:'panTo',args}),
    fitBounds:(...args:[unknown,...unknown[]])=>calls.push({name:'fitBounds',args})
  };
  const controller=createHybridCameraPort(surface);
  controller.recenter([-23.5,-46.6],true,false);
  controller.follow([-23.6,-46.7],false);
  controller.follow([-23.7,-46.8],true);
  controller.recenter([-23.5,-46.6],false,true);
  assert.deepEqual(calls.map(x=>x.name),['flyTo','panTo','panTo','setView']);
  assert.deepEqual(calls[0].args[1],17);
  assert.deepEqual(calls[1].args[1],{animate:true,duration:0.45,easeLinearity:0.3});
  assert.deepEqual(calls[2].args[1],{animate:false});
  assert.deepEqual(calls[3].args[1],17);
});
test('standalone MapLibre adapter uses correct longitude/latitude only when explicitly selected',()=>{
  const calls:Array<{name:string;options:unknown}>=[];
  const controller=createStandaloneMapLibreCameraPort({
    stop:()=>{},
    getZoom:()=>16,
    jumpTo:(options)=>calls.push({name:'jumpTo',options}),
    easeTo:(options)=>calls.push({name:'easeTo',options}),
    fitBounds:(bounds,options)=>calls.push({name:'fitBounds',options:{bounds,...options}})
  });
  controller.recenter([-23.5,-46.6],true,false);
  controller.follow([-23.55,-46.63],true);
  assert.deepEqual(calls,[
    {name:'easeTo',options:{center:[-46.6,-23.5],zoom:16,duration:550}},
    {name:'jumpTo',options:{center:[-46.63,-23.55]}}
  ]);
});
test('hybrid map only issues camera moves through the Leaflet port; drag shows visible follow action',()=>{
  const map=readFileSync(new URL('../src/components/InteractiveMap.tsx',import.meta.url),'utf8');
  const screen=readFileSync(new URL('../src/components/ActiveTripModal.tsx',import.meta.url),'utf8');
  const bridge=readFileSync(new URL('../src/services/mapLibreBridge.ts',import.meta.url),'utf8');
  assert.match(bridge,/interactive: false/);
  assert.match(map,/createHybridCameraPort\(map\)\.recenter\(userLiveCoords,navigationModeRef\.current,reducedMotion,true\)/);
  assert.match(map,/createHybridCameraPort\(map\)\.follow\(target,reducedMotion,motion\?\.durationMs\)/);
  assert.match(map,/cameraModeChangeRef\.current\?\.\('exploring'\)/);
  assert.match(map,/cameraModeChangeRef\.current\?\.\('following'\)/);
  assert.match(screen,/onCameraModeChange=\{setCameraMode\}/);
  assert.doesNotMatch(screen,/>Seguir GPS<\/span>/);
  assert.match(screen,/title=\{cameraMode==='exploring'\?'Voltar a seguir o GPS'/);
  assert.match(screen,/onClick=\{\(\)=>setCenterRequest\(v=>v\+1\)\}/);
  assert.match(screen,/aria-label="Centralizar mapa na minha localização"/);
  assert.match(map,/focusedZoom=15/);
  assert.match(map,/createHybridCameraPort\(mapInstanceRef\.current\)\.focus\(focusedCoords,focusedZoom,reducedMotion\)/);
  assert.doesNotMatch(map,/(?:map|mapInstanceRef\.current)\.(?:flyTo|panTo|setView|fitBounds)\(/);
  assert.doesNotMatch(map,/vectorMapRef\.current\.(?:easeTo|jumpTo|setBearing)/);
});

test('all initial positioning and bounds fits go through one hybrid Leaflet camera',()=>{
  const calls:Array<{name:string;args:unknown[]}>=[];
  const surface={
    stop:()=>{},
    getZoom:()=>12,
    setView:(...args:[unknown,...unknown[]])=>calls.push({name:'setView',args}),
    flyTo:(...args:[unknown,...unknown[]])=>calls.push({name:'flyTo',args}),
    panTo:(...args:[unknown,...unknown[]])=>calls.push({name:'panTo',args}),
    fitBounds:(...args:[unknown,...unknown[]])=>calls.push({name:'fitBounds',args})
  };
  const camera=createHybridCameraPort(surface);
  camera.firstGpsFix([-23.55,-46.63]);
  camera.focus([-23.6,-46.64],12);
  camera.fitRoute([[-23.55,-46.63],[-23.6,-46.64]],
    {topLeft:[36,70],bottomRight:[36,260],maxZoom:13});
  assert.deepEqual(calls.map(c=>c.name),['setView','setView','fitBounds']);
  assert.deepEqual(calls[0].args, [[-23.55,-46.63],18.5,{animate:false}]);
  assert.deepEqual(calls[1].args, [[-23.6,-46.64],12,{animate:false}]);
  assert.deepEqual(calls[2].args, [
    [[-23.55,-46.63],[-23.6,-46.64]],
    {paddingTopLeft:[36,70],paddingBottomRight:[36,260],maxZoom:13,animate:false}
  ]);
});
test('standalone MapLibre camera fits accurate lng/lat bounds and preserves sheet padding',()=>{
  const calls:Array<{name:string;args:unknown[]}>=[];
  const surface={
    stop:()=>{},
    getZoom:()=>12,
    jumpTo:(options:unknown)=>calls.push({name:'jumpTo',args:[options]}),
    easeTo:(options:unknown)=>calls.push({name:'easeTo',args:[options]}),
    fitBounds:(bounds:unknown,options:unknown)=>calls.push({name:'fitBounds',args:[bounds,options]})
  };
  const camera=createStandaloneMapLibreCameraPort(surface);
  camera.firstGpsFix([-23.55,-46.63]);
  camera.focus([-23.6,-46.64],12);
  camera.fitRoute([[-23.55,-46.63],[-23.6,-46.64]],
    {topLeft:[36,70],bottomRight:[36,260],maxZoom:13});
  assert.deepEqual(calls.map(c=>c.name),['jumpTo','jumpTo','fitBounds']);
  assert.deepEqual(calls[0].args[0],{center:[-46.63,-23.55],zoom:18.5,pitch:55,padding:{top:0,right:0,bottom:0,left:0}});
  assert.deepEqual(calls[2].args,[
    [[-46.64,-23.6],[-46.63,-23.55]],
    {padding:{top:70,left:36,bottom:260,right:36},maxZoom:13,duration:0}
  ]);
  camera.fitRoute([], {topLeft:[0,0],bottomRight:[0,0],maxZoom:13});
  assert.equal(calls.length,3);
});


test('explicit place focus preserves animation and honors reduced motion on both renderers',()=>{
  const calls:unknown[][]=[];
  const camera=createHybridCameraPort({
    stop:()=>{},
    getZoom:()=>12,
    setView:(...args)=>calls.push(['setView',...args]),
    flyTo:(...args)=>calls.push(['flyTo',...args]),
    panTo:()=>{},fitBounds:()=>{}
  });
  camera.focus([-23.55,-46.63],15,false);
  camera.focus([-23.55,-46.63],15,true);
  assert.deepEqual(calls,[
    ['flyTo',[-23.55,-46.63],15,{duration:1.2,easeLinearity:0.25}],
    ['setView',[-23.55,-46.63],15,{animate:false}]
  ]);
  const standaloneCalls:unknown[][]=[];
  const standalone=createStandaloneMapLibreCameraPort({
    stop:()=>{},
    getZoom:()=>12,
    jumpTo:(options)=>standaloneCalls.push(['jumpTo',options]),
    easeTo:(options)=>standaloneCalls.push(['easeTo',options]),
    fitBounds:()=>{}
  });
  standalone.focus([-23.55,-46.63],15,false);
  standalone.focus([-23.55,-46.63],15,true);
  assert.deepEqual(standaloneCalls,[
    ['easeTo',{center:[-46.63,-23.55],zoom:15,duration:1200}],
    ['jumpTo',{center:[-46.63,-23.55],zoom:15}]
  ]);
});


test('both camera owners cancel a running movement before further commands',()=>{
  for(const standalone of [false,true]){
    let moving=false;
    const surface={
      getZoom:()=>16,
      stop:()=>{moving=false;},
      setView:()=>{},panTo:()=>{},fitBounds:()=>{},jumpTo:()=>{},
      flyTo:()=>{moving=true;},easeTo:()=>{moving=true;}
    };
    const camera=standalone?createStandaloneMapLibreCameraPort(surface):createHybridCameraPort(surface);
    camera.recenter([-23.55,-46.63],true,false);
    assert.equal(moving,true);
    camera.stop();
    assert.equal(moving,false);
    camera.focus([-23.6,-46.7],15,false);
    assert.equal(moving,true);
    camera.stop();
    assert.equal(moving,false);
  }
});

test('fallback interrupts GPS once on first contact and preserves the gesture already in progress',()=>{
  const source=readFileSync(new URL('../src/components/InteractiveMap.tsx',import.meta.url),'utf8');
  const pause=source.slice(source.indexOf('    const pauseFollowing = () => {'),source.indexOf("    map.on('dragstart',pauseFollowing)"));
  assert.ok(pause.indexOf('if(followSuspendedRef.current)return')<pause.indexOf('createHybridCameraPort(map).stop()'));
  assert.match(pause,/followSuspendedRef.current=true/);
  assert.match(pause,/cameraModeChangeRef.current\?\.\('exploring'\)/);
  const down=source.slice(source.indexOf('    const pointerDown=(event:PointerEvent)=>{'),source.indexOf('    const pointerUp=(event:PointerEvent)=>{'));
  assert.match(down,/pauseFollowing\(\)/);
});


test('standalone camera fits very long road geometries without spreading arguments',()=>{
  let bounds:unknown;
  const camera=createStandaloneMapLibreCameraPort({
    getZoom:()=>12,stop:()=>{},jumpTo:()=>{},easeTo:()=>{},
    fitBounds:(value)=>{bounds=value;}
  });
  const points:Array<[number,number]>=Array.from({length:150000},(_,index)=>
    [-23-index/1000000,-46+index/1000000]);
  camera.fitRoute(points,{topLeft:[36,70],bottomRight:[36,260],maxZoom:13});
  assert.deepEqual(bounds,[[-46,points.at(-1)![0]],[points.at(-1)![1],-23]]);
});


test('standalone camera uses the public MapLibre 6 stop signature',()=>{
  const calls:unknown[][]=[];
  const camera=createStandaloneMapLibreCameraPort({
    getZoom:()=>16,stop:(...args:unknown[])=>{calls.push(args);},
    jumpTo:()=>{},easeTo:()=>{},fitBounds:()=>{}
  });
  camera.stop();
  assert.deepEqual(calls,[[]]);
});

test('GPS restores the initial close, tilted driving view; idle resume keeps manual zoom and pitch',()=>{
  const calls:Record<string,unknown>[]=[];
  const camera=createStandaloneMapLibreCameraPort({
    getZoom:()=>12,getContainer:()=>({clientHeight:800}),stop:()=>{},fitBounds:()=>{},
    jumpTo:options=>{calls.push(options);},easeTo:options=>{calls.push(options);}
  },()=>90);
  camera.firstGpsFix([-23.55,-46.63]);
  camera.recenter([-23.551,-46.631],true,false,true);
  camera.recenter([-23.552,-46.632],true,true,true);
  for(const options of calls){
    assert.equal(options.zoom,18.5);assert.equal(options.pitch,55);assert.equal(options.bearing,90);
    assert.deepEqual(options.padding,{top:192,right:0,bottom:0,left:0});
  }
  camera.recenter([-23.553,-46.633],true,false);
  assert.equal(calls.at(-1)?.zoom,12);
  assert.equal('pitch' in calls.at(-1)!,false,'automatic return must retain manual pitch');
  const hybridCalls:number[]=[];
  const hybrid=createHybridCameraPort({getZoom:()=>12,stop:()=>{},panTo:()=>{},fitBounds:()=>{},
    setView:(_point,zoom)=>{hybridCalls.push(zoom);},flyTo:(_point,zoom)=>{hybridCalls.push(zoom);}});
  hybrid.recenter([-23.55,-46.63],true,true,true);
  hybrid.recenter([-23.55,-46.63],true,true);
  assert.deepEqual(hybridCalls,[18.5,12]);
});

test('a fresh GPS fix or turn during recenter still completes the driving tilt; a gesture cancels it',()=>{
  const calls:Record<string,unknown>[]=[];
  let pitch=8;
  const camera=createStandaloneMapLibreCameraPort({
    getZoom:()=>16,getPitch:()=>pitch,getContainer:()=>({clientHeight:800}),stop:()=>{},fitBounds:()=>{},
    jumpTo:options=>{calls.push(options);},easeTo:options=>{calls.push(options);}
  });
  camera.recenter([-23.55,-46.63],true,false,true);
  pitch=20;camera.follow([-23.551,-46.63],false);
  assert.equal(calls.at(-1)?.pitch,55,'GPS arriving before the recenter ends must retain the target pitch');
  camera.zoomToTurn!([-23.552,-46.63],19,false);
  assert.equal(calls.at(-1)?.pitch,55,'turn assistance must complete the same driving tilt');
  pitch=55;camera.follow([-23.553,-46.63],false);
  assert.equal('pitch' in calls.at(-1)!,false,'no repeated pitch overrides after the target is reached');
  pitch=8;camera.recenter([-23.554,-46.63],true,false,true);
  camera.stop();camera.follow([-23.555,-46.63],false);
  assert.equal('pitch' in calls.at(-1)!,false,'manual exploration cancels the pending restore');
});

test('first live fix animates directly into the close driving view on both renderers',()=>{
  const calls:unknown[][]=[];
  const surface={getZoom:()=>15.5,stop:()=>{},panTo:()=>{},fitBounds:()=>{},
    setView:(...args:unknown[])=>calls.push(['setView',...args]),
    flyTo:(...args:unknown[])=>calls.push(['flyTo',...args]),
    jumpTo:(options:unknown)=>calls.push(['jumpTo',options]),
    easeTo:(options:unknown)=>calls.push(['easeTo',options])};
  const point:[number,number]=[-23.55,-46.63];
  createHybridCameraPort(surface).firstGpsFix(point,false);
  createStandaloneMapLibreCameraPort(surface).firstGpsFix(point,false);
  createStandaloneMapLibreCameraPort(surface).firstGpsFix(point,true);
  assert.deepEqual(calls[0],['flyTo',point,18.5,{duration:0.75,easeLinearity:0.3}]);
  assert.deepEqual(calls[1],['easeTo',{center:[-46.63,-23.55],zoom:18.5,pitch:55,padding:{top:0,right:0,bottom:0,left:0},duration:750}]);
  assert.equal(calls[2][0],'jumpTo');
});

test('MapLibre tracking jumps per frame with the arrow heading, waits for entry flights, blends in and zooms with the frames',()=>{
  let time=0,zoom=18.5,center={lat:-23.5,lng:-46.6},bearing=0;
  const jumps:Array<{options:Record<string,unknown>;event:unknown}>=[],eases:unknown[]=[];
  const port=createStandaloneMapLibreCameraPort({getZoom:()=>zoom,getPitch:()=>55,stop(){},fitBounds(){},
    getCenter:()=>center,getBearing:()=>bearing,
    jumpTo:(options,event)=>{jumps.push({options,event});if(options.zoom!==undefined)zoom=options.zoom as number;},
    easeTo:options=>{eases.push(options);}},()=>0,()=>time);
  port.firstGpsFix([-23.5,-46.6],false);
  time=300;port.track!([-23.5001,-46.6],5);assert.equal(jumps.length,0,'entry flight still running');
  time=800;port.track!([-23.5002,-46.6],10);
  assert.equal(jumps.length,1);assert.ok(isTrackEvent(jumps[0].event));
  assert.ok((jumps[0].options.bearing as number)<1,'blends from the current camera');
  time=1200;port.track!([-23.5003,-46.6],10);
  assert.deepEqual(jumps.at(-1)!.options.center,[-46.6,-23.5003]);assert.equal(jumps.at(-1)!.options.bearing,10);
  port.zoomToTurn!([-23.5003,-46.6],19,false);assert.equal(eases.length,1,'only the entry flight eased');
  time=1650;port.track!([-23.5004,-46.6],10);
  const mid=jumps.at(-1)!.options.zoom as number;assert.ok(mid>18.5&&mid<19);
  time=2200;port.track!([-23.5005,-46.6],10);assert.equal(jumps.at(-1)!.options.zoom,19);
});
