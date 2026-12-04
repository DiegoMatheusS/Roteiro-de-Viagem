import sharp from 'sharp';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {mkdirSync,writeFileSync} from 'node:fs';

// Drives a simulated 1 Hz noisy GPS through corners and an avenue bend and
// measures what the driver sees: how far the arrow sits from the street, how
// far it points away from the street, jerks and frame rate.
// Usage: node --import tsx tests/navigation-drive-sim.ts <outDir> [seconds]
const outDir=process.argv[2]??'drive-sim';
const maxSeconds=Number(process.argv[3]??0)||Infinity;
const record=process.env.DRIVE_VIDEO==='1';
const intervalMs=Number(process.env.DRIVE_INTERVAL_MS??1000);
mkdirSync(outDir,{recursive:true});

type P=[number,number];
let seed=7;const rand=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
const gauss=()=>Math.sqrt(-2*Math.log(rand()||1e-9))*Math.cos(2*Math.PI*rand());

const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true},logLevel:'error'});
await vite.listen();let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const tile=await sharp({create:{width:256,height:256,channels:4,background:'#eef1f4'}}).png().toBuffer();
  const context=await browser.newContext({viewport:{width:390,height:720},reducedMotion:'no-preference',
    ...(record?{recordVideo:{dir:outDir,size:{width:390,height:720}}}:{})});
  const page=await context.newPage();
  await page.addInitScript({content:'window.__name = value => value;'});
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://**',route=>route.fulfill({contentType:'image/png',body:tile}));
  await page.route('**/api/**',route=>route.fulfill({json:{}}));
  await page.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[
    {id:'background',type:'background',paint:{'background-color':'#eef1f4'}}]}}));
  await page.goto('http://127.0.0.1:3000/tests/fixtures/navigation-drive.html');
  await page.waitForFunction(()=>document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapIdle==='true',null,{timeout:60000});
  await page.locator('.user-live-marker').waitFor();
  const route:P[]=await page.evaluate(()=>(window as any).__driveRoute);
  const M_LAT=111195,M_LON=111195*Math.cos(route[0][0]*Math.PI/180);
  const xy=([lat,lon]:P)=>[(lon-route[0][1])*M_LON,(lat-route[0][0])*M_LAT] as [number,number];
  const pts=route.map(xy);
  const cumulative=[0];for(let i=1;i<pts.length;i++)cumulative.push(cumulative[i-1]+Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]));
  const total=cumulative.at(-1)!;
  const at=(s:number)=>{
    let i=1;while(i<pts.length-1&&cumulative[i]<s)i++;
    const f=Math.max(0,Math.min(1,(s-cumulative[i-1])/(cumulative[i]-cumulative[i-1]||1)));
    const a=pts[i-1],b=pts[i];
    return {x:a[0]+(b[0]-a[0])*f,y:a[1]+(b[1]-a[1])*f,heading:(Math.atan2(b[0]-a[0],b[1]-a[1])*180/Math.PI+360)%360};
  };
  const turnAhead=(s:number)=>{
    // Slow for sharp corners, like a real driver.
    const h0=at(s).heading,h1=at(s+18).heading;const d=Math.abs(((h1-h0+540)%360)-180);
    const back=Math.abs(((at(Math.max(0,s-8)).heading-h0+540)%360)-180);
    return Math.max(d,back);
  };
  const back=([x,y]:[number,number]):P=>[route[0][0]+y/M_LAT,route[0][1]+x/M_LON];
  // Fixes: 1 Hz, ±4 m noise, course noise ±6°, accuracy 6 m.
  const fixes:{lat:number;lon:number;timestamp:number;speed:number;heading:number;accuracy:number}[]=[];
  const truthAlong:number[]=[];
  let s=0,t=20000,speed=0;
  while(s<total-5&&fixes.length*intervalMs/1000<maxSeconds){
    const target=turnAhead(s)>40?6.5:12.5;speed+=Math.max(-3,Math.min(2.5,target-speed));
    s=Math.min(total,s+speed*intervalMs/1000);t+=intervalMs;
    const truth=at(s);truthAlong.push(s);
    const n=gauss()*3.5,e=gauss()*3.5;
    const [lat,lon]=back([truth.x+e,truth.y+n]);
    fixes.push({lat,lon,timestamp:t,speed,heading:(truth.heading+gauss()*6+360)%360,accuracy:6});
  }
  await page.evaluate(f=>(window as any).__drive.setFix(f),{lat:route[0][0],lon:route[0][1],timestamp:20000,speed:0,heading:0,accuracy:6});
  await page.waitForTimeout(1500);
  await page.evaluate(()=>{
    const w=window as any;w.__samples=[];
    const start=performance.now();
    const frame=()=>{
      const map=w.__driveMap,m=w.__driveMarker,svg=document.querySelector<SVGElement>('.user-live-marker svg');
      const el=document.querySelector('.user-live-marker')?.getBoundingClientRect();
      if(map&&m&&el)w.__samples.push({t:performance.now()-start,lat:m.lat,lon:m.lng,
        rot:Number(svg?.style.transform.match(/rotate\(([-.\d]+)deg\)/)?.[1]??NaN),bearing:map.getBearing(),
        sx:el.x+el.width/2,sy:el.y+el.height/2});
      if(!w.__stopSampling)requestAnimationFrame(frame);
    };requestAnimationFrame(frame);
  });
  const shotAt=new Map<number,string>();
  const cornerIndex=fixes.findIndex(f=>Math.abs(xy([f.lat,f.lon])[0])>12);
  shotAt.set(cornerIndex,'curva-90');
  const bendIndex=fixes.findIndex(f=>{const [x,y]=xy([f.lat,f.lon]);return x>230&&y>190;});
  shotAt.set(bendIndex,'avenida-curva');
  const startWall=Date.now();const displayedAtNextFix:(P|null)[]=[];
  for(let i=0;i<fixes.length;i++){
    await page.evaluate(f=>(window as any).__drive.setFix(f),fixes[i]);
    // Real car position advances continuously; compare just before the next fix.
    const name=shotAt.get(i);
    if(name){await page.waitForTimeout(600);await page.screenshot({path:`${outDir}/${name}.png`});}
    const wait=startWall+(i+1)*intervalMs-Date.now();if(wait>0)await page.waitForTimeout(wait);
    displayedAtNextFix.push(await page.evaluate(()=>{const m=(window as any).__driveMarker;return m?[m.lat,m.lng]:null;}));
  }
  await page.waitForTimeout(1200);
  const samples:{t:number;lat:number;lon:number;rot:number;bearing:number;sx:number;sy:number}[]=
    await page.evaluate(()=>{(window as any).__stopSampling=true;return (window as any).__samples;});
  await page.screenshot({path:`${outDir}/chegada.png`});
  // Distance to the polyline and road direction at the displayed point.
  const nearest=(p:[number,number])=>{
    let best=Infinity,heading=0,along=0;
    for(let i=1;i<pts.length;i++){
      const a=pts[i-1],b=pts[i],dx=b[0]-a[0],dy=b[1]-a[1],sq=dx*dx+dy*dy;
      const f=sq?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/sq)):0;
      const d=Math.hypot(p[0]-a[0]-f*dx,p[1]-a[1]-f*dy);
      if(d<best){best=d;heading=(Math.atan2(dx,dy)*180/Math.PI+360)%360;along=cumulative[i-1]+f*Math.sqrt(sq);}
    }
    return {distance:best,heading,along};
  };
  const fixLag=displayedAtNextFix.slice(0,-1).map((d,i)=>d?truthAlong[i+1]-nearest(xy(d)).along:NaN).filter(Number.isFinite);
  const vertexTurns=pts.map((_,i)=>i===0||i===pts.length-1?0:
    Math.abs(((at(cumulative[i]+0.01).heading-at(cumulative[i]-0.01).heading+540)%360)-180));
  const nearCorner=(along:number)=>cumulative.some((c,i)=>vertexTurns[i]>=30&&Math.abs(c-along)<12);
  const angle=(a:number,b:number)=>Math.abs(((a-b+540)%360)-180);
  const rows=samples.filter(x=>Number.isFinite(x.rot)).map(x=>{
    const p=xy([x.lat,x.lon]),n=nearest(p);
    return {...x,off:n.distance,headingError:angle(x.rot,n.heading),corner:nearCorner(n.along),
      screenAngle:angle(x.rot-x.bearing,0),p};
  });
  const pct=(values:number[],q:number)=>{const v=[...values].sort((a,b)=>a-b);return v.length?v[Math.min(v.length-1,Math.floor(v.length*q))]:NaN;};
  const straight=rows.filter(r=>!r.corner);
  const intervals=rows.slice(1).map((r,i)=>r.t-rows[i].t);
  // Jerk: change of displayed speed between consecutive frames (m/s per frame).
  // Displayed speed over 100 ms windows; a surge or brake at each fix shows
  // up as a large change between consecutive windows (m/s).
  const windows:{t:number;p:[number,number]}[]=[];
  for(const r of rows)if(!windows.length||r.t-windows.at(-1)!.t>=100)windows.push({t:r.t,p:r.p});
  const speeds=windows.slice(1).map((w,i)=>Math.hypot(w.p[0]-windows[i].p[0],w.p[1]-windows[i].p[1])/(w.t-windows[i].t)*1000);
  const speedJumps=speeds.slice(1).map((v,i)=>Math.abs(v-speeds[i]));
  // How far the arrow is behind the car (route distance), at each fix.
  const lagMeters=fixLag;
  const turnRates=rows.slice(1).map((r,i)=>angle(r.rot,rows[i].rot)/Math.max(1,r.t-rows[i].t)*1000);
  const screen=rows.slice(1).map((r,i)=>Math.hypot(r.sx-rows[i].sx,r.sy-rows[i].sy));
  const report={
    fixes:fixes.length,frames:rows.length,
    fps:+(1000/pct(intervals,.5)).toFixed(1),frameP95ms:+pct(intervals,.95).toFixed(1),
    offRouteP50m:+pct(rows.map(r=>r.off),.5).toFixed(2),offRouteP95m:+pct(rows.map(r=>r.off),.95).toFixed(2),
    offRouteMaxm:+Math.max(...rows.map(r=>r.off)).toFixed(2),
    headingErrStraightP50:+pct(straight.map(r=>r.headingError),.5).toFixed(1),
    headingErrStraightP95:+pct(straight.map(r=>r.headingError),.95).toFixed(1),
    headingErrStraightMax:+Math.max(...straight.map(r=>r.headingError)).toFixed(1),
    framesTiltedOver10degOnStraights:straight.filter(r=>r.headingError>10).length,
    arrowVsScreenUpP95:+pct(rows.map(r=>r.screenAngle),.95).toFixed(1),
    speedJumpP95:+pct(speedJumps,.95).toFixed(2),speedJumpMax:+Math.max(...speedJumps).toFixed(2),
    arrowBehindCarP50m:+pct(lagMeters,.5).toFixed(1),arrowBehindCarP95m:+pct(lagMeters,.95).toFixed(1),
    turnRateP99degPerS:+pct(turnRates,.99).toFixed(0),
    arrowScreenWobbleP95px:+pct(screen,.95).toFixed(2),arrowScreenWobbleMaxpx:+Math.max(...screen).toFixed(2),
    errors
  };
  writeFileSync(`${outDir}/report.json`,JSON.stringify(report,null,2));
  writeFileSync(`${outDir}/samples.json`,JSON.stringify(rows.map(({p,...r})=>r)));
  console.log(JSON.stringify(report,null,2));
  await context.close();
}finally{await browser?.close();await vite.close();}
